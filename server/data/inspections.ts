import { aggregateStatus, evaluateLogs, evaluateResources, isActive, isFresh, METRIC_MAX_AGE_MS, type CheckStatus } from './inspectionQuality'
import type { Prisma } from '../../src/generated/prisma/client'
import { prisma } from '../db/prisma'
import { getPlatformTaskSnapshots } from '../services/platformRuntime'
import { shanghaiTime } from '../utils/time'
import { inspectionScheduleSchema, nextInspectionTime, shouldNotifyInspection } from '../utils/inspectionSchedule'
import { runDistributedJob } from '../services/schedulerRuntime'
import { notifyInspection } from '../services/inspectionNotification'
import { HttpError } from '../utils/httpError'

export type InspectionCheckKey = 'database' | 'platform_tasks' | 'hosts_agents' | 'resources' | 'alerts' | 'services_containers' | 'log_chain'

interface InspectionCheckResult {
  checkKey: InspectionCheckKey
  name: string
  category: string
  status: CheckStatus
  detail: string
  evidence: Record<string, unknown>
}

const builtinTemplates = [
  {
    id: 'inspection-full',
    name: '平台综合巡检',
    description: '检查平台任务、主机 Agent、资源、告警、服务容器和日志采集链路。',
    checks: ['database', 'platform_tasks', 'hosts_agents', 'resources', 'alerts', 'services_containers', 'log_chain'] as InspectionCheckKey[],
  },
  {
    id: 'inspection-hosts',
    name: '主机与 Agent 巡检',
    description: '聚焦主机在线状态、Agent 心跳与资源水位。',
    checks: ['hosts_agents', 'resources'] as InspectionCheckKey[],
  },
  {
    id: 'inspection-monitoring',
    name: '监控链路巡检',
    description: '检查后台评估任务、未处理告警与日志采集状态。',
    checks: ['platform_tasks', 'alerts', 'log_chain'] as InspectionCheckKey[],
  },
]

function jsonChecks(value: Prisma.JsonValue): InspectionCheckKey[] {
  if (!Array.isArray(value)) return []
  const allowed = new Set<InspectionCheckKey>(['database', 'platform_tasks', 'hosts_agents', 'resources', 'alerts', 'services_containers', 'log_chain'])
  return value.filter((item): item is InspectionCheckKey => typeof item === 'string' && allowed.has(item as InspectionCheckKey))
}

export async function ensureBuiltinInspectionTemplates() {
  for (const template of builtinTemplates) {
    await prisma.inspectionTemplate.upsert({
      where: { id: template.id },
      create: { ...template, builtin: true, createdBy: 'system', checks: template.checks },
      update: { name: template.name, description: template.description, enabled: true, builtin: true, checks: template.checks },
    })
  }
}

export async function listInspectionTemplates() {
  await ensureBuiltinInspectionTemplates()
  const templates = await prisma.inspectionTemplate.findMany({ where: { enabled: true }, orderBy: [{ builtin: 'desc' }, { createdAt: 'asc' }] })
  return templates.map((item) => ({ ...item, checks: jsonChecks(item.checks), nextRunAt: item.nextRunAt ? shanghaiTime(item.nextRunAt) : null, lastScheduledAt: item.lastScheduledAt ? shanghaiTime(item.lastScheduledAt) : null, createdAt: item.createdAt.toISOString(), updatedAt: item.updatedAt.toISOString() }))
}

export async function updateInspectionSchedule(templateId: string, input: unknown) {
  const settings = inspectionScheduleSchema.parse(input)
  const result = await runDistributedJob(`inspection:${templateId}`, async () => {
    const template = await prisma.inspectionTemplate.findFirst({ where: { id: templateId, enabled: true } })
    if (!template) throw new HttpError(404, '巡检模板不存在或已停用')
    // Changing only notifications must not postpone a due execution.
    const nextRunAt = !settings.scheduleEnabled ? null : template.scheduleEnabled && template.dailyTime === settings.dailyTime && template.nextRunAt
      ? template.nextRunAt : nextInspectionTime(settings.dailyTime)
    await prisma.inspectionTemplate.update({ where: { id: templateId }, data: { ...settings, nextRunAt } })
    return true
  })
  if (!result) throw new HttpError(409, '该模板正在巡检或保存设置，请稍后重试')
}

export async function listInspectionRuns(limit = 30) {
  const runs = await prisma.inspectionRun.findMany({ include: { items: { orderBy: { sortOrder: 'asc' } } }, orderBy: { startedAt: 'desc' }, take: Math.min(100, Math.max(1, limit)) })
  return runs.map((run) => ({
    ...run,
    startedAt: shanghaiTime(run.startedAt),
    completedAt: run.completedAt ? shanghaiTime(run.completedAt) : undefined,
    createdAt: shanghaiTime(run.createdAt),
  }))
}

