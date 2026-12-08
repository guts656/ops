import { randomUUID } from 'node:crypto'
import type { Prisma } from '../../src/generated/prisma/client'
import { prisma } from '../db/prisma.ts'
import { resolvePlaneChange } from '../data/externalChanges.ts'
import { HttpError } from '../utils/httpError.ts'
import { listPlaneComments, listPlaneMembers, listPlaneProjectLabels, listPlaneWorkItems, planeWorkItemUrl, type PlaneLabel, type PlaneWorkItemSummary } from './planeClient.ts'
import { matchingMembers, mentionedMemberIds, type PlaneMatchReason } from './planeCollectionMatch.ts'
import { nextPlaneCollectionSyncAt } from './planeCollectionSchedule.ts'
import { notifyCollectedPurpleCards } from './planePurpleCardNotifications.ts'
import { hasPurpleCardLabel } from './planePurpleCardPolicy.ts'

const RULE_KEY = 'plane_collection_rule'
const STATUS_KEY = 'plane_collection_status'
const COLLECTION_TYPE = 'plane_collection'
const COLLECTION_ID = 'default'
const PLANE_REQUEST_SPACING_MS = 1100

export interface PlaneCollectionRule {
  memberIds: string[]
  matchAssignee: boolean
  matchMentions: boolean
}

interface Match {
  item: PlaneWorkItemSummary
  reasons: PlaneMatchReason[]
  memberIds: string[]
}

const defaultRule: PlaneCollectionRule = { memberIds: [], matchAssignee: true, matchMentions: true }
const progress = { running: false, phase: 'idle', scanned: 0, total: 0, matched: 0, lastSuccessAt: null as string | null, lastError: null as string | null }
let syncTask: Promise<void> | null = null
let nextPlaneRequestAt = 0
let planeCooldownUntil = 0
let schedulerStarted = false
let nextScheduledAt: Date | null = null
let lastStartedAt: string | null = null
let lastFinishedAt: string | null = null
let schedulerError: string | null = null
let hasLocalResult = false

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function pacePlaneRequest() {
  while (true) {
    const now = Date.now()
    const slot = Math.max(now, nextPlaneRequestAt, planeCooldownUntil)
    nextPlaneRequestAt = slot + PLANE_REQUEST_SPACING_MS
    if (slot > now) await sleep(slot - now)
    if (Date.now() >= planeCooldownUntil) return
  }
}

async function planeRead<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await pacePlaneRequest()
      return await operation()
    } catch (error) {
      if (!(error instanceof HttpError) || ![502, 503].includes(error.status) || attempt >= 4) throw error
      if (error.status === 503) {
        planeCooldownUntil = Math.max(planeCooldownUntil, Date.now() + 15000 * (attempt + 1))
      } else {
        await sleep(2000 * 2 ** attempt)
      }
    }
  }
}

export async function getPlaneCollectionRule(): Promise<PlaneCollectionRule> {
  const row = await prisma.appSetting.findUnique({ where: { key: RULE_KEY } })
  const value = row?.value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaultRule
  const rule = value as Record<string, unknown>
  return {
    memberIds: Array.isArray(rule.memberIds) ? rule.memberIds.filter((id): id is string => typeof id === 'string') : [],
    matchAssignee: rule.matchAssignee !== false,
    matchMentions: rule.matchMentions !== false,
  }
}

export async function savePlaneCollectionRule(rule: PlaneCollectionRule) {
  if (syncTask) throw new HttpError(409, '同步正在进行，请完成后再修改规则')
  const previous = await getPlaneCollectionRule()
  const members = await listPlaneMembers()
  const validIds = new Set(members.map((member) => member.id))
  if (rule.memberIds.some((id) => !validIds.has(id))) throw new HttpError(400, '所选 Plane 成员不存在')
  const normalized = { ...rule, memberIds: [...new Set(rule.memberIds)] }
  await prisma.appSetting.upsert({ where: { key: RULE_KEY }, create: { key: RULE_KEY, value: normalized as unknown as Prisma.InputJsonValue }, update: { value: normalized as unknown as Prisma.InputJsonValue } })
  const changed = previous.matchAssignee !== normalized.matchAssignee || previous.matchMentions !== normalized.matchMentions || previous.memberIds.slice().sort().join(',') !== normalized.memberIds.slice().sort().join(',')
  if (changed) await prisma.changeAssociation.deleteMany({ where: { entityType: COLLECTION_TYPE, entityId: COLLECTION_ID } })
  if (normalized.memberIds.length) {
    triggerPlaneCollectionSync()
  }
  return normalized
}

