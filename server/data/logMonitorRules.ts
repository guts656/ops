import type { Prisma } from '../../src/generated/prisma/client'
import { prisma } from '../db/prisma'
import { isHostInMaintenance } from './hosts'
import { ingestAlert } from '../services/alertIngestionService'
import { disableGeneratedMonitorSelfHealingBinding, normalizeAndValidateMonitorSelfHealingBinding, normalizeMonitorSelfHealingBinding, syncMonitorSelfHealingBinding } from '../services/monitorSelfHealingBinding'
import type { LogMonitorAlertRecord, LogMonitorMatchEvidence, LogMonitorNotification, LogMonitorRule, LogMonitorRuleInput, LogMonitorTimeRange } from '../types/log'
import { getHostLogCollectionPaths } from './logCollectionRules'
import { startOfShanghaiTodayUtc } from './logs'
import { shanghaiTime } from '../utils/time'
import { resolveLogMonitorAlertService } from '../utils/logMonitorService'
import { isLogMonitorScheduleActive } from '../services/logMonitorSchedule'

type LogMonitorRuleRow = NonNullable<Awaited<ReturnType<typeof prisma.logMonitorRule.findFirst>>>
type LogMonitorAlertRow = NonNullable<Awaited<ReturnType<typeof prisma.logMonitorAlert.findFirst>>>

type EvaluateResult = {
  rule: LogMonitorRule
  matchedCount: number
  matchedKeywords: string[]
  sampleLogIds: string[]
  triggered: boolean
  skippedReason?: string
}

export type AgentLocalLogMonitorResult = {
  ruleId: string
  matchedCount: number
  matchedKeywords?: string[]
  matchedSources?: string[]
  matchedFiles?: string[]
  matches?: Array<Pick<LogMonitorMatchEvidence, 'file' | 'lineNumber' | 'line'> & { matchedKeywords?: string[] }>
  readLines?: number
  windowStart?: Date
  windowEnd?: Date
  lastError?: string
}

const weekdayMap = [7, 1, 2, 3, 4, 5, 6]

function nowText(date = new Date()) {
  return shanghaiTime(date)
}

function normalizeKeywords(values: string[] = []) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean))).slice(0, 20)
}

function matchEvidenceValue(value: unknown): LogMonitorMatchEvidence[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const evidence = item as Partial<LogMonitorMatchEvidence>
    const file = typeof evidence.file === 'string' ? evidence.file.slice(0, 1024) : ''
    const line = typeof evidence.line === 'string' ? evidence.line.slice(0, 2048) : ''
    const lineNumber = Math.max(0, Math.floor(Number(evidence.lineNumber || 0)))
    if (!file || lineNumber < 1) return []
    return [{
      hostId: typeof evidence.hostId === 'string' ? evidence.hostId : undefined,
      file,
      lineNumber,
      line,
      matchedKeywords: normalizeKeywords(Array.isArray(evidence.matchedKeywords) ? evidence.matchedKeywords : []),
      sampledAt: typeof evidence.sampledAt === 'string' ? evidence.sampledAt : '',
    }]
  }).slice(0, 20)
}

function normalizeTimeRanges(ranges: LogMonitorTimeRange[] | undefined) {
  return (ranges ?? [])
    .map((range) => {
      const daysOfWeek = Array.from(new Set((range.daysOfWeek ?? []).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7))).sort()
      return {
        start: range.start?.trim(),
        end: range.end?.trim(),
        ...(daysOfWeek.length ? { daysOfWeek } : {}),
        ...(range.dayOffset === 1 ? { dayOffset: 1 as const } : {}),
      }
    })
    .filter((range) => /^\d{2}:\d{2}$/.test(range.start) && /^\d{2}:\d{2}$/.test(range.end) && range.start < range.end)
    .slice(0, 8)
}

function normalizeHolidays(values: string[] | undefined) {
  return Array.from(new Set((values ?? []).map((value) => value.trim()).filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)))).slice(0, 80)
}

function notificationValue(value: unknown): LogMonitorNotification {
  const notification = value as Partial<LogMonitorNotification> | undefined
  return {
    receivers: notification?.receivers || undefined,
  }
}

function bindingValue(value: unknown, fallbackCooldown: number) {
  return normalizeMonitorSelfHealingBinding(value, fallbackCooldown) as LogMonitorRule['selfHealingBinding']
}

async function normalizeSelfHealingBinding(value: unknown, fallbackCooldown: number) {
  return normalizeAndValidateMonitorSelfHealingBinding(value, fallbackCooldown) as Promise<LogMonitorRule['selfHealingBinding']>
}