async function checkDatabase(): Promise<InspectionCheckResult> {
  const started = Date.now()
  await prisma.$queryRaw`SELECT 1`
  const latencyMs = Date.now() - started
  return { checkKey: 'database', name: '数据库连接', category: '平台', status: latencyMs > 1000 ? 'warning' : 'passed', detail: `PostgreSQL 查询成功，耗时 ${latencyMs}ms。`, evidence: { latencyMs } }
}

async function checkPlatformTasks(): Promise<InspectionCheckResult> {
  const tasks = getPlatformTaskSnapshots()
  const abnormal = tasks.filter((item) => ['failed', 'stale'].includes(item.health))
  const starting = tasks.filter((item) => item.health === 'starting')
  const status = !tasks.length ? 'no_data' : abnormal.length ? 'failed' : starting.length ? 'warning' : 'passed'
  return {
    checkKey: 'platform_tasks', name: '后台任务运行状态', category: '平台', status,
    detail: !tasks.length ? '未发现后台任务运行数据，无法判断。' : abnormal.length ? `${abnormal.length} 个后台任务失败或已停滞。` : starting.length ? `${starting.length} 个后台任务正在启动。` : `${tasks.length} 个后台任务运行正常。`,
    evidence: { total: tasks.length, abnormal: abnormal.map((item) => ({ key: item.key, name: item.name, health: item.health, error: item.lastError })), starting: starting.map((item) => item.name) },
  }
}

async function checkHostsAgents(): Promise<InspectionCheckResult> {
  const now = new Date()
  const hosts = await prisma.host.findMany({ select: { id: true, ip: true, hostname: true, status: true, agentStatus: true, agentVersion: true, lastMetricAt: true, maintenanceEnabled: true, maintenanceUntil: true } })
  const active = hosts.filter((host) => isActive(host, now.getTime()))
  const abnormal = active.filter((host) => host.status !== '在线' || host.agentStatus !== '正常' || !isFresh(host.lastMetricAt, now.getTime(), METRIC_MAX_AGE_MS))
  const ratio = active.length ? abnormal.length / active.length : 0
  return {
    checkKey: 'hosts_agents', name: '主机与 Agent', category: '主机', status: !active.length ? 'skipped' : ratio > 0.25 ? 'failed' : abnormal.length ? 'warning' : 'passed',
    detail: !active.length ? '没有非维护主机，跳过主机与 Agent 检查。' : abnormal.length ? `${abnormal.length}/${active.length} 台非维护主机状态或心跳异常。` : `${active.length} 台非维护主机均在线且心跳正常。`,
    evidence: { total: hosts.length, active: active.length, maintenance: hosts.length - active.length, abnormal: abnormal.map((host) => ({ id: host.id, ip: host.ip, hostname: host.hostname, status: host.status, agentStatus: host.agentStatus, agentVersion: host.agentVersion, lastMetricAt: host.lastMetricAt?.toISOString() })) },
  }
}

async function checkResources(): Promise<InspectionCheckResult> {
  const hosts = await prisma.host.findMany({ select: { id: true, ip: true, hostname: true, status: true, cpu: true, memory: true, disk: true, lastMetricAt: true, maintenanceEnabled: true, maintenanceUntil: true } })
  return { checkKey: 'resources', name: '资源水位', category: '主机', ...evaluateResources(hosts) }
}

async function checkAlerts(): Promise<InspectionCheckResult> {
  const [active, severe] = await Promise.all([
    prisma.alert.count({ where: { status: { not: '已解决' }, isSuppressed: false } }),
    prisma.alert.count({ where: { status: { not: '已解决' }, isSuppressed: false, level: { in: ['紧急', '严重'] } } }),
  ])
  return { checkKey: 'alerts', name: '未处理告警', category: '告警', status: severe ? 'failed' : active ? 'warning' : 'passed', detail: severe ? `${active} 条告警未解决，其中 ${severe} 条为紧急或严重。` : active ? `${active} 条告警待处理。` : '当前没有未解决告警。', evidence: { active, severe } }
}

async function checkServicesContainers(): Promise<InspectionCheckResult> {
  const [services, containers] = await Promise.all([
    prisma.alert.count({ where: { source: 'Agent服务监控', status: { not: '已解决' }, isSuppressed: false } }),
    prisma.alert.count({ where: { source: 'Agent容器监控', status: { not: '已解决' }, isSuppressed: false } }),
  ])
  const total = services + containers
  return { checkKey: 'services_containers', name: '服务与容器', category: '应用', status: total ? 'warning' : 'passed', detail: total ? `${services} 条服务异常告警和 ${containers} 条容器异常告警尚未解决。` : '当前没有未解决的服务或容器监控告警。', evidence: { activeServiceAlerts: services, activeContainerAlerts: containers } }
}