export async function getPlaneCollectionStatus() {
  const row = await prisma.appSetting.findUnique({ where: { key: STATUS_KEY } })
  const saved = row?.value && typeof row.value === 'object' && !Array.isArray(row.value) ? row.value as Record<string, unknown> : {}
  return {
    ...progress,
    lastSuccessAt: progress.lastSuccessAt || (typeof saved.lastSuccessAt === 'string' ? saved.lastSuccessAt : null),
    lastError: progress.running ? null : hasLocalResult ? progress.lastError : (typeof saved.lastError === 'string' ? saved.lastError : null),
    lastStartedAt: lastStartedAt || (typeof saved.lastStartedAt === 'string' ? saved.lastStartedAt : null),
    lastFinishedAt: lastFinishedAt || (typeof saved.lastFinishedAt === 'string' ? saved.lastFinishedAt : null),
    schedulerStarted,
    nextScheduledAt: nextScheduledAt?.toISOString() ?? null,
    schedulerError,
  }
}

async function persistStatus() {
  // A failed first run after restart must not erase the previous successful sync time.
  const previous = !progress.lastSuccessAt ? await prisma.appSetting.findUnique({ where: { key: STATUS_KEY } }) : null
  const saved = previous?.value && typeof previous.value === 'object' && !Array.isArray(previous.value) ? previous.value as Record<string, unknown> : {}
  const value = { lastSuccessAt: progress.lastSuccessAt || (typeof saved.lastSuccessAt === 'string' ? saved.lastSuccessAt : null), lastError: progress.lastError, lastStartedAt, lastFinishedAt }
  await prisma.appSetting.upsert({ where: { key: STATUS_KEY }, create: { key: STATUS_KEY, value }, update: { value } })
}

async function collectMatches(rule: PlaneCollectionRule, onFastMatches: (matches: Match[]) => Promise<void>) {
  const selected = new Set(rule.memberIds)
  const matches = new Map<string, Match>()
  const unmatched: PlaneWorkItemSummary[] = []
  let offset = 0
  progress.phase = 'listing'
  do {
    const page = await planeRead(() => listPlaneWorkItems(offset))
    progress.total = page.total_count
    for (const item of page.data) {
      const assigned = rule.matchAssignee ? matchingMembers(item.assignee_ids || [], selected) : []
      const mentioned = rule.matchMentions ? matchingMembers(mentionedMemberIds(item.description_html), selected) : []
      if (assigned.length || mentioned.length) {
        matches.set(item.id, {
          item,
          reasons: [...(assigned.length ? ['assignee' as const] : []), ...(mentioned.length ? ['description_mention' as const] : [])],
          memberIds: [...new Set([...assigned, ...mentioned])],
        })
      } else if (rule.matchMentions) {
        unmatched.push(item)
      }
      progress.scanned += 1
    }
    if (page.next == null) break
    if (page.next <= offset) throw new Error('Plane 工作项分页游标未前进')
    offset = page.next
  } while (true)
  progress.matched = matches.size
  await onFastMatches([...matches.values()])

  let failedComments = 0
  if (rule.matchMentions) {
    progress.phase = 'comments'
    progress.scanned = 0
    progress.total = unmatched.length
    let cursor = 0
    const worker = async () => {
      while (cursor < unmatched.length) {
        const item = unmatched[cursor++]
        let commentOffset = 0
        do {
          let page
          try {
            page = await planeRead(() => listPlaneComments(item, commentOffset))
          } catch (error) {
            if (error instanceof HttpError && error.status === 404) break
            failedComments += 1
            console.warn(`Plane comments unavailable for ${item.identifier}:`, error instanceof Error ? error.message : error)
            break
          }
          const found = new Set<string>()
          for (const comment of page.data) {
            for (const id of matchingMembers(mentionedMemberIds(comment.comment_html), selected)) found.add(id)
          }
          if (found.size) {
            matches.set(item.id, { item, reasons: ['comment_mention'], memberIds: [...found] })
            progress.matched = matches.size
            break
          }
          if (page.next == null) break
          if (page.next <= commentOffset) throw new Error('Plane 评论分页游标未前进')
          commentOffset = page.next
        } while (true)
        progress.scanned += 1
        await sleep(250)
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, unmatched.length) }, () => worker()))
  }
  return { matches: [...matches.values()], failedComments }
}

