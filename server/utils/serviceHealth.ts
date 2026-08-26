export type ServiceImportance = '核心' | '重要' | '普通'
export type ServiceHealthStatus = '健康' | '警告' | '异常' | '未知' | '维护'
export type ServiceStatusBucket = 'healthy' | 'warning' | 'abnormal' | 'unknown'

export interface ServiceHealthPolicy {
  service: string
  enabled: boolean
  importance: ServiceImportance
  expectedInstances: number
  minHealthyInstances: number
  staleAfterMinutes: number
}

export function isHostMaintenanceActive(
  host: { maintenanceEnabled: boolean; maintenanceUntil?: Date | null },
  now = new Date(),
) {
  return Boolean(host.maintenanceEnabled && (!host.maintenanceUntil || host.maintenanceUntil > now))
}

export interface ServiceHealthSettings {
  scope: 'auto' | 'configured'
  defaultStaleAfterMinutes: number
  policies: ServiceHealthPolicy[]
}

export interface EffectiveServiceHealthPolicy extends ServiceHealthPolicy {
  configured: boolean
}

export interface ServiceHealthInstance {
  statusBucket: ServiceStatusBucket
  lastReportedAt: Date
  hostOnline?: boolean
}

export interface ServiceHealthEvaluation {
  status: ServiceHealthStatus
  healthScore: number | null
  reason: string
  healthyInstances: number
  warningInstances: number
  abnormalInstances: number
  unknownInstances: number
  maintenanceInstances: number
  expectedInstances: number
  minHealthyInstances: number
}

export const defaultServiceHealthSettings: ServiceHealthSettings = {
  scope: 'auto',
  defaultStaleAfterMinutes: 5,
  policies: [],
}

function integer(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, Math.round(parsed)))
}

function importance(value: unknown): ServiceImportance {
  return value === '核心' || value === '重要' || value === '普通' ? value : '普通'
}

export function normalizeServiceName(name: string) {
  const value = String(name || '').trim()
  const withoutPrefix = value.startsWith('container:') ? value.slice('container:'.length) : value
  const swarmTaskName = withoutPrefix.match(/^(.+)\.\d+\.[a-z0-9]{8,}$/i)
  return swarmTaskName ? swarmTaskName[1] : withoutPrefix
}

function serviceKey(name: string) {
  return normalizeServiceName(name).toLocaleLowerCase('en-US')
}

export function normalizeServiceHealthSettings(value: unknown): ServiceHealthSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Partial<ServiceHealthSettings>
    : {}
  const defaultStaleAfterMinutes = integer(raw.defaultStaleAfterMinutes, defaultServiceHealthSettings.defaultStaleAfterMinutes, 1, 120)
  const policies = Array.isArray(raw.policies) ? raw.policies : []
  const unique = new Map<string, ServiceHealthPolicy>()

  for (const item of policies) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const input = item as Partial<ServiceHealthPolicy>
    const service = normalizeServiceName(String(input.service || ''))
    if (!service) continue
    const expectedInstances = integer(input.expectedInstances, 1, 1, 1000)
    const minHealthyInstances = integer(input.minHealthyInstances, expectedInstances, 1, expectedInstances)
    unique.set(serviceKey(service), {
      service,
      enabled: input.enabled !== false,
      importance: importance(input.importance),
      expectedInstances,
      minHealthyInstances,
      staleAfterMinutes: integer(input.staleAfterMinutes, defaultStaleAfterMinutes, 1, 120),
    })
  }

  return { scope: raw.scope === 'configured' ? 'configured' : 'auto', defaultStaleAfterMinutes, policies: Array.from(unique.values()) }
}

export function resolveServiceHealthPolicy(settings: ServiceHealthSettings, service: string, currentInstances: number): EffectiveServiceHealthPolicy {
  const configured = settings.policies.find((policy) => serviceKey(policy.service) === serviceKey(service))
  if (configured) return { ...configured, configured: true }
  const expectedInstances = Math.max(1, currentInstances)
  return {
    service: normalizeServiceName(service),
    enabled: true,
    importance: '普通',
    expectedInstances,
    minHealthyInstances: expectedInstances,
    staleAfterMinutes: settings.defaultStaleAfterMinutes,
    configured: false,
  }
}

