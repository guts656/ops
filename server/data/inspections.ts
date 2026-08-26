import type { Prisma } from '../../src/generated/prisma/client'
import { prisma } from '../db/prisma'
import { getPlatformTaskSnapshots } from '../services/platformRuntime'
import { shanghaiTime } from '../utils/time'

export type InspectionCheckKey = 'database' | 'platform_tasks' | 'hosts_agents' | 'resources' | 'alerts' | 'services_containers' | 'log_chain'

interface InspectionCheckResult {
  checkKey: InspectionCheckKey
  name: string
  category: string
  status: 'passed' | 'warning' | 'failed'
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
  return templates.map((item) => ({ ...item, checks: jsonChecks(item.checks), createdAt: item.createdAt.toISOString(), updatedAt: item.updatedAt.toISOString() }))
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
  const status = abnormal.length ? 'failed' : starting.length ? 'warning' : 'passed'
  return {
    checkKey: 'platform_tasks', name: '后台任务运行状态', category: '平台', status,
    detail: abnormal.length ? `${abnormal.length} 个后台任务失败或已停滞。` : starting.length ? `${starting.length} 个后台任务正在启动。` : `${tasks.length} 个后台任务运行正常。`,
    evidence: { total: tasks.length, abnormal: abnormal.map((item) => ({ key: item.key, name: item.name, health: item.health, error: item.lastError })), starting: starting.map((item) => item.name) },
  }
}

async function checkHostsAgents(): Promise<InspectionCheckResult> {
  const now = new Date()
  const hosts = await prisma.host.findMany({ select: { id: true, ip: true, hostname: true, status: true, agentStatus: true, agentVersion: true, lastMetricAt: true, maintenanceEnabled: true, maintenanceUntil: true } })
  const active = hosts.filter((host) => !host.maintenanceEnabled || (host.maintenanceUntil && host.maintenanceUntil <= now))
  const abnormal = active.filter((host) => host.status !== '在线' || host.agentStatus !== '正常' || !host.lastMetricAt || now.getTime() - host.lastMetricAt.getTime() > 5 * 60_000)
  const ratio = active.length ? abnormal.length / active.length : 0
  return {
    checkKey: 'hosts_agents', name: '主机与 Agent', category: '主机', status: ratio > 0.25 ? 'failed' : abnormal.length ? 'warning' : 'passed',
    detail: abnormal.length ? `${abnormal.length}/${active.length} 台非维护主机状态或心跳异常。` : `${active.length} 台非维护主机均在线且心跳正常。`,
    evidence: { total: hosts.length, active: active.length, maintenance: hosts.length - active.length, abnormal: abnormal.map((host) => ({ id: host.id, ip: host.ip, hostname: host.hostname, status: host.status, agentStatus: host.agentStatus, agentVersion: host.agentVersion, lastMetricAt: host.lastMetricAt?.toISOString() })) },
  }
}

async function checkResources(): Promise<InspectionCheckResult> {
  const hosts = await prisma.host.findMany({ where: { status: '在线' }, select: { id: true, ip: true, hostname: true, cpu: true, memory: true, disk: true } })
  const warning = hosts.filter((host) => Math.max(host.cpu, host.memory, host.disk) >= 80)
  const critical = warning.filter((host) => Math.max(host.cpu, host.memory, host.disk) >= 90)
  return {
    checkKey: 'resources', name: '资源水位', category: '主机', status: critical.length ? 'failed' : warning.length ? 'warning' : 'passed',
    detail: critical.length ? `${critical.length} 台在线主机资源使用率达到 90%。` : warning.length ? `${warning.length} 台在线主机资源使用率达到 80%。` : `${hosts.length} 台在线主机资源水位低于 80%。`,
    evidence: { threshold: 80, hosts: warning.map((host) => ({ id: host.id, ip: host.ip, hostname: host.hostname, cpu: host.cpu, memory: host.memory, disk: host.disk })) },
  }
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
  const statuses = await prisma.hostLogCollectionStatus.findMany({ include: { host: { select: { ip: true, hostname: true } } }, orderBy: { sampledAt: 'desc' } })
  const staleCutoff = Date.now() - 10 * 60_000
  const abnormal = statuses.filter((item) => item.status !== 'ok' || item.sampledAt.getTime() < staleCutoff || Boolean(item.errorMessage))
  return { checkKey: 'log_chain', name: '日志采集链路', category: '日志', status: abnormal.length ? 'warning' : 'passed', detail: abnormal.length ? `${abnormal.length}/${statuses.length} 台已上报日志状态的主机存在异常或状态过期。` : `${statuses.length} 台主机的日志采集状态正常。`, evidence: { total: statuses.length, abnormal: abnormal.map((item) => ({ hostId: item.hostId, ip: item.host.ip, hostname: item.host.hostname, status: item.status, sampledAt: item.sampledAt.toISOString(), error: item.errorMessage })) } }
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

export async function runInspection(templateId: string, operator: string) {
  await ensureBuiltinInspectionTemplates()
  const template = await prisma.inspectionTemplate.findFirst({ where: { id: templateId, enabled: true } })
  if (!template) throw new Error('巡检模板不存在或已停用')
  const run = await prisma.inspectionRun.create({ data: { templateId: template.id, templateName: template.name, status: 'running', summary: '巡检执行中', operator } })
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
  const status = failed ? 'failed' : warning ? 'warning' : 'passed'
  const summary = `共检查 ${results.length} 项：通过 ${results.length - failed - warning}，关注 ${warning}，异常 ${failed}。`
  await prisma.$transaction([
    ...results.map((item, index) => prisma.inspectionRunItem.create({ data: { runId: run.id, checkKey: item.checkKey, name: item.name, category: item.category, status: item.status, detail: item.detail, evidence: item.evidence as Prisma.InputJsonValue, sortOrder: index } })),
    prisma.inspectionRun.update({ where: { id: run.id }, data: { status, summary, completedAt: new Date() } }),
  ])
  return (await listInspectionRuns(100)).find((item) => item.id === run.id)
}
