import type { DashboardTradingSessionSettings, OutboundNotificationSettings, OutboundNotificationTestResult, RetentionSettings, ServiceHealthSettings } from '../types/settings'
import { http } from './http'

export async function getOutboundNotificationSettings(): Promise<OutboundNotificationSettings> {
  const response = await http.get<{ data: OutboundNotificationSettings }>('/settings/outbound-notifications')
  return response.data.data
}

export async function saveOutboundNotificationSettings(values: OutboundNotificationSettings): Promise<OutboundNotificationSettings> {
  const response = await http.put<{ data: OutboundNotificationSettings }>('/settings/outbound-notifications', values)
  return response.data.data
}

export async function testOutboundNotification(values: { channel: '企业微信' | '钉钉'; webhookUrl?: string; keyword?: string; content?: string }): Promise<OutboundNotificationTestResult> {
  const response = await http.post<{ data: OutboundNotificationTestResult }>('/settings/outbound-notifications/test', values)
  return response.data.data
}

export async function getDashboardTradingSessionSettings(): Promise<DashboardTradingSessionSettings> {
  const response = await http.get<{ data: DashboardTradingSessionSettings }>('/settings/dashboard-trading-sessions')
  return response.data.data
}

export async function saveDashboardTradingSessionSettings(values: DashboardTradingSessionSettings): Promise<DashboardTradingSessionSettings> {
  const response = await http.put<{ data: DashboardTradingSessionSettings }>('/settings/dashboard-trading-sessions', values)
  return response.data.data
}

export async function getServiceHealthSettings(): Promise<ServiceHealthSettings> {
  const response = await http.get<{ data: ServiceHealthSettings }>('/settings/service-health')
  return response.data.data
}

export async function saveServiceHealthSettings(values: ServiceHealthSettings): Promise<ServiceHealthSettings> {
  const response = await http.put<{ data: ServiceHealthSettings }>('/settings/service-health', values)
  return response.data.data
}

export async function getRetentionSettings(): Promise<RetentionSettings> {
  const response = await http.get<{ data: RetentionSettings }>('/settings/data-retention')
  return response.data.data
}

export async function saveRetentionSettings(values: RetentionSettings): Promise<RetentionSettings> {
  const response = await http.put<{ data: RetentionSettings }>('/settings/data-retention', values)
  return response.data.data
}

export interface PlatformStatus {
  status: string
  uptimeSeconds: number
  memoryRssMb: number
  databaseSizeMb: number
  counts: { logs: number; metrics: number; alerts: number; pendingJobs: number }
  schedulers: Record<string, { running: boolean; lastStartedAt?: string; lastSuccessAt?: string; lastError?: string; skippedLocks: number }>
  tasks: Array<{ key: string; name: string; health: string; lastSucceededAt?: string; lastError?: string; runCount: number; failureCount: number }>
  checkedAt: string
}

export async function getPlatformStatus(): Promise<PlatformStatus> {
  const response = await http.get<{ data: PlatformStatus }>('/settings/platform-status')
  return response.data.data
}

export interface WebhookCredential {
  id: string
  source: string
  label: string
  createdAt: string
  expiresAt?: string
  revokedAt?: string
  lastUsedAt?: string
}

export async function listWebhookCredentials(): Promise<WebhookCredential[]> {
  const response = await http.get<{ data: WebhookCredential[] }>('/settings/webhook-tokens')
  return response.data.data
}

export async function createWebhookCredential(values: { source: string; label: string; expiresAt?: string }): Promise<WebhookCredential & { token: string }> {
  const response = await http.post<{ data: WebhookCredential & { token: string } }>('/settings/webhook-tokens', values)
  return response.data.data
}

export async function revokeWebhookCredential(id: string): Promise<void> {
  await http.delete(`/settings/webhook-tokens/${id}`)
}
