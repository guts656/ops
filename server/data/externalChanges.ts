import type { Prisma } from '../../src/generated/prisma/client'
import { prisma } from '../db/prisma'
import { getPlaneWorkItem, normalizePlaneWorkItem, addPlaneWorkItemComment, planeWorkItemUrl, type PlaneWorkItem } from '../services/planeClient'
import { planeProjectId } from '../config/env'
import { HttpError } from '../utils/httpError'

type ExternalChangeRow = NonNullable<Awaited<ReturnType<typeof prisma.externalChange.findFirst>>>

function id(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function validDate(value: Date | undefined) {
  return value && !Number.isNaN(value.getTime()) ? value : undefined
}

function toExternalChange(row: ExternalChangeRow) {
  return {
    id: row.id,
    provider: row.provider,
    externalId: row.externalId,
    externalKey: row.externalKey,
    workspaceSlug: row.workspaceSlug,
    projectId: row.projectId,
    title: row.title,
    url: row.provider === 'plane' ? planeWorkItemUrl({ identifier: row.externalKey }, row.workspaceSlug) || row.url : row.url,
    stateId: row.stateId || undefined,
    stateGroup: row.stateGroup || undefined,
    priority: row.priority || undefined,
    approvalStatus: row.approvalStatus || undefined,
    plannedStart: row.plannedStart?.toISOString(),
    plannedEnd: row.plannedEnd?.toISOString(),
    snapshot: row.snapshot,
    lastSyncedAt: row.lastSyncedAt?.toISOString(),
  }
}

async function upsertPlaneChange(item: PlaneWorkItem) {
  const normalized = normalizePlaneWorkItem(item)
  const data = {
    provider: normalized.provider,
    externalId: normalized.externalId,
    externalKey: normalized.externalKey,
    workspaceSlug: normalized.workspaceSlug,
    projectId: normalized.projectId,
    title: normalized.title,
    url: normalized.url,
    stateId: normalized.stateId,
    stateGroup: normalized.stateGroup,
    priority: normalized.priority,
    approvalStatus: normalized.approvalStatus,
    plannedStart: validDate(normalized.plannedStart),
    plannedEnd: validDate(normalized.plannedEnd),
    snapshot: normalized.snapshot as Prisma.InputJsonValue,
    lastSyncedAt: new Date(),
  }
  const row = await prisma.externalChange.upsert({
    where: { provider_externalId: { provider: 'plane', externalId: item.id } },
    update: data,
    create: { id: id('change'), ...data },
  })
  return toExternalChange(row)
}

export async function resolvePlaneChange(identifier: string) {
  const item = await getPlaneWorkItem(identifier)
  if (planeProjectId && item.project_id !== planeProjectId) throw new HttpError(400, '该 Plane 变更单不属于配置的项目')
  return upsertPlaneChange(item)
}

export async function getExternalChange(idValue: string) {
  const row = await prisma.externalChange.findUnique({ where: { id: idValue } })
  return row ? toExternalChange(row) : undefined
}

export async function associateExternalChange(changeId: string, entityType: string, entityId: string, relation = 'affected', metadata: Record<string, unknown> = {}) {
  return prisma.changeAssociation.upsert({
    where: { changeId_entityType_entityId_relation: { changeId, entityType, entityId, relation } },
    update: { metadata: metadata as Prisma.InputJsonValue },
    create: { id: id('change-link'), changeId, entityType, entityId, relation, metadata: metadata as Prisma.InputJsonValue },
  })
}

function configuredExecutionGroups() {
  const value = process.env.PLANE_EXECUTION_STATE_GROUPS?.trim()
  return new Set((value || 'started').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean))
}

function approvedValue(value?: string) {
  return ['approved', '已批准', '通过', 'approved_for_execution'].includes(value?.trim().toLowerCase() || '')
}

