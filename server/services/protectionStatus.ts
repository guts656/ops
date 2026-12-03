import { prisma } from '../db/prisma.ts'

export type ProtectionSignalKey = 'firewall' | 'antivirus' | 'backup' | 'baseline'
export type ProtectionSignalState = 'unconfigured' | 'pending' | 'healthy' | 'warning' | 'error' | 'stale'
export type ProtectionHostState = 'offline' | 'attention' | 'partial' | 'covered' | 'unconfigured'
export type ProtectionConfig = Record<'firewall' | 'antivirus' | 'backup', boolean>
const defaultConfig: ProtectionConfig = { firewall: true, antivirus: true, backup: true }

export interface ProtectionSignal {
  key: ProtectionSignalKey
  label: string
  state: ProtectionSignalState
  summary: string
  lastObservedAt?: string
  source?: string
  details?: string[]
}

export interface ProtectionHost {
  hostId: string
  hostname: string
  ip: string
  os: string
  group: string
  hostStatus: string
  agentStatus: string
  maintenanceActive: boolean
  state: ProtectionHostState
  signals: ProtectionSignal[]
  config: ProtectionConfig
}

interface HostInput {
  id: string
  hostname: string
  ip: string
  os: string
  group: string
  status: string
  agentStatus: string
  maintenanceEnabled: boolean
  maintenanceUntil: Date | null
}

interface ReportInput {
  hostId: string
  sampledAt: Date
  signals: unknown
}

interface BaselineInput {
  hostId: string
  name: string
  intervalMinutes: number
  lastCheckedAt: Date | null
  lastStatus: string
  lastError: string | null
}

const REPORT_MAX_AGE_MS = 2 * 60 * 60 * 1000
const signalDefinitions = [
  { key: 'firewall', label: '防火墙' },
  { key: 'antivirus', label: '防病毒' },
  { key: 'backup', label: '备份' },
] as const

function reportSignal(definition: typeof signalDefinitions[number], report: ReportInput | undefined, now: Date): ProtectionSignal {
  const base = { key: definition.key, label: definition.label }
  if (!report) return { ...base, state: 'pending', summary: '等待 Agent 防护检查' }
  const rows = Array.isArray(report.signals) ? report.signals : []
  const row = rows.find((item) => item && typeof item === 'object' && item.key === definition.key) as Record<string, unknown> | undefined
  if (!row || typeof row.summary !== 'string' || !['unconfigured', 'pending', 'healthy', 'warning', 'error'].includes(String(row.state))) {
    return { ...base, state: 'pending', summary: 'Agent 尚未返回此项检查' }
  }
  const state = row.state as ProtectionSignalState
  const result: ProtectionSignal = {
    ...base, state, summary: row.summary,
    lastObservedAt: typeof row.observedAt === 'string' ? row.observedAt : report.sampledAt.toISOString(),
    source: typeof row.source === 'string' ? row.source : undefined,
    details: Array.isArray(row.details) ? row.details.filter((item): item is string => typeof item === 'string') : undefined,
  }
  if (state !== 'unconfigured' && now.getTime() - report.sampledAt.getTime() > REPORT_MAX_AGE_MS) {
    return { ...result, state: 'stale', summary: 'Agent 防护检查超过 2 小时未更新' }
  }
  return result
}

