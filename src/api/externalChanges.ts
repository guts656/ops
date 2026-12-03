import type { ExternalChangeReference, PlaneCollectionItem, PlaneCollectionRule, PlaneCollectionStatus, PlaneIntegrationStatus, PlaneMember } from '../types/externalChange'
import { http } from './http'

export async function resolvePlaneChange(identifier: string): Promise<ExternalChangeReference> {
  const response = await http.get<{ data: ExternalChangeReference }>(`/external-changes/plane/${encodeURIComponent(identifier.trim())}`)
  return response.data.data
}

export async function getPlaneIntegrationStatus(): Promise<PlaneIntegrationStatus> {
  const response = await http.get<{ data: PlaneIntegrationStatus }>('/settings/plane')
  return response.data.data
}

export async function listPlaneMembers(): Promise<PlaneMember[]> {
  const response = await http.get<{ data: PlaneMember[] }>('/external-changes/collection/members')
  return response.data.data
}

export async function getPlaneCollectionRule(): Promise<PlaneCollectionRule> {
  const response = await http.get<{ data: PlaneCollectionRule }>('/external-changes/collection/rule')
  return response.data.data
}

export async function savePlaneCollectionRule(rule: PlaneCollectionRule): Promise<PlaneCollectionRule> {
  const response = await http.put<{ data: PlaneCollectionRule }>('/external-changes/collection/rule', rule)
  return response.data.data
}

export async function getPlaneCollectionStatus(): Promise<PlaneCollectionStatus> {
  const response = await http.get<{ data: PlaneCollectionStatus }>('/external-changes/collection/status')
  return response.data.data
}

export async function listPlaneCollectionItems(): Promise<PlaneCollectionItem[]> {
  const response = await http.get<{ data: PlaneCollectionItem[] }>('/external-changes/collection/items')
  return response.data.data
}

export async function syncPlaneCollection(): Promise<{ started: boolean }> {
  const response = await http.post<{ data: { started: boolean } }>('/external-changes/collection/sync')
  return response.data.data
}