function toRule(rule: LogMonitorRuleRow): LogMonitorRule {
  return {
    id: rule.id,
    name: rule.name,
    description: rule.description,
    enabled: rule.enabled,
    service: rule.service || undefined,
    level: rule.level as LogMonitorRule['level'] | undefined,
    hostId: rule.hostId || undefined,
    hostScope: rule.hostScope as LogMonitorRule['hostScope'],
    hostIds: rule.hostIds,
    hostGroup: rule.hostGroup || undefined,
    source: rule.source || undefined,
    keywords: rule.keywords,
    threshold: rule.threshold,
    windowMinutes: rule.windowMinutes,
    cooldownMinutes: rule.cooldownMinutes,
    alertLevel: rule.alertLevel as LogMonitorRule['alertLevel'],
    daysOfWeek: rule.daysOfWeek,
    timeRanges: Array.isArray(rule.timeRanges) ? rule.timeRanges as unknown as LogMonitorTimeRange[] : [],
    holidayMode: rule.holidayMode as LogMonitorRule['holidayMode'],
    holidays: rule.holidays,
    notification: notificationValue(rule.notification),
    selfHealingBinding: bindingValue(rule.selfHealingBinding, rule.cooldownMinutes),
    generatedSelfHealingRuleId: rule.generatedSelfHealingRuleId ?? undefined,
    generatedAlertHandlingRuleId: rule.generatedAlertHandlingRuleId ?? undefined,
    lastEvaluatedAt: rule.lastEvaluatedAt?.toISOString(),
    lastTriggeredAt: rule.lastTriggeredAt?.toISOString(),
    triggerCount: rule.triggerCount,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  }
}

function toAlertRecord(record: LogMonitorAlertRow): LogMonitorAlertRecord {
  return {
    id: record.id,
    ruleId: record.ruleId,
    alertId: record.alertId,
    matchedCount: record.matchedCount,
    windowStart: record.windowStart.toISOString(),
    windowEnd: record.windowEnd.toISOString(),
    matchedKeywords: record.matchedKeywords,
    sampleLogIds: record.sampleLogIds,
    matchEvidence: matchEvidenceValue(record.matchEvidence),
    notificationResults: record.notificationResults,
    createdAt: record.createdAt.toISOString(),
  }
}

function normalizeHostScope(input: LogMonitorRuleInput) {
  const hostIds = Array.from(new Set((input.hostIds ?? []).map((hostId) => hostId.trim()).filter(Boolean)))
  const hostScope = input.hostScope ?? (input.hostId ? 'single' : 'all')
  if (hostScope === 'single') {
    const hostId = input.hostId?.trim() || hostIds[0]
    if (!hostId) throw new Error('请选择主机')
    return { hostScope, hostId, hostIds: [hostId], hostGroup: null }
  }
  if (hostScope === 'multiple') {
    if (!hostIds.length) throw new Error('请选择至少一台主机')
    return { hostScope, hostId: null, hostIds, hostGroup: null }
  }
  if (hostScope === 'group') {
    const hostGroup = input.hostGroup?.trim()
    if (!hostGroup) throw new Error('请选择主机组')
    return { hostScope, hostId: null, hostIds: [], hostGroup }
  }
  return { hostScope: 'all' as const, hostId: null, hostIds: [], hostGroup: null }
}

function hasMatchCondition(keywords: string[], input: LogMonitorRuleInput, hostScope: ReturnType<typeof normalizeHostScope>) {
  return Boolean(keywords.length || input.level || input.service?.trim() || input.source?.trim() || hostScope.hostScope !== 'all')
}

async function ruleData(input: LogMonitorRuleInput) {
  const keywords = normalizeKeywords(input.keywords)
  const hostScope = normalizeHostScope(input)
  if (!hasMatchCondition(keywords, input, hostScope)) throw new Error('请至少填写关键字或选择日志级别/服务/来源/主机范围')
  const cooldownMinutes = Math.max(1, Math.floor(input.cooldownMinutes ?? 30))
  return {
    name: input.name.trim(),
    description: input.description?.trim() ?? '',
    enabled: input.enabled ?? true,
    service: input.service?.trim() || null,
    level: input.level || null,
    hostId: hostScope.hostId,
    hostScope: hostScope.hostScope,
    hostIds: hostScope.hostIds,
    hostGroup: hostScope.hostGroup,
    source: input.source?.trim() || null,
    keywords,
    threshold: Math.max(1, Math.floor(input.threshold)),
    windowMinutes: Math.max(1, Math.floor(input.windowMinutes)),
    cooldownMinutes,
    alertLevel: input.alertLevel ?? '警告',
    daysOfWeek: Array.from(new Set((input.daysOfWeek ?? []).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7))).sort(),
    timeRanges: normalizeTimeRanges(input.timeRanges) as unknown as Prisma.InputJsonValue,
    holidayMode: input.holidayMode ?? 'ignore',
    holidays: normalizeHolidays(input.holidays),
    notification: notificationValue(input.notification) as unknown as Prisma.InputJsonValue,
    selfHealingBinding: await normalizeSelfHealingBinding(input.selfHealingBinding, cooldownMinutes) as unknown as Prisma.InputJsonValue,
  }
}

