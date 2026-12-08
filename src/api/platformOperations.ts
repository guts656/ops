import type { AgentFleetItem, AgentFleetSummary, NotificationDeliveryItem, PageResult, PlatformOperationsOverview } from '../types/platformOperations'
import { http } from './http'
import type { OperationsFollowups } from '../types/platformOperations'

export async function getOperationsFollowups() {
  return (await http.get<{ data: OperationsFollowups }>('/platform-operations/followups')).data.data
}

export async function getPlatformOperationsOverview() {
  const response = await http.get<{ data: PlatformOperationsOverview }>('/platform-operations/overview')
  return response.data.data
}

export async function listNotificationDeliveries(params: {
  page?: number
  pageSize?: number
  channel?: string
  status?: string
  eventType?: string
  keyword?: string
  hours?: number
} = {}) {
  const response = await http.get<{ data: PageResult<NotificationDeliveryItem> }>('/platform-operations/notification-deliveries', { params })
  return response.data.data
}

export async function getAgentFleet(params: {
  page?: number
  pageSize?: number
  keyword?: string
  os?: 'Linux' | 'Windows'
  status?: string
  version?: string
} = {}) {
  const response = await http.get<{ data: PageResult<AgentFleetItem> & { summary: AgentFleetSummary } }>('/platform-operations/agent-fleet', { params })
  return response.data.data
}