export function serviceImportanceWeight(value: ServiceImportance) {
  if (value === '核心') return 5
  if (value === '重要') return 3
  return 1
}

export function serviceInstanceBucket(instance: ServiceHealthInstance, staleAfterMinutes: number, now = new Date()): ServiceStatusBucket {
  if (instance.hostOnline === false) return 'abnormal'
  const staleAfterMs = staleAfterMinutes * 60_000
  if (now.getTime() - instance.lastReportedAt.getTime() > staleAfterMs) return 'unknown'
  return instance.statusBucket
}

export function evaluateServiceHealth(
  instances: ServiceHealthInstance[],
  policy: EffectiveServiceHealthPolicy,
  options: { maintenanceInstances?: number; now?: Date } = {},
): ServiceHealthEvaluation {
  const now = options.now ?? new Date()
  const maintenanceInstances = Math.max(0, options.maintenanceInstances ?? 0)
  const expectedInstances = Math.max(0, policy.expectedInstances - maintenanceInstances)
  const minHealthyInstances = Math.max(0, Math.min(expectedInstances, policy.minHealthyInstances))

  if (expectedInstances === 0 && maintenanceInstances > 0) {
    return {
      status: '维护',
      healthScore: null,
      reason: `${maintenanceInstances} 个实例处于维护，暂不参与健康度`,
      healthyInstances: 0,
      warningInstances: 0,
      abnormalInstances: 0,
      unknownInstances: 0,
      maintenanceInstances,
      expectedInstances,
      minHealthyInstances,
    }
  }

  if (!instances.length) {
    return {
      status: '异常',
      healthScore: 0,
      reason: `未发现可用实例，期望 ${expectedInstances} 个`,
      healthyInstances: 0,
      warningInstances: 0,
      abnormalInstances: expectedInstances,
      unknownInstances: 0,
      maintenanceInstances,
      expectedInstances,
      minHealthyInstances,
    }
  }

  const buckets = instances.map((instance) => serviceInstanceBucket(instance, policy.staleAfterMinutes, now))
  const count = (bucket: ServiceStatusBucket) => buckets.filter((value) => value === bucket).length
  const healthyInstances = count('healthy')
  const warningInstances = count('warning')
  const abnormalInstances = count('abnormal')
  const unknownInstances = count('unknown')
  const freshInstances = instances.length - unknownInstances

  if (!freshInstances) {
    return {
      status: '未知',
      healthScore: null,
      reason: `全部 ${unknownInstances} 个实例超过 ${policy.staleAfterMinutes} 分钟未上报`,
      healthyInstances,
      warningInstances,
      abnormalInstances,
      unknownInstances,
      maintenanceInstances,
      expectedInstances,
      minHealthyInstances,
    }
  }

  const availableUnits = healthyInstances + warningInstances * 0.5
  const healthScore = Math.max(0, Math.min(100, Math.round((availableUnits / Math.max(1, expectedInstances)) * 1000) / 10))
  const degradedCapacity = healthyInstances + warningInstances
  let status: ServiceHealthStatus
  if (healthyInstances < minHealthyInstances) {
    status = degradedCapacity >= minHealthyInstances && abnormalInstances === 0 ? '警告' : '异常'
  } else if (healthyInstances < expectedInstances || warningInstances > 0 || abnormalInstances > 0 || unknownInstances > 0) {
    status = '警告'
  } else {
    status = '健康'
  }

  const details = [`健康 ${healthyInstances}/${expectedInstances}`, `最低 ${minHealthyInstances}`]
  if (warningInstances) details.push(`警告 ${warningInstances}`)
  if (abnormalInstances) details.push(`异常 ${abnormalInstances}`)
  if (unknownInstances) details.push(`过期 ${unknownInstances}`)

  return {
    status,
    healthScore,
    reason: details.join('，'),
    healthyInstances,
    warningInstances,
    abnormalInstances,
    unknownInstances,
    maintenanceInstances,
    expectedInstances,
    minHealthyInstances,
  }
}
