import { createHash } from 'node:crypto'
import { prisma } from '../db/prisma'
import { createBatchJob, recoverStaleWindowsBatchJobs } from './batchJobs'
import { resolveAlert } from './alerts'
import { ingestAlert } from '../services/alertIngestionService'
import { shanghaiTime } from '../utils/time'

export interface ConfigBaselineInput {
  name: string
  description?: string
  enabled?: boolean
  hostId?: string
  hostIds?: string[]
  hostGroup?: string
  targetDirectory: string
  fileName: string
  expectedMd5?: string
  expectedContentBase64?: string
  maxFileSize?: number
  intervalMinutes?: number
  cooldownMinutes?: number
  alertLevel?: string
}

const hostSelect = { id: true, ip: true, hostname: true, os: true, status: true, agentStatus: true, agentVersion: true, group: true }
const baselineInclude = { host: { select: hostSelect } }

function normalizeMd5(value?: string) {
  const normalized = value?.trim().toLowerCase()
  return normalized && /^[a-f0-9]{32}$/.test(normalized) ? normalized : undefined
}

function expectedMd5(input: ConfigBaselineInput) {
  if (input.expectedContentBase64 !== undefined) return createHash('md5').update(Buffer.from(input.expectedContentBase64, 'base64')).digest('hex')
  const value = normalizeMd5(input.expectedMd5)
  if (!value) throw new Error('请填写 32 位 MD5，或上传基线文件')
  return value
}

function inputData(input: ConfigBaselineInput, hostId: string, createdBy?: string) {
  const content = input.expectedContentBase64
  if (content !== undefined && Buffer.byteLength(content, 'base64') > 1024 * 1024) throw new Error('基线文件不能超过 1MB')
  return {
    name: input.name.trim(),
    description: input.description?.trim() || '',
    enabled: input.enabled !== false,
    hostId,
    targetDirectory: input.targetDirectory.trim(),
    fileName: input.fileName.trim(),
    expectedMd5: expectedMd5(input),
    expectedContentBase64: content || null,
    maxFileSize: Math.min(5 * 1024 * 1024, Math.max(1, input.maxFileSize || 1024 * 1024)),
    intervalMinutes: Math.min(10080, Math.max(1, input.intervalMinutes || 60)),
    cooldownMinutes: Math.min(10080, Math.max(1, input.cooldownMinutes || 30)),
    alertLevel: input.alertLevel || '警告',
    ...(createdBy ? { createdBy } : {}),
  }
}

function toBaseline<T extends { createdAt: Date; updatedAt: Date; lastCheckedAt: Date | null; lastTriggeredAt: Date | null }>(item: T) {
  return { ...item, expectedContentBase64: undefined, lastCheckedAt: item.lastCheckedAt ? shanghaiTime(item.lastCheckedAt) : undefined, lastTriggeredAt: item.lastTriggeredAt ? shanghaiTime(item.lastTriggeredAt) : undefined, createdAt: shanghaiTime(item.createdAt), updatedAt: shanghaiTime(item.updatedAt) }
}

export async function listConfigBaselines() {
  await reconcileConfigBaselineChecks()
  const items = await prisma.configBaseline.findMany({ include: baselineInclude, orderBy: { createdAt: 'desc' } })
  return items.map(toBaseline)
}

export async function listConfigBaselineChecks(baselineId?: string) {
  await reconcileConfigBaselineChecks()
  const checks = await prisma.configBaselineCheck.findMany({ where: { baselineId }, include: { baseline: { include: baselineInclude } }, orderBy: { startedAt: 'desc' }, take: 100 })
  return checks.map((item) => ({ ...item, baseline: toBaseline(item.baseline), startedAt: shanghaiTime(item.startedAt), completedAt: item.completedAt ? shanghaiTime(item.completedAt) : undefined, createdAt: shanghaiTime(item.createdAt) }))
}

export async function createConfigBaseline(input: ConfigBaselineInput, operator: string) {
  const requestedHostIds = input.hostIds ?? (input.hostId ? [input.hostId] : [])
  const explicitHostIds = Array.from(new Set(requestedHostIds.filter(Boolean)))
  const group = input.hostGroup?.trim()
  const groupHosts = group
    ? await prisma.host.findMany({ where: { group }, select: { id: true }, orderBy: { ip: 'asc' } })
    : []
  const hostIds = Array.from(new Set([...explicitHostIds, ...groupHosts.map((host) => host.id)]))
  if (!hostIds.length) throw new Error(group ? `主机组“${group}”暂无纳管主机` : '请选择至少一台主机或主机组')
  const items = await prisma.$transaction(hostIds.map((hostId) => prisma.configBaseline.create({ data: inputData(input, hostId, operator), include: baselineInclude })))
  return items.map(toBaseline)
}

export async function updateConfigBaseline(id: string, input: ConfigBaselineInput) {
  if (!input.hostId) throw new Error('编辑配置基线时必须指定主机')
  const item = await prisma.configBaseline.update({ where: { id }, data: inputData(input, input.hostId), include: baselineInclude })
  return toBaseline(item)
}

export async function deleteConfigBaseline(id: string) {
  await prisma.configBaseline.delete({ where: { id } })
}

