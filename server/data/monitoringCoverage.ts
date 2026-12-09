import { prisma } from '../db/prisma'
import { isActive, isFresh, METRIC_MAX_AGE_MS, LOG_MAX_AGE_MS } from './inspectionQuality'
import type { CoverageHost, CoverageState, MonitoringCoverage } from '../../src/types/monitoringCoverage'

type Host = { id: string; hostname: string; ip: string; group: string; owner: string; status: string; cpu: number; memory: number; disk: number; lastMetricAt: Date | null; maintenanceEnabled: boolean; maintenanceUntil: Date | null }
type LogRule = { enabled: boolean; scope: string; hostId: string | null; hostGroup: string | null; paths: string[] }
type ResourceRule = { name: string; enabled: boolean; hostScope: string; hostId: string | null; hostIds: string[]; hostGroup: string | null; metrics: string[] }
type Report = { hostId: string; sampledAt: Date; status: string; errorMessage: string | null }
const metricKeys = ['cpu', 'memory', 'disk'] as const
const iso = (date: Date | null | undefined) => date && Number.isFinite(date.getTime()) ? date.toISOString() : null

export function matchesResourceScope(rule: ResourceRule, host: Host) {
  if (!rule.enabled) return false
  if (rule.hostScope === 'all') return true
  if (rule.hostScope === 'single') return (rule.hostId || rule.hostIds[0]) === host.id
  if (rule.hostScope === 'multiple') return rule.hostIds.includes(host.id)
  return rule.hostScope === 'group' && Boolean(rule.hostGroup) && rule.hostGroup === host.group
}

export function buildMonitoringCoverage(hosts: Host[], logRules: LogRule[], resourceRules: ResourceRule[], reports: Report[], now = new Date()): MonitoringCoverage {
  const byHost = new Map(reports.map((report) => [report.hostId, report]))
  const rows: CoverageHost[] = hosts.map((host) => {
    const maintenance = !isActive(host, now.getTime())
    const report = byHost.get(host.id)
    const logConfigured = logRules.some((rule) => rule.enabled && rule.paths.some((path) => path.trim()) && ((rule.scope === 'host' && rule.hostId === host.id) || (rule.scope === 'group' && rule.hostGroup === host.group)))
    const matched = resourceRules.filter((rule) => matchesResourceScope(rule, host))
    const coveredMetrics = metricKeys.filter((metric) => matched.some((rule) => rule.metrics.includes(metric)))
    const missingMetrics = metricKeys.filter((metric) => !coveredMetrics.includes(metric))
    const metrics: CoverageState = maintenance ? 'maintenance' : !host.lastMetricAt ? 'missing' : !isFresh(host.lastMetricAt, now.getTime(), METRIC_MAX_AGE_MS) ? 'stale' : host.status !== '在线' || !metricKeys.every((key) => Number.isFinite(host[key]) && host[key] >= 0 && host[key] <= 100) ? 'error' : 'healthy'
    const logs: CoverageState = maintenance ? 'maintenance' : !logConfigured ? 'unconfigured' : !report ? 'missing' : !isFresh(report.sampledAt, now.getTime(), LOG_MAX_AGE_MS) ? 'stale' : report.status !== 'ok' || Boolean(report.errorMessage) ? 'error' : 'healthy'
    const rules: CoverageState = maintenance ? 'maintenance' : coveredMetrics.length === 3 ? 'healthy' : coveredMetrics.length ? 'partial' : 'unconfigured'
    return { id: host.id, hostname: host.hostname, ip: host.ip, group: host.group, owner: host.owner, maintenance, metrics, lastMetricAt: iso(host.lastMetricAt), logs, logConfigured, lastLogAt: iso(report?.sampledAt), logError: report?.errorMessage || null, rules, coveredMetrics, missingMetrics, ruleNames: matched.map((rule) => rule.name), needsAttention: !maintenance && [metrics, logs, rules].some((state) => state !== 'healthy') }
  })
  const active = rows.filter((row) => !row.maintenance)
  return { generatedAt: now.toISOString(), hosts: rows, summary: { total: rows.length, active: active.length, maintenance: rows.length - active.length, freshMetrics: active.filter((row) => row.metrics === 'healthy').length, logConfigured: active.filter((row) => row.logConfigured).length, healthyLogs: active.filter((row) => row.logs === 'healthy').length, unconfiguredLogs: active.filter((row) => !row.logConfigured).length, fullRules: active.filter((row) => row.rules === 'healthy').length, attention: active.filter((row) => row.needsAttention).length } }
}

export async function getMonitoringCoverage() {
  const [hosts, logRules, resourceRules, reports] = await Promise.all([
    prisma.host.findMany({ orderBy: [{ group: 'asc' }, { ip: 'asc' }], select: { id: true, hostname: true, ip: true, group: true, owner: true, status: true, cpu: true, memory: true, disk: true, lastMetricAt: true, maintenanceEnabled: true, maintenanceUntil: true } }),
    prisma.logCollectionRule.findMany({ where: { enabled: true }, select: { enabled: true, scope: true, hostId: true, hostGroup: true, paths: true } }),
    prisma.hostResourceMonitorRule.findMany({ where: { enabled: true }, select: { name: true, enabled: true, hostScope: true, hostId: true, hostIds: true, hostGroup: true, metrics: true } }),
    prisma.hostLogCollectionStatus.findMany({ select: { hostId: true, sampledAt: true, status: true, errorMessage: true } }),
  ])
  return buildMonitoringCoverage(hosts, logRules, resourceRules, reports)
}