async function checkLogChain(): Promise<InspectionCheckResult> {
  const [hosts, rules, statuses] = await Promise.all([
    prisma.host.findMany({ select: { id: true, ip: true, hostname: true, group: true, maintenanceEnabled: true, maintenanceUntil: true } }),
    prisma.logCollectionRule.findMany({ where: { enabled: true } }),
    prisma.hostLogCollectionStatus.findMany(),
  ])
  return { checkKey: 'log_chain', name: '日志采集链路', category: '日志', ...evaluateLogs(hosts, rules, statuses) }
}

const checkHandlers: Record<InspectionCheckKey, () => Promise<InspectionCheckResult>> = {
  database: checkDatabase,
  platform_tasks: checkPlatformTasks,
  hosts_agents: checkHostsAgents,
  resources: checkResources,
  alerts: checkAlerts,
  services_containers: checkServicesContainers,
  log_chain: checkLogChain,
}

export async function runInspection(templateId: string, operator: string, trigger: 'manual' | 'scheduled' = 'manual') {
  const result = await runDistributedJob(`inspection:${templateId}`, () => executeInspection(templateId, operator, trigger))
  if (!result && trigger === 'manual') throw new HttpError(409, '该模板正在巡检，请稍后重试')
  return result
}

async function executeInspection(templateId: string, operator: string, trigger: 'manual' | 'scheduled') {
  await ensureBuiltinInspectionTemplates()
  const template = await prisma.inspectionTemplate.findFirst({ where: { id: templateId, enabled: true } })
  if (!template) throw new Error('巡检模板不存在或已停用')
  const now = new Date()
  if (trigger === 'scheduled') {
    // Recheck while holding the distributed template lock, including after restart.
    if (!template.scheduleEnabled || !template.nextRunAt || template.nextRunAt > now) return undefined
  }
  const data = { templateId: template.id, templateName: template.name, status: 'running', summary: '巡检执行中', operator, trigger }
  const run = trigger === 'scheduled' ? await prisma.$transaction(async (tx) => {
    const created = await tx.inspectionRun.create({ data })
    await tx.inspectionTemplate.update({ where: { id: template.id }, data: { nextRunAt: nextInspectionTime(template.dailyTime, now), lastScheduledAt: now } })
    return created
  }) : await prisma.inspectionRun.create({ data })
  try {
    const results: InspectionCheckResult[] = []
    for (const key of jsonChecks(template.checks)) {
      try {
        results.push(await checkHandlers[key]())
      } catch (error) {
        results.push({ checkKey: key, name: key, category: '平台', status: 'failed', detail: `检查执行失败：${error instanceof Error ? error.message : String(error)}`, evidence: {} })
      }
    }
    const failed = results.filter((item) => item.status === 'failed').length
    const warning = results.filter((item) => item.status === 'warning').length
    const noData = results.filter((item) => item.status === 'no_data').length
    const skipped = results.filter((item) => item.status === 'skipped').length
    const passed = results.filter((item) => item.status === 'passed').length
    const status = aggregateStatus(results.map((item) => item.status))
    const summary = `共检查 ${results.length} 项：通过 ${passed}，关注 ${warning}，异常 ${failed}，数据不足 ${noData}，跳过 ${skipped}。`
    await prisma.$transaction([
      ...results.map((item, index) => prisma.inspectionRunItem.create({ data: { runId: run.id, checkKey: item.checkKey, name: item.name, category: item.category, status: item.status, detail: item.detail, evidence: item.evidence as Prisma.InputJsonValue, sortOrder: index } })),
      prisma.inspectionRun.update({ where: { id: run.id }, data: { status, summary, completedAt: new Date() } }),
    ])
    if (trigger === 'scheduled' && template.notifyOnAbnormal && shouldNotifyInspection(status)) {
      const notificationResults = await notifyInspection({ id: run.id, templateName: template.name, status, summary, items: results })
      await prisma.inspectionRun.update({ where: { id: run.id }, data: { notificationResults } })
    }
    const completed = await prisma.inspectionRun.findUniqueOrThrow({ where: { id: run.id }, include: { items: { orderBy: { sortOrder: 'asc' } } } })
    return { ...completed, startedAt: shanghaiTime(completed.startedAt), completedAt: completed.completedAt ? shanghaiTime(completed.completedAt) : undefined, createdAt: shanghaiTime(completed.createdAt) }
  } catch (error) {
    // Do not leave an unfinished run when persistence or notification bookkeeping fails.
    await prisma.inspectionRun.updateMany({ where: { id: run.id, status: 'running' }, data: { status: 'failed', summary: `巡检执行失败：${error instanceof Error ? error.message : String(error)}`, completedAt: new Date() } }).catch(() => {})
    throw error
  }
}