function localDateParts(date: Date) {
  const text = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
  const [datePart, timePart] = text.replaceAll('/', '-').split(' ')
  return { date: datePart, time: timePart, weekday: weekdayMap[date.getDay()] }
}

function expandDateTemplate(value: string | undefined, date = new Date()) {
  if (!value) return undefined
  const current = localDateParts(date)
  const [year, month, day] = current.date.split('-')
  return value
    .replaceAll('%Y', year)
    .replaceAll('%m', month)
    .replaceAll('%d', day)
}

function sourceWhere(source: string | undefined, date = new Date()): Prisma.AppLogWhereInput['source'] {
  const value = expandDateTemplate(source?.trim(), date)
  if (!value) return undefined
  if (value === 'file') return { notIn: ['docker', 'eventlog:Application', 'eventlog:System', 'smoke'] }
  if (value.endsWith('\\') || value.endsWith('/')) return { startsWith: value }
  if (/^[a-zA-Z]:[\\/][^*?]*$/.test(value) && !/\.(log|txt)$/i.test(value)) return { startsWith: value.endsWith('\\') ? value : `${value}\\` }
  if (value.startsWith('/') && !/\.(log|txt)$/i.test(value)) return { startsWith: value.endsWith('/') ? value : `${value}/` }
  return value
}

function base64Text(value: string | undefined | null) {
  return Buffer.from(value ?? '', 'utf8').toString('base64')
}

function looksLikeFileSource(value: string | undefined) {
  const source = value?.trim()
  if (!source || source === 'file') return false
  return /^[a-zA-Z]:[\\/]/.test(source) || source.startsWith('\\\\') || source.startsWith('/')
}

function ruleAppliesToHost(rule: LogMonitorRule, host: { id: string; group: string }) {
  const scope = rule.hostScope ?? (rule.hostId ? 'single' : 'all')
  if (scope === 'all') return true
  if (scope === 'single') return (rule.hostId || rule.hostIds[0]) === host.id
  if (scope === 'multiple') return rule.hostIds.includes(host.id)
  if (scope === 'group') return Boolean(rule.hostGroup && rule.hostGroup === host.group)
  return false
}

function isRuleActive(rule: LogMonitorRule, date = new Date()) {
  return isLogMonitorScheduleActive(rule, date)
}

function inCooldown(rule: LogMonitorRule, date = new Date()) {
  if (!rule.lastTriggeredAt) return false
  return date.getTime() - new Date(rule.lastTriggeredAt).getTime() < rule.cooldownMinutes * 60_000
}

function keywordWhere(keywords: string[]) {
  return keywords.map((keyword) => ({ message: { contains: keyword, mode: 'insensitive' as const } }))
}

type RuleHostFilter = { hostId?: Prisma.AppLogWhereInput['hostId']; targetHostIds?: string[]; skippedReason?: string }

async function resolveRuleHostFilter(rule: LogMonitorRule): Promise<RuleHostFilter> {
  const scope = rule.hostScope ?? (rule.hostId ? 'single' : 'all')
  if (scope === 'all') return {}
  if (scope === 'single') {
    const hostId = rule.hostId || rule.hostIds[0]
    return hostId ? { hostId, targetHostIds: [hostId] } : { skippedReason: '未选择主机' }
  }
  if (scope === 'multiple') {
    const hostIds = Array.from(new Set(rule.hostIds.filter(Boolean)))
    return hostIds.length ? { hostId: { in: hostIds }, targetHostIds: hostIds } : { skippedReason: '未选择主机' }
  }
  if (!rule.hostGroup) return { skippedReason: '未选择主机组' }
  const hosts = await prisma.host.findMany({ where: { group: rule.hostGroup }, select: { id: true } })
  const hostIds = hosts.map((host) => host.id)
  return hostIds.length ? { hostId: { in: hostIds }, targetHostIds: hostIds } : { skippedReason: '主机组暂无主机' }
}

function targetText(rule: LogMonitorRule) {
  const scope = rule.hostScope ?? (rule.hostId ? 'single' : 'all')
  if (scope === 'single') return rule.hostId || rule.hostIds[0] || '单台主机'
  if (scope === 'multiple') return `多主机 ${rule.hostIds.length} 台`
  if (scope === 'group') return `主机组：${rule.hostGroup || '未指定'}`
  return '全部主机'
}

function matchConditionText(rule: LogMonitorRule, matchedKeywords: string[]) {
  if (matchedKeywords.length) return `日志关键字「${matchedKeywords.join('、')}」`
  if (rule.level) return `日志级别「${rule.level}」`
  if (rule.service) return `服务「${rule.service}」日志`
  if (rule.source) return `来源「${rule.source}」日志`
  return `${targetText(rule)}日志`
}

async function activeMaintenanceHostIds(hostIds: string[], date: Date) {
  const uniqueHostIds = Array.from(new Set(hostIds.filter(Boolean)))
  const entries = await Promise.all(uniqueHostIds.map(async (hostId) => [hostId, await isHostInMaintenance(hostId, date)] as const))
  return entries.filter(([, active]) => active).map(([hostId]) => hostId)
}