function baselineSignal(baselines: BaselineInput[], now: Date): ProtectionSignal {
  const base = { key: 'baseline' as const, label: '配置基线' }
  if (!baselines.length) return { ...base, state: 'unconfigured', summary: '未配置基线检查' }
  const failures = baselines.filter((item) => ['drift', 'error'].includes(item.lastStatus))
  if (failures.length) {
    return {
      ...base, state: 'error', summary: `${failures.length}/${baselines.length} 项检查异常`,
      details: failures.map((item) => `${item.name}：${item.lastStatus === 'drift' ? '配置漂移' : item.lastError || '检查失败'}`),
    }
  }
  const pending = baselines.filter((item) => item.lastStatus !== 'compliant' || !item.lastCheckedAt)
  if (pending.length) return { ...base, state: 'pending', summary: `${pending.length}/${baselines.length} 项尚未完成检查` }
  const stale = baselines.filter((item) => now.getTime() - item.lastCheckedAt!.getTime() > Math.max(item.intervalMinutes * 2, 30) * 60_000)
  const oldest = baselines.reduce((date, item) => item.lastCheckedAt! < date ? item.lastCheckedAt! : date, baselines[0].lastCheckedAt!)
  if (stale.length) {
    return { ...base, state: 'stale', summary: `${stale.length}/${baselines.length} 项检查已过期`, lastObservedAt: oldest.toISOString(), details: stale.map((item) => item.name) }
  }
  return { ...base, state: 'healthy', summary: `${baselines.length} 项检查一致`, lastObservedAt: oldest.toISOString() }
}

export function buildProtectionHost(
  host: HostInput,
  report: ReportInput | undefined,
  baselines: BaselineInput[],
  now = new Date(),
  config: ProtectionConfig & { updatedAt?: Date } = defaultConfig,
): ProtectionHost {
  const signals: ProtectionSignal[] = [
    ...signalDefinitions.map((definition): ProtectionSignal => !config[definition.key]
      ? { ...definition, state: 'unconfigured', summary: '未启用此项检查' }
      : reportSignal(definition, config.updatedAt && report && report.sampledAt < config.updatedAt ? undefined : report, now)),
    baselineSignal(baselines, now),
  ]
  const states = signals.map((signal) => signal.state)
  const state: ProtectionHostState = host.status !== '在线' ? 'offline'
    : states.some((value) => ['error', 'warning', 'stale'].includes(value)) ? 'attention'
      : states.every((value) => value === 'unconfigured') ? 'unconfigured'
        : states.some((value) => value !== 'healthy') ? 'partial' : 'covered'

  return {
    hostId: host.id, hostname: host.hostname, ip: host.ip, os: host.os, group: host.group,
    hostStatus: host.status, agentStatus: host.agentStatus,
    maintenanceActive: host.maintenanceEnabled && (!host.maintenanceUntil || host.maintenanceUntil > now),
    state, signals, config: { firewall: config.firewall, antivirus: config.antivirus, backup: config.backup },
  }
}

export async function getProtectionConfig(hostId: string): Promise<ProtectionConfig> {
  return await prisma.hostProtectionConfig.findUnique({ where: { hostId }, select: { firewall: true, antivirus: true, backup: true } }) ?? defaultConfig
}

export async function saveProtectionConfig(hostId: string, config: ProtectionConfig) {
  return prisma.hostProtectionConfig.upsert({ where: { hostId }, create: { hostId, ...config }, update: config })
}

export async function getProtectionStatuses(): Promise<ProtectionHost[]> {
  const [hosts, reports, baselines, configs] = await Promise.all([
    prisma.host.findMany({
      select: { id: true, hostname: true, ip: true, os: true, group: true, status: true, agentStatus: true, maintenanceEnabled: true, maintenanceUntil: true },
      orderBy: [{ group: 'asc' }, { hostname: 'asc' }],
    }),
    prisma.hostProtectionReport.findMany({ select: { hostId: true, sampledAt: true, signals: true } }),
    prisma.configBaseline.findMany({ where: { enabled: true }, select: { hostId: true, name: true, intervalMinutes: true, lastCheckedAt: true, lastStatus: true, lastError: true } }),
    prisma.hostProtectionConfig.findMany(),
  ])
  const reportByHost = new Map(reports.map((item) => [item.hostId, item]))
  const baselinesByHost = new Map<string, BaselineInput[]>()
  for (const baseline of baselines) {
    const items = baselinesByHost.get(baseline.hostId) ?? []
    items.push(baseline)
    baselinesByHost.set(baseline.hostId, items)
  }
  const now = new Date()
  const configByHost = new Map(configs.map((item) => [item.hostId, item]))
  return hosts.map((host) => buildProtectionHost(host, reportByHost.get(host.id), baselinesByHost.get(host.id) ?? [], now, configByHost.get(host.id)))
}
