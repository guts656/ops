import { getOutboundNotificationSettings, type OutboundNotificationChannel } from '../data/settings'
import { prisma } from '../db/prisma.ts'

export interface NotificationDeliveryContext {
  eventType?: string
  entityType?: string
  entityId?: string
}

export interface SendMonitorNotificationsInput {
  content: string
  channels?: Array<Exclude<OutboundNotificationChannel, '站内告警'>>
  timeoutMs?: number
  context?: NotificationDeliveryContext
}

export interface SendNotificationTestInput {
  channel: Exclude<OutboundNotificationChannel, '站内告警'>
  webhookUrl: string
  content: string
  keyword?: string
  timeoutMs?: number
  context?: NotificationDeliveryContext
}

type WebhookDestination = 'global' | 'test'

function compact(value: string, maxLength = 500) {
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

function providerResult(body: string) {
  if (!body) return {}
  try {
    const data = JSON.parse(body) as { errcode?: unknown; errmsg?: unknown; code?: unknown; message?: unknown }
    const errcode = data.errcode ?? data.code
    const errmsg = data.errmsg ?? data.message
    return {
      errcode: errcode === undefined ? undefined : String(errcode),
      errmsg: errmsg === undefined ? undefined : String(errmsg),
    }
  } catch {
    return { raw: compact(body) }
  }
}

function isProviderOk(statusOk: boolean, result: ReturnType<typeof providerResult>) {
  if (!statusOk) return false
  if (result.errcode === undefined) return true
  return result.errcode === '0'
}

interface DeliveryOutcome {
  status: 'success' | 'failed' | 'skipped'
  httpStatus?: number
  providerCode?: string
  providerMessage?: string
  errorMessage?: string
  durationMs?: number
  retryable?: boolean
}

function formatResult(channel: OutboundNotificationChannel, destination: WebhookDestination, outcome: DeliveryOutcome) {
  const parts: string[] = [destination]
  if (outcome.httpStatus !== undefined) parts.push(`HTTP ${outcome.httpStatus}`)
  if (outcome.providerCode !== undefined) parts.push(`errcode=${outcome.providerCode}`)
  if (outcome.providerMessage) parts.push(`errmsg=${compact(outcome.providerMessage, 180)}`)
  if (outcome.errorMessage) parts.push(compact(outcome.errorMessage, 180))
  const result = outcome.status === 'success' ? '发送成功' : outcome.status === 'skipped' ? '未发送' : '发送失败'
  return `${channel} ${result}（${parts.join('，')}）`
}

async function recordDelivery(input: {
  channel: OutboundNotificationChannel
  destination: WebhookDestination
  content: string
  context?: NotificationDeliveryContext
  attempt: number
  finalAttempt?: boolean
  outcome: DeliveryOutcome
}) {
  try {
    await prisma.notificationDelivery.create({
      data: {
        eventType: input.context?.eventType?.trim() || (input.destination === 'test' ? 'test' : 'monitor'),
        entityType: input.context?.entityType?.trim() || undefined,
        entityId: input.context?.entityId?.trim() || undefined,
        channel: input.channel,
        destination: input.destination,
        status: input.outcome.status,
        attempt: input.attempt,
        finalAttempt: input.finalAttempt !== false,
        httpStatus: input.outcome.httpStatus,
        providerCode: input.outcome.providerCode,
        providerMessage: input.outcome.providerMessage,
        errorMessage: input.outcome.errorMessage,
        durationMs: input.outcome.durationMs,
        contentPreview: compact(input.content, 500),
      },
    })
  } catch (error) {
    console.error('Notification delivery audit failed:', error)
  }
}

async function postWebhookOnce(webhookUrl: string, content: string, timeoutMs: number): Promise<DeliveryOutcome> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const startedAt = Date.now()
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'text', text: { content } }),
      signal: controller.signal,
    })
    const body = await response.text().catch(() => '')
    const parsed = providerResult(body)
    const ok = isProviderOk(response.ok, parsed)
    return {
      status: ok ? 'success' : 'failed',
      httpStatus: response.status,
      providerCode: parsed.errcode,
      providerMessage: parsed.errmsg || parsed.raw,
      durationMs: Date.now() - startedAt,
      retryable: response.status === 429 || response.status >= 500,
    }
  } catch (error) {
    const message = error instanceof Error && error.name === 'AbortError' ? `请求超时（${timeoutMs}ms）` : error instanceof Error ? error.message : String(error)
    return { status: 'failed', errorMessage: message, durationMs: Date.now() - startedAt, retryable: true }
  } finally {
    clearTimeout(timer)
  }
}

async function postWebhook(channel: OutboundNotificationChannel, webhookUrl: string, content: string, destination: WebhookDestination, timeoutMs: number, context?: NotificationDeliveryContext) {
  const maxAttempts = destination === 'global' ? 2 : 1
  let outcome: DeliveryOutcome = { status: 'failed', errorMessage: '未执行投递' }
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    outcome = await postWebhookOnce(webhookUrl, content, timeoutMs)
    const finalAttempt = outcome.status === 'success' || !outcome.retryable || attempt === maxAttempts
    await recordDelivery({ channel, destination, content, context, attempt, finalAttempt, outcome })
    if (finalAttempt) break
    await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
  }
  return formatResult(channel, destination, outcome)
}

export async function sendMonitorNotifications(input: SendMonitorNotificationsInput) {
  const settings = await getOutboundNotificationSettings()
  const channels: Array<{ channel: Exclude<OutboundNotificationChannel, '站内告警'>; enabled: boolean; webhookUrl?: string; keyword?: string }> = [
    { channel: '企业微信', ...settings.weCom },
    { channel: '钉钉', ...settings.dingTalk },
  ]

  const results: string[] = []
  for (const item of channels) {
    if (input.channels && !input.channels.includes(item.channel)) continue
    if (!item.enabled) continue
    const webhookUrl = item.webhookUrl?.trim()
    if (!webhookUrl) {
      const outcome: DeliveryOutcome = { status: 'skipped', errorMessage: '未配置 Webhook' }
      await recordDelivery({ channel: item.channel, destination: 'global', content: input.content, context: input.context, attempt: 1, outcome })
      results.push(formatResult(item.channel, 'global', outcome))
      continue
    }
    const content = item.keyword?.trim() ? `${item.keyword.trim()}\n${input.content}` : input.content
    results.push(await postWebhook(item.channel, webhookUrl, content, 'global', input.timeoutMs ?? 10000, input.context))
  }
  return results
}

export async function sendNotificationTest(input: SendNotificationTestInput) {
  if (!input.webhookUrl.trim()) {
    const outcome: DeliveryOutcome = { status: 'skipped', errorMessage: '未配置 Webhook' }
    await recordDelivery({ channel: input.channel, destination: 'test', content: input.content, context: input.context, attempt: 1, outcome })
    return [formatResult(input.channel, 'test', outcome)]
  }
  const content = input.keyword?.trim() ? `${input.keyword.trim()}\n${input.content}` : input.content
  return [await postWebhook(input.channel, input.webhookUrl.trim(), content, 'test', input.timeoutMs ?? 10000, input.context)]
}
