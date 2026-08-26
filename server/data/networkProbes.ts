import { prisma } from '../db/prisma'
import { assertProbeHostReady, loadProbeHostConnection } from './hostConnections'
import { resolveAlert } from './alerts'
import { ingestAlert } from '../services/alertIngestionService'
import { probeNetwork, probeNetworkFromHost, type NetworkProbeInput, type NetworkProbeType } from '../remote/networkProbe'
import { shanghaiTime } from '../utils/time'

export interface NetworkProbeRuleInput {
  name: string; description?: string; enabled?: boolean; type: NetworkProbeType; target?: string; port?: number | null; url?: string | null
  method?: 'GET' | 'HEAD'; keyword?: string; expectedStatus?: number | null; expectedAddress?: string | null; sourceHostId?: string | null
  timeoutMs?: number; intervalSeconds?: number; failureThreshold?: number; cooldownMinutes?: number; alertLevel?: string
}

const sourceInclude = { sourceHost: { select: { id: true, ip: true, hostname: true, os: true } } }

function normalizeInput(input: NetworkProbeRuleInput) {
  const type = input.type
  if (type === 'tcp' && !input.port) throw new Error('TCP 探测必须填写端口')
  if (type === 'http' && !input.url) throw new Error('HTTP 探测必须填写 URL')
  if (type === 'http') {
    const url = new URL(input.url!)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('HTTP 探测仅支持 http/https URL')
  }
  return {
    name: input.name.trim(), description: input.description?.trim() || '', enabled: input.enabled !== false, type, target: input.target?.trim() || (type === 'http' ? new URL(input.url!).hostname : ''),
    port: type === 'tcp' ? input.port : null, url: type === 'http' ? input.url?.trim() : null, method: input.method || 'GET', keyword: type === 'http' ? input.keyword?.trim() || '' : '',
    expectedStatus: type === 'http' ? input.expectedStatus : null, expectedAddress: type === 'dns' ? input.expectedAddress?.trim() || null : null, sourceHostId: input.sourceHostId || null,
    timeoutMs: Math.min(120000, Math.max(500, input.timeoutMs || 5000)), intervalSeconds: Math.min(86400, Math.max(10, input.intervalSeconds || 60)),
    failureThreshold: Math.min(100, Math.max(1, input.failureThreshold || 3)), cooldownMinutes: Math.min(10080, Math.max(1, input.cooldownMinutes || 30)), alertLevel: input.alertLevel || '警告',
  }
}

function toRule<T extends { createdAt: Date; updatedAt: Date; lastCheckedAt: Date | null; lastTriggeredAt: Date | null; lastHealthyAt: Date | null }>(item: T) {
  return { ...item, lastCheckedAt: item.lastCheckedAt ? shanghaiTime(item.lastCheckedAt) : undefined, lastTriggeredAt: item.lastTriggeredAt ? shanghaiTime(item.lastTriggeredAt) : undefined, lastHealthyAt: item.lastHealthyAt ? shanghaiTime(item.lastHealthyAt) : undefined, createdAt: shanghaiTime(item.createdAt), updatedAt: shanghaiTime(item.updatedAt) }
}

export async function listNetworkProbeRules() {
  const rules = await prisma.networkProbeRule.findMany({ include: sourceInclude, orderBy: { createdAt: 'desc' } })
  return rules.map(toRule)
}

export async function listNetworkProbeHistories(ruleId?: string) {
  const items = await prisma.networkProbeHistory.findMany({ where: { ruleId }, include: { rule: { include: sourceInclude } }, orderBy: { checkedAt: 'desc' }, take: 100 })
  return items.map((item) => ({ ...item, rule: toRule(item.rule), checkedAt: shanghaiTime(item.checkedAt), createdAt: shanghaiTime(item.createdAt) }))
}

export async function createNetworkProbeRule(input: NetworkProbeRuleInput) {
  const data = normalizeInput(input)
  if (data.sourceHostId) await assertProbeHostReady(data.sourceHostId)
  return toRule(await prisma.networkProbeRule.create({ data, include: sourceInclude }))
}

export async function updateNetworkProbeRule(id: string, input: NetworkProbeRuleInput) {
  const data = normalizeInput(input)
  if (data.sourceHostId) await assertProbeHostReady(data.sourceHostId)
  return toRule(await prisma.networkProbeRule.update({ where: { id }, data, include: sourceInclude }))
}

export async function deleteNetworkProbeRule(id: string) { await prisma.networkProbeRule.delete({ where: { id } }) }

async function resolveActiveAlerts(ruleId: string) {
  const alerts = await prisma.alert.findMany({ where: { relatedType: 'network_probe_rule', relatedId: ruleId, status: { not: '已解决' } }, select: { id: true } })
  for (const alert of alerts) await resolveAlert(alert.id, '网络探测')
}

