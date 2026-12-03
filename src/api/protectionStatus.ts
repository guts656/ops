import type { ProtectionConfig, ProtectionHost } from '../types/protectionStatus'
import { http } from './http'

export async function getProtectionStatuses(): Promise<ProtectionHost[]> {
  const response = await http.get<{ data: ProtectionHost[] }>('/protection-status')
  return response.data.data
}

export async function saveProtectionConfig(hostId: string, config: ProtectionConfig): Promise<void> {
  await http.put(`/protection-status/${encodeURIComponent(hostId)}/config`, config)
}