export async function startConfigBaselineCheck(id: string, operator = '配置基线调度') {
  const baseline = await prisma.configBaseline.findUnique({ where: { id }, include: baselineInclude })
  if (!baseline) throw new Error('配置基线不存在')
  const running = await prisma.configBaselineCheck.findFirst({ where: { baselineId: id, status: 'running' } })
  if (running) return running
  const check = await prisma.configBaselineCheck.create({ data: { baselineId: id, status: 'running', expectedMd5: baseline.expectedMd5, detail: '等待目标主机读取文件' } })
  try {
    const job = await createBatchJob({ name: `配置基线检查：${baseline.name}`, type: 'compare_file', targetMode: 'hosts', hostIds: [baseline.hostId], targetDirectory: baseline.targetDirectory, fileName: baseline.fileName, maxFileSize: baseline.maxFileSize }, operator)
    return prisma.configBaselineCheck.update({ where: { id: check.id }, data: { batchJobId: job.id, detail: baseline.host.os === 'Windows' ? '已下发 Windows Agent，等待回传' : '正在读取 Linux 配置文件' } })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await finalizeCheck(check.id, 'error', undefined, message)
    return prisma.configBaselineCheck.findUnique({ where: { id: check.id } })
  }
}

function md5FromStdout(stdout: string) {
  return stdout.match(/(?:^|\n)MD5=([a-f0-9]{32})(?:\n|$)/i)?.[1]?.toLowerCase()
}

async function resolveActiveAlerts(baselineId: string) {
  const alerts = await prisma.alert.findMany({ where: { relatedType: 'config_baseline', relatedId: baselineId, status: { not: '已解决' } }, select: { id: true } })
  for (const alert of alerts) await resolveAlert(alert.id, '配置基线')
}

async function finalizeCheck(checkId: string, status: 'compliant' | 'drift' | 'error', actualMd5?: string, errorMessage?: string) {
  const check = await prisma.configBaselineCheck.findUnique({ where: { id: checkId }, include: { baseline: { include: baselineInclude } } })
  if (!check || check.status !== 'running') return
  const now = new Date()
  const detail = status === 'compliant' ? `配置与基线一致：MD5 ${actualMd5}` : status === 'drift' ? `检测到配置漂移：期望 ${check.expectedMd5}，实际 ${actualMd5}` : `配置读取失败：${errorMessage || '未知错误'}`
  let alertId: string | undefined
  let notificationResults: string[] = []
  const dueForAlert = !check.baseline.lastTriggeredAt || now.getTime() - check.baseline.lastTriggeredAt.getTime() >= check.baseline.cooldownMinutes * 60_000
  if (status === 'compliant') {
    await resolveActiveAlerts(check.baselineId)
  } else if (dueForAlert) {
    const result = await ingestAlert({
      level: check.baseline.alertLevel as '紧急' | '严重' | '警告' | '提示',
      time: shanghaiTime(now),
      service: `${check.baseline.host.ip}:${check.baseline.targetDirectory}/${check.baseline.fileName}`,
      title: status === 'drift' ? `配置基线漂移：${check.baseline.name}` : `配置基线检查失败：${check.baseline.name}`,
      content: `${detail}\n目标文件：${check.baseline.targetDirectory}/${check.baseline.fileName}`,
      owner: '配置基线', source: '配置基线', relatedType: 'config_baseline', relatedId: check.baselineId,
      fingerprint: `config-baseline:${check.baselineId}:${status}`,
      metadata: { hostId: check.baseline.hostId, sourceHostId: check.baseline.hostId, baselineId: check.baselineId, expectedMd5: check.expectedMd5, actualMd5, path: `${check.baseline.targetDirectory}/${check.baseline.fileName}` },
    })
    alertId = result.alert?.id
    notificationResults = result.notificationResults || []
  }
  await prisma.$transaction([
    prisma.configBaselineCheck.update({ where: { id: checkId }, data: { status, actualMd5, detail, errorMessage: errorMessage || null, alertId, notificationResults, completedAt: now } }),
    prisma.configBaseline.update({ where: { id: check.baselineId }, data: { lastCheckedAt: now, lastStatus: status, lastActualMd5: actualMd5 || null, lastError: errorMessage || null, ...(alertId ? { lastTriggeredAt: now } : {}) } }),
  ])
}

export async function reconcileConfigBaselineChecks() {
  await recoverStaleWindowsBatchJobs()
  const checks = await prisma.configBaselineCheck.findMany({ where: { status: 'running', batchJobId: { not: null } }, select: { id: true, batchJobId: true, expectedMd5: true } })
  for (const check of checks) {
    const job = await prisma.batchJob.findUnique({ where: { id: check.batchJobId! }, include: { targets: true } })
    if (!job || job.status === 'running') continue
    const target = job.targets[0]
    const actualMd5 = target ? md5FromStdout(target.stdout) : undefined
    if (target?.status === 'success' && actualMd5) await finalizeCheck(check.id, actualMd5 === check.expectedMd5 ? 'compliant' : 'drift', actualMd5)
    else await finalizeCheck(check.id, 'error', actualMd5, target?.stderr || target?.summary || job.summary)
  }
  return checks.length
}

export async function evaluateDueConfigBaselinesOnce(now = new Date()) {
  await reconcileConfigBaselineChecks()
  const baselines = await prisma.configBaseline.findMany({ where: { enabled: true }, select: { id: true, intervalMinutes: true, lastCheckedAt: true } })
  for (const baseline of baselines) {
    if (!baseline.lastCheckedAt || now.getTime() - baseline.lastCheckedAt.getTime() >= baseline.intervalMinutes * 60_000) await startConfigBaselineCheck(baseline.id)
  }
  return baselines.length
}