function hostIdWhere(hostIds: string[]): Prisma.AppLogWhereInput['hostId'] | undefined {
  const uniqueHostIds = Array.from(new Set(hostIds.filter(Boolean)))
  if (!uniqueHostIds.length) return undefined
  return uniqueHostIds.length === 1 ? uniqueHostIds[0] : { in: uniqueHostIds }
}

async function centralLogHostIds(hostIds: string[]) {
  const uniqueHostIds = Array.from(new Set(hostIds.filter(Boolean)))
  if (!uniqueHostIds.length) return []
  const hosts = await prisma.host.findMany({ where: { id: { in: uniqueHostIds }, os: { not: 'Windows' } }, select: { id: true } })
  return hosts.map((host) => host.id)
}

async function createNoDataAlertForRule(rule: LogMonitorRule, hostFilter: RuleHostFilter, windowStart: Date, windowEnd: Date) {
  const targetHostIds = hostFilter.targetHostIds ?? []
  if (!targetHostIds.length) return undefined
  const hosts = await prisma.host.findMany({ where: { id: { in: targetHostIds } }, select: { id: true, ip: true, hostname: true, lastHeartbeat: true } })
  const hostText = hosts.map((host) => `${host.ip}(${host.hostname})`).join('、') || targetText(rule)
  const source = rule.source || '未指定来源'
  const content = `日志监控「${rule.name}」在 ${rule.windowMinutes} 分钟评估窗口内没有从目标主机读取到任何日志数据。\n\n目标范围：${hostText}\n日志来源/路径：${source}\n窗口：${shanghaiTime(windowStart)} ~ ${shanghaiTime(windowEnd)}\n\n这通常表示 Agent 日志采集路径不存在、无新增日志、文件被占用无法读取、计划任务未执行，或日志上传接口异常。日志采集恢复前，关键字/ERROR 日志监控无法可靠触发。`
  const result = await ingestAlert({
    level: rule.alertLevel === '提示' ? '警告' : rule.alertLevel,
    time: nowText(windowEnd),
    service: targetText(rule),
    title: `日志采集无数据：${rule.name}`,
    content,
    owner: rule.notification.receivers || '日志监控',
    source: '日志监控',
    relatedType: 'log_monitor_rule',
    relatedId: rule.id,
    fingerprint: `log-monitor-no-data:${rule.id}:${targetHostIds.sort().join(',')}`,
    metadata: { ruleId: rule.id, ruleName: rule.name, hostScope: rule.hostScope, hostIds: targetHostIds, hostGroup: rule.hostGroup, source, windowStart: windowStart.toISOString(), windowEnd: windowEnd.toISOString() },
  })
  await prisma.logMonitorRule.update({ where: { id: rule.id }, data: { lastTriggeredAt: windowEnd, lastEvaluatedAt: windowEnd, triggerCount: result.alert ? { increment: 1 } : undefined } })
  return result.alert
}

