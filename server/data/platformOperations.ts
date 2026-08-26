import { prisma } from '../db/prisma.ts'
import { AGENT_VERSION } from '../remote/agentInstaller.ts'
import { getOutboundNotificationSettings } from './settings.ts'
import { isAgentVersionAtLeast, SELF_UPDATE_MIN_AGENT_VERSION, WINDOWS_SELF_UPDATE_MIN_AGENT_VERSION } from './hosts.ts'
import { getPlatformTaskSnapshots } from '../services/platformRuntime.ts'

export type AgentGovernanceStatus = 'current' | 'updateable' | 'updating' | 'offline' | 'manual' | 'unmanaged'

interface PageInput {
  page?: number
  pageSize?: number
}

interface DeliveryFilters extends PageInput {
  channel?: string
  status?: string
  eventType?: string
  keyword?: string
  hours?: number
}

interface AgentFleetFilters extends PageInput {
  keyword?: string
  os?: string
  status?: AgentGovernanceStatus
  version?: string
}

function pageValues(input: PageInput) {
  const page = Math.max(1, input.page ?? 1)
  const pageSize = Math.min(200, Math.max(1, input.pageSize ?? 20))
  return { page, pageSize, skip: (page - 1) * pageSize }
}

function latestUpdateJob(host: { agentJobs: Array<{ id: string; status: string; summary: string; startedAt: Date; completedAt: Date | null; operator: string }> }) {
  const job = host.agentJobs[0]
  return job ? {
    id: job.id,
    status: job.status,
    summary: job.summary,
    operator: job.operator,
    startedAt: job.startedAt.toISOString(),
    completedAt: job.completedAt?.toISOString(),
  } : undefined
}

function governanceStatus(host: {
  os: string
  status: string
  agentStatus: string
  agentVersion: string
  agentTokenHash: string | null
  agentJobs: Array<{ status: string }>
}): AgentGovernanceStatus {
  if (host.agentJobs[0] && ['pending', 'running'].includes(host.agentJobs[0].status)) return 'updating'
  if (!host.agentTokenHash || host.agentStatus === '未安装') return 'unmanaged'
  if (host.status !== '在线' || host.agentStatus !== '正常') return 'offline'
  if (host.agentVersion === AGENT_VERSION) return 'current'
  const minimum = host.os === 'Windows' ? WINDOWS_SELF_UPDATE_MIN_AGENT_VERSION : SELF_UPDATE_MIN_AGENT_VERSION
  return isAgentVersionAtLeast(host.agentVersion, minimum) ? 'updateable' : 'manual'
}

async function loadAgentFleet() {
  const hosts = await prisma.host.findMany({
    select: {
      id: true,
      ip: true,
      hostname: true,
      os: true,
      osVersion: true,
      group: true,
      tags: true,
      status: true,
      agentStatus: true,
      agentVersion: true,
      agentTokenHash: true,
      lastMetricAt: true,
      lastHeartbeat: true,
      agentJobs: {
        where: { type: 'update_agent' },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { id: true, status: true, summary: true, startedAt: true, completedAt: true, operator: true },
      },
    },
    orderBy: [{ os: 'asc' }, { ip: 'asc' }],
  })
  return hosts.map((host) => ({
    id: host.id,
    ip: host.ip,
    hostname: host.hostname,
    os: host.os,
    osVersion: host.osVersion,
    group: host.group,
    tags: host.tags,
    hostStatus: host.status,
    agentStatus: host.agentStatus,
    agentVersion: host.agentVersion,
    governanceStatus: governanceStatus(host),
    lastMetricAt: host.lastMetricAt?.toISOString(),
    lastHeartbeat: host.lastHeartbeat,
    latestUpdateJob: latestUpdateJob(host),
  }))
}

function fleetSummary(hosts: Awaited<ReturnType<typeof loadAgentFleet>>) {
  const count = (status: AgentGovernanceStatus) => hosts.filter((host) => host.governanceStatus === status).length
  const versions = Array.from(hosts.reduce((map, host) => {
    const key = `${host.os}:${host.agentVersion || '-'}`
    const current = map.get(key) ?? { os: host.os, version: host.agentVersion || '-', count: 0 }
    current.count += 1
    map.set(key, current)
    return map
  }, new Map<string, { os: string; version: string; count: number }>()).values())
    .sort((left, right) => right.count - left.count || left.version.localeCompare(right.version))
  return {
    targetVersion: AGENT_VERSION,
    minimumSelfUpdateVersion: { Linux: SELF_UPDATE_MIN_AGENT_VERSION, Windows: WINDOWS_SELF_UPDATE_MIN_AGENT_VERSION },
    total: hosts.length,
    current: count('current'),
    updateable: count('updateable'),
    updating: count('updating'),
    offline: count('offline'),
    manual: count('manual'),
    unmanaged: count('unmanaged'),
    versions,
  }
}

