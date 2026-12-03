import type { Prisma } from '../../src/generated/prisma/client'
import { prisma } from '../db/prisma'

export interface RetentionSettings {
  logsDays: number
  metricsDays: number
  resolvedAlertsDays: number
}

const key = 'dataRetention'
const defaults: RetentionSettings = {
  logsDays: days(process.env.LOG_RETENTION_DAYS, 7),
  metricsDays: days(process.env.OPS_AGENT_METRICS_RETENTION_DAYS, 30),
  resolvedAlertsDays: 90,
}

function days(value: unknown, fallback: number) {
  const number = Number(value)
  return Number.isInteger(number) && number >= 1 && number <= 3650 ? number : fallback
}

export function normalizeRetentionSettings(value: unknown): RetentionSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  return {
    logsDays: days(raw.logsDays, defaults.logsDays),
    metricsDays: days(raw.metricsDays, defaults.metricsDays),
    resolvedAlertsDays: days(raw.resolvedAlertsDays, defaults.resolvedAlertsDays),
  }
}

export async function getRetentionSettings() {
  const row = await prisma.appSetting.findUnique({ where: { key } })
  return normalizeRetentionSettings(row?.value)
}

export async function saveRetentionSettings(input: RetentionSettings) {
  const value = normalizeRetentionSettings(input)
  await prisma.appSetting.upsert({ where: { key }, create: { key, value: value as unknown as Prisma.InputJsonValue }, update: { value: value as unknown as Prisma.InputJsonValue } })
  return value
}

function cutoff(now: Date, days: number) {
  return new Date(now.getTime() - days * 86_400_000)
}

export async function cleanupRetainedData(now = new Date()) {
  const settings = await getRetentionSettings()
  const batchSize = 1000
  const maxBatches = 50
  async function purge(findIds: () => Promise<Array<{ id: string }>>, removeIds: (ids: string[]) => Promise<{ count: number }>) {
    let removed = 0
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const ids = (await findIds()).map((item) => item.id)
      if (!ids.length) break
      removed += (await removeIds(ids)).count
      if (ids.length < batchSize) break
    }
    return removed
  }
  const logsCutoff = cutoff(now, settings.logsDays)
  const metricsCutoff = cutoff(now, settings.metricsDays)
  const alertsCutoff = cutoff(now, settings.resolvedAlertsDays)
  // Expire the oldest logs using the timestamp index without returning large ID arrays to Node.
  const logBatchSize = 20_000
  const deadline = Date.now() + 60_000
  let logs = 0
  for (let batch = 0; batch < 20 && Date.now() < deadline; batch += 1) {
    const count = await prisma.$executeRaw`
      DELETE FROM app_logs AS logs
      USING (
        SELECT id FROM app_logs
        WHERE timestamp < ${logsCutoff}
        ORDER BY timestamp
        LIMIT ${logBatchSize}
        FOR UPDATE SKIP LOCKED
      ) AS expired
      WHERE logs.id = expired.id
    `
    logs += count
    if (count < logBatchSize) break
  }
  const webhookLogs = await purge(
    () => prisma.alertWebhookLog.findMany({ where: { createdAt: { lt: logsCutoff } }, select: { id: true }, take: batchSize }),
    (ids) => prisma.alertWebhookLog.deleteMany({ where: { id: { in: ids } } }),
  )
  const metrics = await purge(
    () => prisma.hostResourcePoint.findMany({ where: { sampledAt: { lt: metricsCutoff } }, select: { id: true }, take: batchSize }),
    (ids) => prisma.hostResourcePoint.deleteMany({ where: { id: { in: ids } } }),
  )
  const alerts = await purge(
    () => prisma.alert.findMany({ where: { status: '已解决', updatedAt: { lt: alertsCutoff } }, select: { id: true }, take: batchSize }),
    (ids) => prisma.alert.deleteMany({ where: { id: { in: ids } } }),
  )
  return { logs, webhookLogs, metrics, alerts, settings }
}