async function createAlertForRule(rule: LogMonitorRule, matchedCount: number, matchedKeywords: string[], sampleLogIds: string[], windowStart: Date, windowEnd: Date, matchedHostIds: string[] = []) {
  const service = resolveLogMonitorAlertService(rule, targetText(rule) || rule.source || '日志监控') || '日志监控'
  const sourceHostId = matchedHostIds.length === 1 ? matchedHostIds[0] : undefined
  const samples = sampleLogIds.length ? await prisma.appLog.findMany({ where: { id: { in: sampleLogIds } }, orderBy: { timestamp: 'desc' } }) : []
  const sampleHostIds = Array.from(new Set(samples.map((log) => log.hostId).filter(Boolean) as string[]))
  const sampleHosts = sampleHostIds.length ? await prisma.host.findMany({ where: { id: { in: sampleHostIds } }, select: { id: true, ip: true, hostname: true } }) : []
  const hostById = new Map(sampleHosts.map((host) => [host.id, host]))
  const topServices = Array.from(new Set(samples.map((log) => log.service).filter(Boolean))).slice(0, 3)
  const topHosts = Array.from(new Set(samples.map((log) => {
    const host = log.hostId ? hostById.get(log.hostId) : undefined
    return host ? `${host.ip}(${host.hostname})` : log.hostId || '未知主机'
  }))).slice(0, 3)
  const topSources = Array.from(new Set(samples.map((log) => log.source || '未指定来源'))).slice(0, 3)
  const conditionText = matchConditionText(rule, matchedKeywords)
  const sampleText = samples.slice(0, 3).map((log, index) => {
    const host = log.hostId ? hostById.get(log.hostId) : undefined
    const hostText = host ? `${host.ip}(${host.hostname})` : log.hostId || '未知主机'
    const message = log.message.replace(/\s+/g, ' ').slice(0, 220)
    return `${index + 1}. 主机：${hostText}\n   服务/容器：${log.service}\n   来源：${log.source || '未指定'}\n   时间：${shanghaiTime(log.timestamp)}\n   内容：${message}`
  }).join('\n')
  const title = topServices.length === 1 ? `ERROR 日志：${topServices[0]}` : rule.name
  const content = `${conditionText}在 ${rule.windowMinutes} 分钟内出现 ${matchedCount} 次，达到阈值 ${rule.threshold} 次。\n\n定位信息：\n- 主机：${topHosts.join('、') || targetText(rule)}\n- 服务/容器：${topServices.join('、') || rule.service || '未识别'}\n- 日志来源：${topSources.join('、') || rule.source || '未识别'}\n\n样例日志：\n${sampleText || '暂无样例日志'}\n\n处理建议：请优先进入日志查询，按上述主机、服务/容器和日志来源筛选最近 ERROR 日志；若为重复问题，可为该服务配置专项日志监控或自愈规则。`
  const result = await ingestAlert({
    level: rule.alertLevel,
    time: nowText(),
    service,
    title,
    content,
    owner: rule.notification.receivers || '日志监控',
    source: '日志监控',
    relatedType: 'log_monitor_rule',
    relatedId: rule.id,
    metadata: {
      ruleId: rule.id,
      ruleName: rule.name,
      healthService: resolveLogMonitorAlertService(rule),
      hostId: sourceHostId ?? rule.hostId,
      sourceHostId,
      hostScope: rule.hostScope,
      hostIds: rule.hostIds,
      hostGroup: rule.hostGroup,
      selfHealingTargetHostId: rule.selfHealingBinding?.targetHostId,
      selfHealingTargetServiceId: rule.selfHealingBinding?.targetServiceId,
      selfHealingTargetServiceName: rule.selfHealingBinding?.targetServiceName || rule.selfHealingBinding?.serviceName,
      targetHostId: rule.selfHealingBinding?.targetHostId,
      targetServiceId: rule.selfHealingBinding?.targetServiceId,
      targetServiceName: rule.selfHealingBinding?.targetServiceName || rule.selfHealingBinding?.serviceName,
      matchedHostIds,
      matchedCount,
      matchedKeywords,
      sampleLogIds,
      sampleHosts: topHosts,
      sampleServices: topServices,
      sampleSources: topSources,
      sampleMessages: samples.slice(0, 3).map((log) => {
        const host = log.hostId ? hostById.get(log.hostId) : undefined
        return { id: log.id, hostId: log.hostId, hostIp: host?.ip, hostname: host?.hostname, service: log.service, source: log.source, timestamp: log.timestamp.toISOString(), message: log.message.slice(0, 500) }
      }),
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
    },
  })
  const notificationResults = result.notificationResults ?? []

  await prisma.$transaction([
    ...(result.alert ? [prisma.logMonitorAlert.create({ data: { ruleId: rule.id, alertId: result.alert.id, matchedCount, windowStart, windowEnd, matchedKeywords, sampleLogIds, notificationResults } })] : []),
    prisma.logMonitorRule.update({ where: { id: rule.id }, data: { lastTriggeredAt: windowEnd, lastEvaluatedAt: windowEnd, triggerCount: { increment: 1 } } }),
  ])
}