export function assertPlaneChangeExecutable(change: { stateGroup?: string; approvalStatus?: string; externalKey: string }) {
  if (change.approvalStatus && !approvedValue(change.approvalStatus)) {
    throw new HttpError(409, `Plane 变更单 ${change.externalKey} 当前审批状态为“${change.approvalStatus}”，暂不能执行`)
  }
  const groups = configuredExecutionGroups()
  if (change.stateGroup && !groups.has(change.stateGroup.toLowerCase())) {
    throw new HttpError(409, `Plane 变更单 ${change.externalKey} 当前状态组为“${change.stateGroup}”，允许执行状态组：${Array.from(groups).join('、')}`)
  }
  if (!change.stateGroup && !change.approvalStatus) {
    throw new HttpError(409, `Plane 变更单 ${change.externalKey} 缺少状态信息，无法确认是否已批准执行`)
  }
}

function commentHtml(text: string) {
  return text.replace(/[&<>"']/g, (value) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[value] || value)).replace(/\n/g, '<br>')
}

export async function writeBatchJobResultToPlane(jobId: string, status: string, summary: string) {
  const job = await prisma.batchJob.findUnique({ where: { id: jobId }, include: { externalChange: true, targets: true } })
  if (!job?.externalChange || status !== 'success' || job.status !== 'success' || !job.completedAt || !job.targets.length || job.targets.some((target) => target.status !== 'success')) return
  const succeeded = job.targets.filter((target) => target.status === 'success').length
  const failed = job.targets.filter((target) => target.status === 'failed').length
  const body = [
    `<p><strong>Ops Platform 批处理执行结果</strong></p>`,
    `<p>任务：${commentHtml(job.name)}<br>状态：${commentHtml(status)}<br>摘要：${commentHtml(summary)}<br>目标：${job.targets.length} 台，成功 ${succeeded} 台，失败 ${failed} 台</p>`,
    `<p>平台任务编号：${commentHtml(job.id)}</p>`,
  ].join('')
  try {
    await addPlaneWorkItemComment({ projectId: job.externalChange.projectId, externalId: job.externalChange.externalId }, body, `batch-result:${job.id}`)
  } catch (error) {
    console.error('Plane 执行结果回写失败:', error)
  }
}

export async function processPlaneWebhook(payload: Record<string, unknown>) {
  const eventId = typeof payload.event_id === 'string' ? payload.event_id : typeof payload.eventId === 'string' ? payload.eventId : ''
  if (!eventId) throw new Error('Plane Webhook 缺少 event_id')
  const eventType = typeof payload.event === 'string' ? payload.event : 'unknown'
  const deliveryId = typeof payload.delivery_id === 'string' ? payload.delivery_id : undefined
  const existing = await prisma.externalWebhookEvent.findUnique({ where: { provider_eventId: { provider: 'plane', eventId } } })
  if (existing) return { duplicate: true, eventId }

  const data = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data) ? payload.data as Record<string, unknown> : undefined
  const externalId = typeof data?.id === 'string' ? data.id : typeof payload.entity_id === 'string' ? payload.entity_id : ''
  const linkedChange = externalId ? await prisma.externalChange.findUnique({ where: { provider_externalId: { provider: 'plane', externalId } } }) : null
  let synchronized = false
  if (linkedChange && (eventType.startsWith('workitem.') || eventType.includes('WORK_ITEM_'))) {
    if (eventType.endsWith('.deleted') || eventType.includes('WORK_ITEM_DELETED')) {
      await prisma.externalChange.update({ where: { id: linkedChange.id }, data: { stateGroup: 'deleted', approvalStatus: null, lastSyncedAt: new Date() } })
    } else {
      const item = await getPlaneWorkItem(linkedChange.externalKey)
      if (planeProjectId && item.project_id !== planeProjectId) throw new HttpError(400, '该 Plane 变更单不属于配置的项目')
      await upsertPlaneChange(item)
    }
    synchronized = true
  }
  const recorded = await prisma.externalWebhookEvent.createMany({
    data: [{ id: id('plane-event'), provider: 'plane', eventId, deliveryId, eventType, payload: payload as Prisma.InputJsonValue }],
    skipDuplicates: true,
  })
  return { duplicate: recorded.count === 0, eventId, synchronized, externalKey: linkedChange?.externalKey }
}

export { toExternalChange }