export async function getAgentFleet(filters: AgentFleetFilters = {}) {
  const allHosts = await loadAgentFleet()
  const keyword = filters.keyword?.trim().toLowerCase()
  const filtered = allHosts.filter((host) => {
    if (filters.os && host.os !== filters.os) return false
    if (filters.status && host.governanceStatus !== filters.status) return false
    if (filters.version && host.agentVersion !== filters.version) return false
    if (keyword && ![host.ip, host.hostname, host.group, ...host.tags].some((value) => value.toLowerCase().includes(keyword))) return false
    return true
  })
  const { page, pageSize, skip } = pageValues(filters)
  return { summary: fleetSummary(allHosts), data: filtered.slice(skip, skip + pageSize), pagination: { page, pageSize, total: filtered.length } }
}

export async function listNotificationDeliveries(filters: DeliveryFilters = {}) {
  const { page, pageSize, skip } = pageValues(filters)
  const since = new Date(Date.now() - Math.min(24 * 90, Math.max(1, filters.hours ?? 24)) * 60 * 60 * 1000)
  const keyword = filters.keyword?.trim()
  const where = {
    createdAt: { gte: since },
    channel: filters.channel || undefined,
    status: filters.status || undefined,
    eventType: filters.eventType || undefined,
    OR: keyword ? [
      { contentPreview: { contains: keyword, mode: 'insensitive' as const } },
      { entityId: { contains: keyword, mode: 'insensitive' as const } },
      { providerMessage: { contains: keyword, mode: 'insensitive' as const } },
      { errorMessage: { contains: keyword, mode: 'insensitive' as const } },
    ] : undefined,
  }
  const [rows, total] = await Promise.all([
    prisma.notificationDelivery.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: pageSize }),
    prisma.notificationDelivery.count({ where }),
  ])
  return {
    data: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    pagination: { page, pageSize, total },
  }
}

async function notificationSummary() {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000)
  const [byStatus, byChannel, settings] = await Promise.all([
    prisma.notificationDelivery.groupBy({ by: ['status'], where: { createdAt: { gte: since }, finalAttempt: true }, _count: { _all: true } }),
    prisma.notificationDelivery.groupBy({ by: ['channel', 'status'], where: { createdAt: { gte: since }, finalAttempt: true }, _count: { _all: true } }),
    getOutboundNotificationSettings(),
  ])
  const statusCount = (status: string) => byStatus.find((item) => item.status === status)?._count._all ?? 0
  return {
    periodHours: 24,
    success: statusCount('success'),
    failed: statusCount('failed'),
    skipped: statusCount('skipped'),
    byChannel: byChannel.map((item) => ({ channel: item.channel, status: item.status, count: item._count._all })),
    channels: {
      inApp: { enabled: settings.inApp.enabled },
      dingTalk: { enabled: settings.dingTalk.enabled, configured: Boolean(settings.dingTalk.webhookUrl?.trim()) },
      weCom: { enabled: settings.weCom.enabled, configured: Boolean(settings.weCom.webhookUrl?.trim()) },
    },
  }
}

export async function getPlatformOperationsOverview() {
  const databaseStartedAt = Date.now()
  await prisma.$queryRaw`SELECT 1`
  const databaseLatencyMs = Date.now() - databaseStartedAt
  const [deliveries, fleet] = await Promise.all([notificationSummary(), loadAgentFleet()])
  const schedulers = getPlatformTaskSnapshots()
  const unhealthyTasks = schedulers.filter((task) => ['failed', 'stale'].includes(task.health)).length
  const memory = process.memoryUsage()
  return {
    generatedAt: new Date().toISOString(),
    status: unhealthyTasks || deliveries.failed ? 'warning' : 'healthy',
    api: {
      status: 'healthy',
      uptimeSeconds: Math.round(process.uptime()),
      nodeVersion: process.version,
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
    },
    database: { status: 'healthy', latencyMs: databaseLatencyMs },
    schedulers: {
      healthy: schedulers.filter((task) => task.health === 'healthy').length,
      warning: unhealthyTasks,
      running: schedulers.filter((task) => task.health === 'running').length,
      disabled: schedulers.filter((task) => task.health === 'disabled').length,
      tasks: schedulers,
    },
    notifications: deliveries,
    agents: fleetSummary(fleet),
  }
}