async function projectLabels(projectId: string, cache: Map<string, Promise<Map<string, PlaneLabel>>>) {
  let pending = cache.get(projectId)
  if (!pending) {
    pending = (async () => {
      const labels = new Map<string, PlaneLabel>()
      let offset = 0
      do {
        const page = await planeRead(() => listPlaneProjectLabels(projectId, offset))
        for (const label of page.data) labels.set(label.id, label)
        if (page.next == null) break
        if (page.next <= offset) throw new Error('Plane 标签分页游标未前进')
        offset = page.next
      } while (true)
      return labels
    })().catch((error) => {
      console.warn(`Plane labels unavailable for project ${projectId}:`, error instanceof Error ? error.message : error)
      return new Map<string, PlaneLabel>()
    })
    cache.set(projectId, pending)
  }
  return pending
}

async function upsertAssociation(association: Prisma.ChangeAssociationCreateManyInput) {
  await prisma.changeAssociation.upsert({
    where: { changeId_entityType_entityId_relation: {
      changeId: association.changeId,
      entityType: COLLECTION_TYPE,
      entityId: COLLECTION_ID,
      relation: 'matched',
    } },
    create: association,
    update: { metadata: association.metadata },
  })
}

async function buildAssociations(matches: Match[], cached: Map<string, Prisma.ChangeAssociationCreateManyInput>, labelCache: Map<string, Promise<Map<string, PlaneLabel>>>, persistAsBuilt = false) {
  progress.phase = 'saving'
  progress.scanned = 0
  progress.total = matches.length
  const associations: Prisma.ChangeAssociationCreateManyInput[] = []
  let failures = 0
  let cursor = 0
  const worker = async () => {
    while (cursor < matches.length) {
      const match = matches[cursor++]
      try {
        let association = cached.get(match.item.id)
        if (!association) {
          const change = await planeRead(() => resolvePlaneChange(match.item.identifier))
          const labels = match.item.label_ids?.length ? await projectLabels(match.item.project_id, labelCache) : new Map<string, PlaneLabel>()
          association = {
            id: `change-link-${randomUUID()}`,
            changeId: change.id,
            entityType: COLLECTION_TYPE,
            entityId: COLLECTION_ID,
            relation: 'matched',
            metadata: {
              reasons: match.reasons,
              memberIds: match.memberIds,
              projectKey: match.item.identifier.split('-')[0],
              labels: (match.item.label_ids || []).map((id) => ({ id, name: labels.get(id)?.name || id, color: labels.get(id)?.color || null })),
            } as Prisma.InputJsonValue,
          }
          cached.set(match.item.id, association)
        }
        if (persistAsBuilt) await upsertAssociation(association)
        associations.push(association)
        progress.matched = associations.length
      } catch (error) {
        failures += 1
        console.warn(`Plane item unavailable for ${match.item.identifier}:`, error instanceof Error ? error.message : error)
      }
      progress.scanned += 1
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, matches.length) }, () => worker()))
  return { associations, failures }
}

async function mergeAssociations(associations: Prisma.ChangeAssociationCreateManyInput[]) {
  for (let offset = 0; offset < associations.length; offset += 8) {
    await Promise.all(associations.slice(offset, offset + 8).map(upsertAssociation))
  }
}

async function runSync() {
  const rule = await getPlaneCollectionRule()
  if (!rule.memberIds.length) return
  const cached = new Map<string, Prisma.ChangeAssociationCreateManyInput>()
  const labelCache = new Map<string, Promise<Map<string, PlaneLabel>>>()
  const { matches, failedComments } = await collectMatches(rule, async (fastMatches) => {
    await buildAssociations(fastMatches, cached, labelCache, true)
  })
  const { associations, failures } = await buildAssociations(matches, cached, labelCache)
  if (failedComments || failures) {
    await mergeAssociations(associations)
  } else {
    await prisma.$transaction(async (tx) => {
      await tx.changeAssociation.deleteMany({ where: { entityType: COLLECTION_TYPE, entityId: COLLECTION_ID } })
      if (associations.length) await tx.changeAssociation.createMany({ data: associations })
    })
  }
  progress.matched = associations.length
  progress.lastSuccessAt = new Date().toISOString()
  progress.lastError = failedComments || failures ? `部分同步完成：${failedComments} 条评论、${failures} 条工作项暂未读取成功，已保留现有结果` : null
  await persistStatus()
  progress.phase = 'notifying'
  progress.scanned = 0
  progress.total = associations.filter((item) => hasPurpleCardLabel(item.metadata)).length
  await notifyCollectedPurpleCards(associations, (completed) => { progress.scanned = completed })
}

