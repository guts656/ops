import { http } from './http'
import type { CapacityQuery, CapacityQueryResult } from '../types/capacity'

export async function queryCapacityPlanning(query: CapacityQuery = {}): Promise<CapacityQueryResult> {
  const response = await http.get<CapacityQueryResult>('/capacity-planning', { params: query })
  return response.data
}