async function createLocalMonitorAlertForRule(rule: LogMonitorRule, host: { id: string; ip: string; hostname: string }, result: AgentLocalLogMonitorResult, windowStart: Date, windowEnd: Date) {
  const matchedKeywords = Array.from(new Set((result.matchedKeywords ?? []).filter(Boolean))).slice(0, 20)
  const matchedSources = Array.from(new Set([...(result.matchedSources ?? []), ...(result.matchedFiles ?? [])].filter(Boolean))).slice(0, 10)
  const matchEvidence = matchEvidenceValue((result.matches ?? []).map((match) => ({ ...match, hostId: host.id, sampledAt: windowEnd.toISOString() })))
  const service = resolveLogMonitorAlertService(rule, host.hostname || host.ip || targetText(rule)) || '日志监控'
  const sourceSummary = matchedSources.length ? matchedSources.join(', ') : rule.source || 'local files'
  const keywordSummary = matchedKeywords.length ? matchedKeywords.join(', ') : (rule.keywords.length ? rule.keywords.join(', ') : rule.level || 'matched condition')
  const content = [
    `Windows Agent local log monitor matched rule "${rule.name}".`,
    '',
    `Host: ${host.ip}(${host.hostname || host.id})`,
    `Condition: ${keywordSummary}`,
    `Matched count: ${result.matchedCount}`,
    `Threshold: ${rule.threshold}`,
    `Window: ${shanghaiTime(windowStart)} ~ ${shanghaiTime(windowEnd)}`,
    `Source: ${sourceSummary}`,
    '',
    matchEvidence.length
      ? `Saved ${matchEvidence.length} matched line sample(s). Open the log monitor archive to inspect file and line details.`
      : 'No matched line sample was reported. Please inspect the source file on the Windows host when details are needed.',
  ].join('\n')
  const alertResult = await ingestAlert({
    level: rule.alertLevel,
    time: shanghaiTime(windowEnd),
    service,
    title: rule.name,
    content,
    owner: rule.notification.receivers || 'Windows Agent',
    source: 'Windows Agent local log monitor',
    relatedType: 'log_monitor_rule',
    relatedId: rule.id,
    fingerprint: `windows-local-log-monitor:${rule.id}:${host.id}`,
    metadata: {
      ruleId: rule.id,
      ruleName: rule.name,
      healthService: resolveLogMonitorAlertService(rule),
      hostId: host.id,
      sourceHostId: host.id,
      hostIp: host.ip,
      hostname: host.hostname,
      matchedCount: result.matchedCount,
      matchedKeywords,
      matchedSources,
      matchEvidence: matchEvidence.slice(0, 3),
      readLines: result.readLines ?? 0,
      localOnly: true,
      rawLogUploaded: false,
      matchedEvidenceOnly: matchEvidence.length > 0,
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
    },
  })
  const notificationResults = alertResult.notificationResults ?? []

  await prisma.$transaction([
    prisma.logMonitorRule.update({ where: { id: rule.id }, data: { lastTriggeredAt: windowEnd, lastEvaluatedAt: windowEnd, triggerCount: { increment: 1 } } }),
    ...(alertResult.alert ? [prisma.logMonitorAlert.create({ data: { ruleId: rule.id, alertId: alertResult.alert.id, matchedCount: result.matchedCount, windowStart, windowEnd, matchedKeywords, sampleLogIds: [], matchEvidence: matchEvidence as unknown as Prisma.InputJsonValue, notificationResults } })] : []),
  ])
  return alertResult.alert
}

export async function listLogMonitorRules() {
  const rules = await prisma.logMonitorRule.findMany({ orderBy: { createdAt: 'desc' } })
  return rules.map(toRule)
}

export async function getAgentLocalLogMonitorConfig(hostId: string) {
  const host = await prisma.host.findUnique({ where: { id: hostId }, select: { id: true, group: true } })
  if (!host) return { mode: 'local_monitor', paths: [], rulesText: '' }
  const [paths, rows] = await Promise.all([
    getHostLogCollectionPaths(hostId),
    prisma.logMonitorRule.findMany({ where: { enabled: true }, orderBy: { createdAt: 'asc' } }),
  ])
  const rules = rows.map(toRule).filter((rule) => ruleAppliesToHost(rule, host))
  const sourcePaths = rules.map((rule) => rule.source).filter(looksLikeFileSource) as string[]
  const localPaths = Array.from(new Set([...paths, ...sourcePaths].map((path) => path.trim()).filter(Boolean))).slice(0, 50)
  const rulesText = rules.map((rule) => [
    rule.id,
    String(rule.threshold),
    rule.level ?? '',
    base64Text(rule.source),
    base64Text(rule.service),
    rule.keywords.map(base64Text).join(','),
  ].join('\t')).join('\n')
  return { mode: 'local_monitor', rawLogUpload: false, paths: localPaths, rulesText }
}

export async function ingestAgentLocalLogMonitorResults(hostId: string, results: AgentLocalLogMonitorResult[], sampledAt = new Date()) {
  const host = await prisma.host.findUnique({ where: { id: hostId }, select: { id: true, ip: true, hostname: true, group: true } })
  if (!host) return { processed: 0, triggered: 0 }
  const ruleIds = Array.from(new Set(results.map((result) => result.ruleId).filter(Boolean)))
  if (!ruleIds.length) return { processed: 0, triggered: 0 }
  const rows = await prisma.logMonitorRule.findMany({ where: { id: { in: ruleIds } } })
  const rulesById = new Map(rows.map((row) => [row.id, toRule(row)]))
  let processed = 0
  let triggered = 0

  for (const result of results) {
    const rule = rulesById.get(result.ruleId)
    if (!rule || !rule.enabled || !ruleAppliesToHost(rule, host)) continue
    processed += 1
    const windowEnd = result.windowEnd ?? sampledAt
    const windowStart = result.windowStart ?? new Date(windowEnd.getTime() - rule.windowMinutes * 60_000)
    if (!isRuleActive(rule, windowEnd) || inCooldown(rule, windowEnd)) {
      await prisma.logMonitorRule.update({ where: { id: rule.id }, data: { lastEvaluatedAt: windowEnd } })
      continue
    }
    const matchedCount = Math.max(0, Math.floor(Number(result.matchedCount || 0)))
    if (matchedCount < rule.threshold) {
      await prisma.logMonitorRule.update({ where: { id: rule.id }, data: { lastEvaluatedAt: windowEnd } })
      continue
    }
    if (await isHostInMaintenance(host.id, windowEnd)) {
      await prisma.logMonitorRule.update({ where: { id: rule.id }, data: { lastEvaluatedAt: windowEnd } })
      continue
    }
    const alert = await createLocalMonitorAlertForRule(rule, host, { ...result, matchedCount }, windowStart, windowEnd)
    if (alert) triggered += 1
  }
  return { processed, triggered }
}

