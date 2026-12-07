export type CheckStatus = 'passed' | 'warning' | 'failed' | 'no_data' | 'skipped'
export const METRIC_MAX_AGE_MS = 5 * 60_000
export const LOG_MAX_AGE_MS = 10 * 60_000

export function isActive(host: { maintenanceEnabled: boolean; maintenanceUntil: Date | null }, now: number) {
  return !host.maintenanceEnabled || (host.maintenanceUntil !== null && host.maintenanceUntil.getTime() <= now)
}

export function isFresh(date: Date | null, now: number, maxAge: number) {
  if (!date) return false
  const age = now - date.getTime()
  return Number.isFinite(age) && age >= 0 && age <= maxAge
}

function evidenceTime(date: Date | null | undefined) {
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null
}

export function aggregateStatus(statuses: CheckStatus[]): CheckStatus {
  for (const status of ['failed', 'no_data', 'warning', 'passed'] as const) {
    if (statuses.includes(status)) return status
  }
  return 'skipped'
}

interface ResourceHost {
  id: string; ip: string; hostname: string; status: string
  cpu: number; memory: number; disk: number; lastMetricAt: Date | null
  maintenanceEnabled: boolean; maintenanceUntil: Date | null
}

export function evaluateResources(hosts: ResourceHost[], now = Date.now()) {
  const active = hosts.filter((host) => isActive(host, now))
  const usable = (host: ResourceHost) => host.status === '在线' && isFresh(host.lastMetricAt, now, METRIC_MAX_AGE_MS)
    && [host.cpu, host.memory, host.disk].every((value) => Number.isFinite(value) && value >= 0 && value <= 100)
  const fresh = active.filter(usable)
  const missing = active.filter((host) => !usable(host)).map((host) => ({ id: host.id, ip: host.ip, hostname: host.hostname, lastMetricAt: evidenceTime(host.lastMetricAt), reason: host.status !== '在线' ? '主机不在线' : !isFresh(host.lastMetricAt, now, METRIC_MAX_AGE_MS) ? '指标缺失、过期或时间异常' : '资源指标无效' }))
  const warning = fresh.filter((host) => Math.max(host.cpu, host.memory, host.disk) >= 80)
  const critical = warning.filter((host) => Math.max(host.cpu, host.memory, host.disk) >= 90)
  const status: CheckStatus = !active.length ? 'skipped' : critical.length ? 'failed' : missing.length ? 'no_data' : warning.length ? 'warning' : 'passed'
  return {
    status,
    detail: !active.length ? '没有非维护主机，跳过资源检查。' : `应检查 ${active.length} 台，有效指标 ${fresh.length} 台，数据不足 ${missing.length} 台；达到 80% 的 ${warning.length} 台，其中达到 90% 的 ${critical.length} 台。`,
    evidence: { total: hosts.length, active: active.length, maintenance: hosts.length - active.length, fresh: fresh.length, maxAgeSeconds: METRIC_MAX_AGE_MS / 1000, threshold: 80, criticalThreshold: 90, missing, hosts: warning.map(({ id, ip, hostname, cpu, memory, disk }) => ({ id, ip, hostname, cpu, memory, disk })) },
  }
}

interface LogHost { id: string; ip: string; hostname: string; group: string; maintenanceEnabled: boolean; maintenanceUntil: Date | null }
interface LogRule { enabled: boolean; scope: string; hostId: string | null; hostGroup: string | null; paths: string[] }
interface LogReport { hostId: string; status: string; sampledAt: Date; errorMessage: string | null }

export function evaluateLogs(hosts: LogHost[], rules: LogRule[], reports: LogReport[], now = Date.now()) {
  const byHost = new Map(reports.map((report) => [report.hostId, report]))
  const scoped = hosts.filter((host) => byHost.has(host.id) || rules.some((rule) => rule.enabled && rule.paths.some((path) => path.trim()) && ((rule.scope === 'host' && rule.hostId === host.id) || (rule.scope === 'group' && rule.hostGroup === host.group))))
  const active = scoped.filter((host) => isActive(host, now))
  const missing: Record<string, unknown>[] = []
  const abnormal: Record<string, unknown>[] = []
  let healthy = 0
  for (const host of active) {
    const report = byHost.get(host.id)
    const identity = { hostId: host.id, ip: host.ip, hostname: host.hostname }
    if (!report || !isFresh(report.sampledAt, now, LOG_MAX_AGE_MS)) {
      missing.push({ ...identity, sampledAt: evidenceTime(report?.sampledAt), reason: report ? '状态过期或时间异常' : '尚未上报' })
    } else if (report.status !== 'ok' || report.errorMessage) {
      abnormal.push({ ...identity, status: report.status, sampledAt: evidenceTime(report.sampledAt), error: report.errorMessage })
    } else healthy++
  }
  const status: CheckStatus = !active.length ? 'skipped' : missing.length ? 'no_data' : abnormal.length ? 'warning' : 'passed'
  return {
    status,
    detail: !active.length ? '没有需要检查的非维护日志采集主机，跳过检查。' : `应上报 ${active.length} 台，正常 ${healthy} 台，异常 ${abnormal.length} 台，缺报或过期 ${missing.length} 台。`,
    evidence: { scope: '启用采集路径规则匹配的主机及已有状态上报的主机', total: active.length, healthy, maintenance: scoped.length - active.length, unconfigured: hosts.length - scoped.length, maxAgeSeconds: LOG_MAX_AGE_MS / 1000, missing, abnormal },
  }
}
