import { prisma } from '../db/prisma'
import type { Prisma } from '../../src/generated/prisma/client'
import { getPlaneCollectionRule, getPlaneCollectionStatus } from '../services/planeCollection'
import { getPlatformTaskSnapshots } from '../services/platformRuntime'

export const APPROVAL_OVERDUE_HOURS = 24
export const INSPECTION_OVERDUE_MS = 2 * 60_000
const previewLimit = 50

export function inspectionScheduleState(template: { enabled: boolean; scheduleEnabled: boolean; nextRunAt: Date | null }, latest: { status: string } | undefined, now: Date) {
  if (!template.enabled || !template.scheduleEnabled) return 'disabled'
  if (latest?.status === 'running') return 'running'
  if (!template.nextRunAt) return 'unscheduled'
  if (now.getTime() - template.nextRunAt.getTime() > INSPECTION_OVERDUE_MS) return 'overdue'
  return 'scheduled'
}

export async function getInspectionOperations(now = new Date()) {
  const templates = await prisma.inspectionTemplate.findMany({
    orderBy: { name: 'asc' },
    select: { id: true, name: true, enabled: true, scheduleEnabled: true, dailyTime: true, nextRunAt: true, lastScheduledAt: true,
      runs: { where: { trigger: 'scheduled' }, orderBy: { startedAt: 'desc' }, take: 1, select: { id: true, status: true, summary: true, startedAt: true, completedAt: true } } },
  })
  return {
    scheduler: getPlatformTaskSnapshots(now).find((task) => task.key === 'inspection-scheduler') ?? null,
    overdueMinutes: INSPECTION_OVERDUE_MS / 60_000,
    templates: templates.map(({ runs, ...template }) => ({ ...template,
      nextRunAt: template.nextRunAt?.toISOString() ?? null,
      lastScheduledAt: template.lastScheduledAt?.toISOString() ?? null,
      state: inspectionScheduleState(template, runs[0], now),
      latestRun: runs[0] ? { ...runs[0], startedAt: runs[0].startedAt.toISOString(), completedAt: runs[0].completedAt?.toISOString() ?? null } : null,
    })),
  }
}

export async function getPlaneOperations() {
  const [rule, status] = await Promise.all([getPlaneCollectionRule(), getPlaneCollectionStatus()])
  const enabled = rule.memberIds.length > 0 && (rule.matchAssignee || rule.matchMentions)
  return { ...status, enabled, memberCount: rule.memberIds.length,
    state: !enabled ? 'disabled' : status.running ? 'running' : status.schedulerError || status.lastError ? 'failed' : !status.schedulerStarted ? 'stopped' : !status.lastSuccessAt ? 'pending' : 'healthy',
    nextScheduledAt: enabled ? status.nextScheduledAt : null,
    schedule: '北京时间每天 08:00、10:00、12:00、14:00、16:00、18:00',
  }
}

export async function getBatchFollowups(now = new Date()) {
  const approvalWhere: Prisma.BatchJobWhereInput = { status: 'pending_approval', createdAt: { lte: new Date(now.getTime() - APPROVAL_OVERDUE_HOURS * 3_600_000) } }
  // Include legacy Agent execution timeouts whose uncertainty predates the explicit flag.
  const unknownWhere: Prisma.BatchJobTargetWhereInput = {
    OR: [
      { status: { notIn: ['success', 'pending_approval', 'rejected'] }, OR: [{ outcomeUnknown: true }, { exitCode: 124, job: { type: 'run_script' } }] },
      { rollbackStatus: 'unknown' },
    ],
  }
  const [pendingCount, unknownCount, pending, unknown] = await Promise.all([
    prisma.batchJob.count({ where: approvalWhere }),
    prisma.batchJobTarget.count({ where: unknownWhere }),
    prisma.batchJob.findMany({ where: approvalWhere, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: previewLimit,
      select: { id: true, name: true, operator: true, createdAt: true, summary: true } }),
    prisma.batchJobTarget.findMany({ where: unknownWhere, orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }], take: previewLimit,
      select: { id: true, jobId: true, hostname: true, hostIp: true, failureKind: true, summary: true, updatedAt: true, rollbackStatus: true, job: { select: { name: true, operator: true } } } }),
  ])
  return { approvalOverdueHours: APPROVAL_OVERDUE_HOURS, previewLimit, pendingCount, unknownCount,
    pending: pending.map((job) => ({ ...job, createdAt: job.createdAt.toISOString() })),
    unknown: unknown.map(({ job, ...target }) => ({ ...target, name: job.name, operator: job.operator, updatedAt: target.updatedAt.toISOString() })),
  }
}

export async function getOperationsFollowups(access: { inspection: boolean; batch: boolean }) {
  const [inspection, plane, batch] = await Promise.all([
    access.inspection ? getInspectionOperations() : null,
    access.batch ? getPlaneOperations() : null,
    access.batch ? getBatchFollowups() : null,
  ])
  return { generatedAt: new Date().toISOString(), inspection, plane, batch }
}
