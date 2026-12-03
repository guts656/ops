import { Router } from 'express'
import { z } from 'zod'
import { PERMISSIONS } from '../config/permissions.ts'
import { getDashboardTradingSessionSettings, getOutboundNotificationSettings, getServiceHealthSettings, saveDashboardTradingSessionSettings, saveOutboundNotificationSettings, saveServiceHealthSettings } from '../data/settings.ts'
import { invalidateDashboardCache } from '../data/dashboard.ts'
import { authenticate } from '../middleware/authenticate.ts'
import { requirePermission } from '../middleware/requirePermission.ts'
import { sendNotificationTest } from '../services/outboundNotificationService.ts'
import { getRetentionSettings, saveRetentionSettings } from '../data/retention.ts'
import { createWebhookCredential, listWebhookCredentials, revokeWebhookCredential, webhookSources } from '../data/webhookCredentials.ts'
import { schedulerStates } from '../services/schedulerRuntime.ts'
import { prisma } from '../db/prisma.ts'
import { getPlatformTaskSnapshots } from '../services/platformRuntime.ts'
import { getPlaneIntegrationStatus } from '../services/planeClient.ts'

const outboundChannelSchema = z.enum(['企业微信', '钉钉'])

const channelSettingSchema = z.object({
  enabled: z.boolean().optional().default(false),
  webhookUrl: z.string().trim().url().optional().or(z.literal('')),
  receivers: z.string().trim().max(200).optional().or(z.literal('')),
  keyword: z.string().trim().max(100).optional().or(z.literal('')),
})

const outboundNotificationSettingsSchema = z.object({
  inApp: z.object({ enabled: z.boolean() }),
  dingTalk: channelSettingSchema,
  weCom: channelSettingSchema,
}).superRefine((value, context) => {
  for (const [key, label] of [['dingTalk', '钉钉'], ['weCom', '企业微信']] as const) {
    if (value[key].enabled && !value[key].webhookUrl?.trim()) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [key, 'webhookUrl'], message: `启用${label}时必须填写 Webhook URL` })
    }
  }
})

const tradingTimeRangeSchema = z.object({
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
})
const tradingMarketSchema = z.object({
  key: z.enum(['CN_INTERNAL', 'GLOBAL_EXTERNAL', 'ALWAYS_ON']),
  label: z.string().trim().min(1).max(40),
  weekdays: z.array(z.coerce.number().int().min(1).max(7)).min(1).max(7),
  sessions: z.array(tradingTimeRangeSchema).min(1).max(8),
})
const dashboardTradingSessionSettingsSchema = z.object({
  timezone: z.string().trim().min(1).max(80),
  windowDays: z.coerce.number().int().min(1).max(30),
  markets: z.array(tradingMarketSchema).min(1).max(3),
})

const serviceHealthPolicySchema = z.object({
  service: z.string().trim().min(1).max(200),
  enabled: z.boolean(),
  importance: z.enum(['核心', '重要', '普通']),
  expectedInstances: z.coerce.number().int().min(1).max(1000),
  minHealthyInstances: z.coerce.number().int().min(1).max(1000),
  staleAfterMinutes: z.coerce.number().int().min(1).max(120),
}).superRefine((value, context) => {
  if (value.minHealthyInstances > value.expectedInstances) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['minHealthyInstances'], message: '最小健康实例不能大于期望实例' })
  }
})

const serviceHealthSettingsSchema = z.object({
  scope: z.enum(['auto', 'configured']),
  defaultStaleAfterMinutes: z.coerce.number().int().min(1).max(120),
  policies: z.array(serviceHealthPolicySchema).max(500),
})

const testSchema = z.object({
  channel: outboundChannelSchema,
  webhookUrl: z.string().trim().url().optional().or(z.literal('')),
  keyword: z.string().trim().max(100).optional().or(z.literal('')),
  content: z.string().trim().max(1000).optional(),
})

const router = Router()
router.use(authenticate)

const retentionSchema = z.object({
  logsDays: z.coerce.number().int().min(1).max(3650),
  metricsDays: z.coerce.number().int().min(1).max(3650),
  resolvedAlertsDays: z.coerce.number().int().min(1).max(3650),
})
const webhookCredentialSchema = z.object({
  source: z.enum(webhookSources),
  label: z.string().trim().min(1).max(80),
  expiresAt: z.string().datetime().optional(),
})

router.get('/data-retention', requirePermission(PERMISSIONS.SETTINGS_VIEW), async (_req, res, next) => {
  try { res.json({ data: await getRetentionSettings() }) } catch (error) { next(error) }
})

router.put('/data-retention', requirePermission(PERMISSIONS.SETTINGS_MANAGE), async (req, res, next) => {
  try { res.json({ data: await saveRetentionSettings(retentionSchema.parse(req.body)) }) } catch (error) { next(error) }
})

type PlatformStatusPayload = {
  status: 'healthy' | 'degraded'
  uptimeSeconds: number
  memoryRssMb: number
  databaseSizeMb: number
  counts: { logs: number; metrics: number; alerts: number; pendingJobs: number }
  schedulers: ReturnType<typeof schedulerStates>
  tasks: ReturnType<typeof getPlatformTaskSnapshots>
  checkedAt: string
}

let platformStatusCache: { expiresAt: number; value: PlatformStatusPayload } | undefined