function probeInput(rule: Awaited<ReturnType<typeof prisma.networkProbeRule.findUnique>>): NetworkProbeInput {
  if (!rule) throw new Error('网络探测规则不存在')
  return { type: rule.type as NetworkProbeType, target: rule.target, port: rule.port || undefined, url: rule.url || undefined, method: rule.method as 'GET' | 'HEAD', keyword: rule.keyword, expectedStatus: rule.expectedStatus || undefined, expectedAddress: rule.expectedAddress || undefined, timeoutMs: rule.timeoutMs }
}

export async function evaluateNetworkProbeRule(id: string, options: { force?: boolean } = {}) {
  const rule = await prisma.networkProbeRule.findUnique({ where: { id }, include: sourceInclude })
  if (!rule) throw new Error('网络探测规则不存在')
  if (!rule.enabled && !options.force) return { checked: false, skippedReason: '规则已停用', rule: toRule(rule) }
  const now = new Date()
  if (!options.force && rule.lastCheckedAt && now.getTime() - rule.lastCheckedAt.getTime() < rule.intervalSeconds * 1000) return { checked: false, skippedReason: '未到检查间隔', rule: toRule(rule) }
  let result
  try {
    if (rule.sourceHostId) {
      const { connection } = await loadProbeHostConnection(rule.sourceHostId, rule.timeoutMs + 10000)
      result = await probeNetworkFromHost(connection, probeInput(rule))
    } else result = await probeNetwork(probeInput(rule))
  } catch (error) {
    result = { ok: false, latencyMs: 0, responseSnippet: '', errorMessage: error instanceof Error ? error.message : String(error) }
  }
  const failures = result.ok ? 0 : rule.consecutiveFailures + 1
  let alertId: string | undefined
  let notificationResults: string[] = []
  const dueForAlert = !rule.lastTriggeredAt || now.getTime() - rule.lastTriggeredAt.getTime() >= rule.cooldownMinutes * 60_000
  if (result.ok) await resolveActiveAlerts(rule.id)
  else if (failures >= rule.failureThreshold && dueForAlert) {
    const source = rule.sourceHost ? `${rule.sourceHost.ip} · ${rule.sourceHost.hostname}` : '平台服务端'
    const target = rule.type === 'http' ? rule.url! : `${rule.target}${rule.port ? `:${rule.port}` : ''}`
    const alertResult = await ingestAlert({
      level: rule.alertLevel as '紧急' | '严重' | '警告' | '提示', time: shanghaiTime(now), service: target, title: `网络探测异常：${rule.name}`,
      content: `${rule.type.toUpperCase()} 探测连续失败 ${failures} 次。\n目标：${target}\n探测源：${source}\n耗时：${result.latencyMs}ms\n原因：${result.errorMessage || '未通过预期校验'}`,
      owner: '网络探测', source: '网络探测', relatedType: 'network_probe_rule', relatedId: rule.id, fingerprint: `network-probe:${rule.id}`,
      metadata: { ruleId: rule.id, type: rule.type, target, sourceHostId: rule.sourceHostId, probeHostId: rule.sourceHostId, latencyMs: result.latencyMs, statusCode: result.statusCode, resolvedAddress: result.resolvedAddress },
    })
    alertId = alertResult.alert?.id
    notificationResults = alertResult.notificationResults || []
  }
  await prisma.$transaction([
    prisma.networkProbeRule.update({ where: { id: rule.id }, data: { lastCheckedAt: now, lastHealthyAt: result.ok ? now : rule.lastHealthyAt, consecutiveFailures: failures, lastStatus: result.ok ? 'healthy' : 'failed', lastLatencyMs: result.latencyMs, lastResolvedAddress: result.resolvedAddress || null, lastStatusCode: result.statusCode || null, lastResponseSnippet: result.responseSnippet, lastError: result.errorMessage || null, ...(alertId ? { lastTriggeredAt: now, triggerCount: { increment: 1 } } : {}) } }),
    prisma.networkProbeHistory.create({ data: { ruleId: rule.id, status: result.ok ? 'healthy' : 'failed', latencyMs: result.latencyMs, resolvedAddress: result.resolvedAddress, statusCode: result.statusCode, responseSnippet: result.responseSnippet, errorMessage: result.errorMessage, alertId, notificationResults, checkedAt: now } }),
  ])
  return { checked: true, triggered: Boolean(alertId), consecutiveFailures: failures, ...result, rule: toRule(await prisma.networkProbeRule.findUniqueOrThrow({ where: { id: rule.id }, include: sourceInclude })) }
}

export async function evaluateNetworkProbeRulesOnce() {
  const rules = await prisma.networkProbeRule.findMany({ where: { enabled: true }, select: { id: true } })
  for (const rule of rules) await evaluateNetworkProbeRule(rule.id)
  return rules.length
}