export async function getLogMonitorRule(id: string) {
  const rule = await prisma.logMonitorRule.findUnique({ where: { id } })
  return rule ? toRule(rule) : undefined
}

function logConditionService(rule: LogMonitorRuleRow) {
  return rule.service || rule.level || rule.source || rule.name
}

async function disableGeneratedLogMonitorBinding(rule: Pick<LogMonitorRuleRow, 'generatedSelfHealingRuleId' | 'generatedAlertHandlingRuleId'>) {
  await disableGeneratedMonitorSelfHealingBinding(rule)
}

async function syncLogMonitorSelfHealingBinding(rule: LogMonitorRuleRow) {
  const ids = await syncMonitorSelfHealingBinding({
    monitorType: 'log',
    alertSource: '日志监控',
    relatedType: 'log_monitor_rule',
    ruleId: rule.id,
    ruleName: rule.name,
    enabled: rule.enabled,
    alertLevel: rule.alertLevel,
    cooldownMinutes: rule.cooldownMinutes,
    binding: rule.selfHealingBinding,
    conditionMetric: rule.level || (rule.keywords.length ? 'log_keyword' : 'log_count'),
    conditionService: logConditionService(rule),
    conditionIntervalSeconds: Math.max(10, rule.windowMinutes * 60),
    description: `由日志监控「${rule.name}」自动生成，请优先从日志监控规则维护。`,
    notificationReceivers: notificationValue(rule.notification).receivers,
    generatedSelfHealingRuleId: rule.generatedSelfHealingRuleId,
    generatedAlertHandlingRuleId: rule.generatedAlertHandlingRuleId,
  })
  if (!ids.generatedSelfHealingRuleId && !ids.generatedAlertHandlingRuleId) return rule
  return prisma.logMonitorRule.update({ where: { id: rule.id }, data: ids })
}

export async function createLogMonitorRule(input: LogMonitorRuleInput) {
  const rule = await prisma.logMonitorRule.create({ data: await ruleData(input) })
  const synced = await syncLogMonitorSelfHealingBinding(rule)
  return toRule(synced)
}

export async function updateLogMonitorRule(id: string, input: LogMonitorRuleInput) {
  const rule = await prisma.logMonitorRule.update({ where: { id }, data: await ruleData(input) })
  const synced = await syncLogMonitorSelfHealingBinding(rule)
  return toRule(synced)
}

export async function deleteLogMonitorRule(id: string) {
  const rule = await prisma.logMonitorRule.findUnique({ where: { id } })
  if (rule) await disableGeneratedLogMonitorBinding(rule)
  await prisma.logMonitorRule.delete({ where: { id } })
}

export async function ensureDefaultErrorLogMonitorRule() {
  const existing = await prisma.logMonitorRule.findUnique({ where: { id: 'builtin-error-log-alerts' } })
  if (existing) return toRule(existing)
  const rule = await prisma.logMonitorRule.create({
    data: {
      id: 'builtin-error-log-alerts',
      name: '所有 ERROR 日志告警',
      description: '平台内置规则：所有 ERROR 级别日志进入报警中心。',
      enabled: true,
      service: null,
      level: 'ERROR',
      hostId: null,
      hostScope: 'all',
      hostIds: [],
      hostGroup: null,
      source: null,
      keywords: [],
      threshold: 1,
      windowMinutes: 5,
      cooldownMinutes: 1,
      alertLevel: '严重',
      daysOfWeek: [],
      timeRanges: [],
      holidayMode: 'ignore',
      holidays: [],
      notification: notificationValue({ receivers: '日志监控' }) as unknown as Prisma.InputJsonValue,
    },
  })
  return toRule(rule)
}

export async function listLogMonitorAlerts(ruleId?: string) {
  const records = await prisma.logMonitorAlert.findMany({ where: { ruleId }, orderBy: { createdAt: 'desc' }, take: 100 })
  return records.map(toAlertRecord)
}