router.get('/platform-status', requirePermission(PERMISSIONS.SETTINGS_VIEW), async (_req, res, next) => {
  try {
    const cached = platformStatusCache
    if (cached && cached.expiresAt > Date.now()) return res.json({ data: cached.value })

    // Exact counts on high volume tables scan millions of rows and can starve
    // agent ingestion. PostgreSQL's live row statistics are sufficient for
    // this informational page and are available without touching the tables.
    const [databaseSize, tableStats, alerts, pendingJobs] = await Promise.all([
      prisma.$queryRaw<Array<{ bytes: bigint }>>`SELECT pg_database_size(current_database()) AS bytes`,
      prisma.$queryRaw<Array<{ tableName: string; rows: bigint }>>`
        SELECT relname AS "tableName", n_live_tup::bigint AS rows
        FROM pg_stat_user_tables
        WHERE relname IN ('app_logs', 'host_resource_points')
      `,
      prisma.alert.count(),
      prisma.batchJob.count({ where: { status: 'running' } }),
    ])
    const tasks = getPlatformTaskSnapshots()
    const counts = {
      logs: Number(tableStats.find((table) => table.tableName === 'app_logs')?.rows ?? 0),
      metrics: Number(tableStats.find((table) => table.tableName === 'host_resource_points')?.rows ?? 0),
      alerts,
      pendingJobs,
    }
    const value: PlatformStatusPayload = {
      status: tasks.some((task) => task.health === 'failed' || task.health === 'stale') ? 'degraded' : 'healthy', uptimeSeconds: Math.round(process.uptime()),
      memoryRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      databaseSizeMb: Math.round(Number(databaseSize[0]?.bytes ?? 0) / 1024 / 1024),
      counts, schedulers: schedulerStates(), tasks, checkedAt: new Date().toISOString(),
    }
    platformStatusCache = { value, expiresAt: Date.now() + 15_000 }
    res.json({ data: value })
  } catch (error) { next(error) }
})

router.get('/webhook-tokens', requirePermission(PERMISSIONS.SETTINGS_VIEW), async (_req, res, next) => {
  try { res.json({ data: await listWebhookCredentials() }) } catch (error) { next(error) }
})

router.post('/webhook-tokens', requirePermission(PERMISSIONS.SETTINGS_MANAGE), async (req, res, next) => {
  try {
    const input = webhookCredentialSchema.parse(req.body)
    res.status(201).json({ data: await createWebhookCredential(input.source, input.label, input.expiresAt ? new Date(input.expiresAt) : undefined) })
  } catch (error) { next(error) }
})

router.delete('/webhook-tokens/:id', requirePermission(PERMISSIONS.SETTINGS_MANAGE), async (req, res, next) => {
  try {
    const revoked = await revokeWebhookCredential(String(req.params.id))
    if (!revoked) return res.status(404).json({ message: '凭据不存在或已撤销' })
    res.json({ success: true })
  } catch (error) { next(error) }
})

router.get('/outbound-notifications', requirePermission(PERMISSIONS.SETTINGS_VIEW), async (_req, res, next) => {
  try {
    res.json({ data: await getOutboundNotificationSettings() })
  } catch (error) {
    next(error)
  }
})

router.get('/plane', requirePermission(PERMISSIONS.SETTINGS_VIEW), (_req, res) => {
  res.json({ data: getPlaneIntegrationStatus() })
})

router.put('/outbound-notifications', requirePermission(PERMISSIONS.SETTINGS_MANAGE), async (req, res, next) => {
  try {
    const values = outboundNotificationSettingsSchema.parse(req.body)
    res.json({ data: await saveOutboundNotificationSettings(values) })
  } catch (error) {
    next(error)
  }
})

router.get('/dashboard-trading-sessions', requirePermission(PERMISSIONS.SETTINGS_VIEW), async (_req, res, next) => {
  try {
    res.json({ data: await getDashboardTradingSessionSettings() })
  } catch (error) {
    next(error)
  }
})

router.put('/dashboard-trading-sessions', requirePermission(PERMISSIONS.SETTINGS_MANAGE), async (req, res, next) => {
  try {
    const values = dashboardTradingSessionSettingsSchema.parse(req.body)
    const settings = await saveDashboardTradingSessionSettings(values)
    invalidateDashboardCache()
    res.json({ data: settings })
  } catch (error) {
    next(error)
  }
})

router.get('/service-health', requirePermission(PERMISSIONS.SETTINGS_VIEW), async (_req, res, next) => {
  try {
    res.json({ data: await getServiceHealthSettings() })
  } catch (error) {
    next(error)
  }
})

router.put('/service-health', requirePermission(PERMISSIONS.SETTINGS_MANAGE), async (req, res, next) => {
  try {
    const values = serviceHealthSettingsSchema.parse(req.body)
    const settings = await saveServiceHealthSettings(values)
    invalidateDashboardCache()
    res.json({ data: settings })
  } catch (error) {
    next(error)
  }
})

router.post('/outbound-notifications/test', requirePermission(PERMISSIONS.SETTINGS_MANAGE), async (req, res, next) => {
  try {
    const values = testSchema.parse(req.body)
    const settings = await getOutboundNotificationSettings()
    const savedUrl = values.channel === '钉钉' ? settings.dingTalk.webhookUrl : settings.weCom.webhookUrl
    const webhookUrl = values.webhookUrl?.trim() || savedUrl || ''
    const content = values.content || `【告警通知测试】运维平台正在测试${values.channel}机器人消息，请确认可以收到。`
    res.json({ data: { results: await sendNotificationTest({ channel: values.channel, webhookUrl, keyword: values.keyword, content }) } })
  } catch (error) {
    next(error)
  }
})

export default router
