import type { DashboardTradingSessionSettings, OutboundNotificationSettings, OutboundNotificationTestResult, ServiceHealthSettings } from '../types/settings'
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