export async function evaluateLogMonitorRule(rule: LogMonitorRule, date = new Date()): Promise<EvaluateResult> {
  if (!rule.enabled) return { rule, matchedCount: 0, matchedKeywords: [], sampleLogIds: [], triggered: false, skippedReason: '规则已停用' }
  if (!isRuleActive(rule, date)) return { rule, matchedCount: 0, matchedKeywords: [], sampleLogIds: [], triggered: false, skippedReason: '不在生效周期内' }
  if (inCooldown(rule, date)) return { rule, matchedCount: 0, matchedKeywords: [], sampleLogIds: [], triggered: false, skippedReason: '处于冷却期' }

  const lastTriggeredCursor = rule.lastTriggeredAt ? new Date(rule.lastTriggeredAt).getTime() + 1 : 0
  const windowStart = new Date(Math.max(startOfShanghaiTodayUtc(date).getTime(), date.getTime() - rule.windowMinutes * 60_000, lastTriggeredCursor))
  const where: Prisma.AppLogWhereInput = {
    timestamp: { gte: windowStart, lte: date },
  }
  if (rule.keywords.length) where.OR = keywordWhere(rule.keywords)
  const hostFilter = await resolveRuleHostFilter(rule)
  if (hostFilter.skippedReason) {
    await prisma.logMonitorRule.update({ where: { id: rule.id }, data: { lastEvaluatedAt: date } })
    return { rule, matchedCount: 0, matchedKeywords: [], sampleLogIds: [], triggered: false, skippedReason: hostFilter.skippedReason }
  }
  if (hostFilter.hostId) where.hostId = hostFilter.hostId
  if (rule.service) where.service = { equals: rule.service, mode: 'insensitive' }
  if (rule.level) where.level = rule.level
  if (rule.source) where.source = sourceWhere(rule.source, date)
  // This is a read-only pair of queries. Keeping it in a Prisma transaction
  // gives it the default 5s interactive timeout while large log windows are
  // being scanned. Fetch enough rows to decide the threshold and cap the
  // reported count at that sample limit; exact counts are not needed to
  // trigger an alert and would force a full-table count on every rule.
  const matchLimit = Math.max(5, Math.min(100_000, rule.threshold))
  const matchedRows = await prisma.appLog.findMany({
    where,
    orderBy: { timestamp: 'desc' },
    take: matchLimit,
    select: { id: true, message: true, timestamp: true, hostId: true },
  })
  const matchedCount = matchedRows.length
  const sampleLogs = matchedRows.slice(0, 5)
  const matchedKeywords = rule.keywords.filter((keyword) => sampleLogs.some((log) => log.message.toLowerCase().includes(keyword.toLowerCase())))
  await prisma.logMonitorRule.update({ where: { id: rule.id }, data: { lastEvaluatedAt: date } })

  if (matchedCount < rule.threshold) {
    if (hostFilter.targetHostIds?.length) {
      const centralHostIds = await centralLogHostIds(hostFilter.targetHostIds)
      if (!centralHostIds.length) return { rule, matchedCount, matchedKeywords, sampleLogIds: sampleLogs.map((log) => log.id), triggered: false, skippedReason: 'Windows 本地日志监控不再检查原始日志入库' }
      const dataWhere: Prisma.AppLogWhereInput = { timestamp: { gte: windowStart, lte: date }, hostId: hostIdWhere(centralHostIds) }
      if (rule.source) dataWhere.source = sourceWhere(rule.source, date)
      if (rule.service) dataWhere.service = { equals: rule.service, mode: 'insensitive' }
      const dataCount = await prisma.appLog.count({ where: dataWhere })
      if (dataCount === 0) {
        const alert = await createNoDataAlertForRule(rule, { ...hostFilter, hostId: dataWhere.hostId, targetHostIds: centralHostIds }, windowStart, date)
        return { rule, matchedCount, matchedKeywords, sampleLogIds: sampleLogs.map((log) => log.id), triggered: Boolean(alert), skippedReason: alert ? '日志采集无数据' : undefined }
      }
    }
    return { rule, matchedCount, matchedKeywords, sampleLogIds: sampleLogs.map((log) => log.id), triggered: false }
  }
  const matchedHostIds = Array.from(new Set(sampleLogs.map((log) => log.hostId).filter(Boolean) as string[]))
  const maintenanceHostIds = await activeMaintenanceHostIds(matchedHostIds.length ? matchedHostIds : rule.hostId ? [rule.hostId] : [], date)
  if (maintenanceHostIds.length && maintenanceHostIds.length === (matchedHostIds.length || (rule.hostId ? 1 : 0))) {
    return { rule, matchedCount, matchedKeywords: matchedKeywords.length ? matchedKeywords : rule.keywords, sampleLogIds: sampleLogs.map((log) => log.id), triggered: false, skippedReason: '主机维护中，已跳过告警' }
  }

  const latestMatchedAt = sampleLogs.reduce((latest, log) => log.timestamp > latest ? log.timestamp : latest, windowStart)
  await createAlertForRule(rule, matchedCount, matchedKeywords.length ? matchedKeywords : rule.keywords, sampleLogs.map((log) => log.id), windowStart, latestMatchedAt, matchedHostIds.filter((hostId) => !maintenanceHostIds.includes(hostId)))
  return { rule, matchedCount, matchedKeywords: matchedKeywords.length ? matchedKeywords : rule.keywords, sampleLogIds: sampleLogs.map((log) => log.id), triggered: true }
}

export async function evaluateLogMonitorRulesOnce() {
  const rules = await listLogMonitorRules()
  const results: EvaluateResult[] = []
  for (const rule of rules) {
    results.push(await evaluateLogMonitorRule(rule))
  }
  return results
}