export function triggerPlaneCollectionSync() {
  if (syncTask) return false
  lastStartedAt = new Date().toISOString()
  Object.assign(progress, { running: true, phase: 'starting', scanned: 0, total: 0, matched: 0, lastError: null })
  syncTask = runSync().catch(async (error) => {
    progress.lastError = error instanceof Error ? error.message : String(error)
    console.error('Plane collection sync failed:', error)
    await persistStatus().catch((persistError) => console.error('Plane collection status save failed:', persistError))
  }).finally(async () => {
    lastFinishedAt = new Date().toISOString()
    hasLocalResult = true
    await persistStatus().catch((error) => console.error('Plane completion status save failed:', error))
    progress.running = false
    progress.phase = 'idle'
    syncTask = null
  })
  return true
}

export async function listPlaneCollectionItems() {
  const rows = await prisma.changeAssociation.findMany({
    where: { entityType: COLLECTION_TYPE, entityId: COLLECTION_ID },
    include: { change: { select: {
      id: true, externalKey: true, title: true, url: true, workspaceSlug: true, projectId: true,
      stateGroup: true, approvalStatus: true, priority: true,
      plannedStart: true, plannedEnd: true, lastSyncedAt: true,
      _count: { select: { batchJobs: true, maintenanceHosts: true, selfHealingApprovals: true } },
    } } },
  })
  return rows.map((row) => {
    const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata as Record<string, unknown> : {}
    const change = row.change
    const labels = Array.isArray(metadata.labels) ? metadata.labels.flatMap((value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return []
      const label = value as Record<string, unknown>
      if (typeof label.id !== 'string') return []
      return [{ id: label.id, name: typeof label.name === 'string' ? label.name : label.id, color: typeof label.color === 'string' ? label.color : null }]
    }) : []
    return {
      id: change.id,
      externalKey: change.externalKey,
      title: change.title,
      url: planeWorkItemUrl({ identifier: change.externalKey }, change.workspaceSlug) || change.url,
      projectId: change.projectId,
      projectKey: typeof metadata.projectKey === 'string' ? metadata.projectKey : change.externalKey.split('-')[0],
      labels,
      stateGroup: change.stateGroup,
      approvalStatus: change.approvalStatus,
      priority: change.priority,
      plannedStart: change.plannedStart?.toISOString(),
      plannedEnd: change.plannedEnd?.toISOString(),
      lastSyncedAt: change.lastSyncedAt?.toISOString(),
      reasons: Array.isArray(metadata.reasons) ? metadata.reasons : [],
      memberIds: Array.isArray(metadata.memberIds) ? metadata.memberIds : [],
      linkedCount: change._count.batchJobs + change._count.maintenanceHosts + change._count.selfHealingApprovals,
    }
  }).sort((a, b) => (b.lastSyncedAt || '').localeCompare(a.lastSyncedAt || ''))
}

export function startPlaneCollectionScheduler() {
  if (schedulerStarted) return
  schedulerStarted = true
  const tick = async () => {
    try {
      const rule = await getPlaneCollectionRule()
      schedulerError = null
      if (!rule.memberIds.length) return
      triggerPlaneCollectionSync()
    } catch (error) {
      schedulerError = error instanceof Error ? error.message : String(error)
      console.error('Plane collection scheduler failed:', error)
    }
  }
  const scheduleNext = (after: Date) => {
    const next = nextPlaneCollectionSyncAt(after)
    nextScheduledAt = next
    setTimeout(() => {
      void tick()
      scheduleNext(new Date(Math.max(Date.now(), next.getTime())))
    }, Math.max(0, next.getTime() - Date.now()))
  }
  scheduleNext(new Date())
}
