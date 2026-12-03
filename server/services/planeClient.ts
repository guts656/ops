import { planeApiKey, planeAppBaseUrl, planeBaseUrl, planeEnabled, planeProjectId, planeWorkspaceSlug } from '../config/env'
import { HttpError } from '../utils/httpError'

export interface PlaneWorkItem {
  id: string
  identifier: string
  name: string
  project_id: string
  assignee_ids?: string[]
  label_ids?: string[]
  description_html?: string | null
  updated_at?: string
  state_id?: string | null
  state?: { id?: string; name?: string; group?: string; group_name?: string } | null
  priority?: string | null
  target_date?: string | null
  start_date?: string | null
  custom_fields?: Record<string, unknown>
  [key: string]: unknown
}

export interface PlaneMember {
  id: string
  display_name: string
  first_name?: string
  last_name?: string
  email?: string
  is_active?: boolean
}

export interface PlaneWorkItemSummary extends Pick<PlaneWorkItem, 'id' | 'identifier' | 'name' | 'project_id' | 'assignee_ids' | 'label_ids' | 'description_html' | 'updated_at'> {
  archived_at?: string | null
}

interface PlanePage<T> {
  data: T[]
  next: number | null
  total_count: number
}

export interface PlaneComment {
  id: string
  comment_html?: string | null
}

export interface PlaneLabel {
  id: string
  name: string
  color?: string | null
}

export interface PlaneIntegrationStatus {
  enabled: boolean
  baseUrl: string
  appBaseUrl: string
  workspaceSlug?: string
  projectId?: string
  hasApiKey: boolean
  hasWebhookSecret: boolean
}

function trimSlash(value: string) {
  return value.replace(/\/+$/, '')
}

function dateValue(value: unknown) {
  if (!value) return undefined
  const date = new Date(String(value))
  return Number.isNaN(date.getTime()) ? undefined : date
}

function apiUrl(path: string, version: 'v1' | 'v2' = 'v2') {
  return `${trimSlash(planeBaseUrl)}/api/${version}${path.startsWith('/') ? path : `/${path}`}`
}

function planeHeaders() {
  if (!planeApiKey) throw new Error('Plane API Key 未配置')
  return { 'X-Api-Key': planeApiKey, Accept: 'application/json', 'Content-Type': 'application/json' }
}

async function requestPlane<T>(path: string, init?: RequestInit, version: 'v1' | 'v2' = 'v2'): Promise<T> {
  let response: Response
  try {
    response = await fetch(apiUrl(path, version), { ...init, signal: init?.signal ?? AbortSignal.timeout(15000), headers: { ...planeHeaders(), ...(init?.headers || {}) } })
  } catch (error) {
    throw new HttpError(502, `无法连接 Plane API：${error instanceof Error ? error.message : '网络错误'}`)
  }
  const body = await response.text()
  let parsed: unknown
  try {
    parsed = body ? JSON.parse(body) : undefined
  } catch {
    parsed = body
  }
  if (!response.ok) {
    const detail = parsed && typeof parsed === 'object' && 'detail' in parsed ? String((parsed as { detail?: unknown }).detail) : `HTTP ${response.status}`
    if (response.status === 404) throw new HttpError(404, 'Plane 工作项不存在或无权限访问')
    if (response.status === 401 || response.status === 403) throw new HttpError(502, 'Plane API Key 无效或权限不足')
    throw new HttpError(response.status === 429 ? 503 : 502, `Plane API 请求失败：${detail}`)
  }
  return parsed as T
}

export async function listPlaneMembers() {
  if (!planeEnabled || !planeWorkspaceSlug) throw new HttpError(503, 'Plane 集成未配置')
  return requestPlane<PlaneMember[]>(`/workspaces/${encodeURIComponent(planeWorkspaceSlug)}/members/`, undefined, 'v1')
}

export async function listPlaneWorkItems(offset: number) {
  if (!planeEnabled || !planeWorkspaceSlug) throw new HttpError(503, 'Plane 集成未配置')
  const fields = 'id,name,identifier,project_id,assignee_ids,label_ids,description_html,updated_at,archived_at'
  return requestPlane<PlanePage<PlaneWorkItemSummary>>(`/workspaces/${encodeURIComponent(planeWorkspaceSlug)}/work-items/?per_page=100&offset=${offset}&fields=${fields}`)
}

export async function listPlaneProjectLabels(projectId: string, offset: number) {
  if (!planeEnabled || !planeWorkspaceSlug) throw new HttpError(503, 'Plane 集成未配置')
  return requestPlane<PlanePage<PlaneLabel>>(`/workspaces/${encodeURIComponent(planeWorkspaceSlug)}/projects/${encodeURIComponent(projectId)}/labels/?per_page=100&offset=${offset}`)
}

export async function listPlaneComments(item: Pick<PlaneWorkItem, 'id' | 'project_id'>, offset: number) {
  if (!planeEnabled || !planeWorkspaceSlug) throw new HttpError(503, 'Plane 集成未配置')
  return requestPlane<PlanePage<PlaneComment>>(`/workspaces/${encodeURIComponent(planeWorkspaceSlug)}/projects/${encodeURIComponent(item.project_id)}/work-items/${encodeURIComponent(item.id)}/comments/?per_page=100&offset=${offset}`)
}

function customValue(customFields: Record<string, unknown> | undefined, names: string[]) {
  if (!customFields) return undefined
  const wanted = names.map((name) => name.toLowerCase())
  const key = Object.keys(customFields).find((candidate) => wanted.includes(candidate.toLowerCase()))
  if (!key) return undefined
  const value = customFields[key]
  if (value && typeof value === 'object' && !Array.isArray(value) && 'value_detail' in value) {
    const detail = (value as { value_detail?: unknown }).value_detail
    if (detail && typeof detail === 'object' && 'name' in detail) return (detail as { name?: unknown }).name
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && 'value' in value) return (value as { value?: unknown }).value
  if (value && typeof value === 'object' && !Array.isArray(value) && 'name' in value) return (value as { name?: unknown }).name
  return value
}

export function getPlaneIntegrationStatus(): PlaneIntegrationStatus {
  return {
    enabled: planeEnabled,
    baseUrl: planeBaseUrl,
    appBaseUrl: planeAppBaseUrl,
    workspaceSlug: planeWorkspaceSlug || undefined,
    projectId: planeProjectId || undefined,
    hasApiKey: Boolean(planeApiKey),
    hasWebhookSecret: Boolean(process.env.PLANE_WEBHOOK_SECRET),
  }
}

export function planeWorkItemUrl(item: Pick<PlaneWorkItem, 'identifier'>, workspaceSlug = planeWorkspaceSlug) {
  if (!workspaceSlug) return undefined
  return `${trimSlash(planeAppBaseUrl)}/${encodeURIComponent(workspaceSlug)}/browse/${encodeURIComponent(item.identifier)}/`
}

export async function getPlaneWorkItem(identifier: string) {
  if (!planeEnabled || !planeWorkspaceSlug) throw new HttpError(503, 'Plane 集成未配置，请设置 PLANE_WORKSPACE_SLUG 和 PLANE_API_KEY')
  const key = identifier.trim().toUpperCase()
  if (!/^[A-Z][A-Z0-9]*-\d+$/.test(key)) throw new HttpError(400, 'Plane 变更单编号格式应为项目标识-序号，例如 OPS-123')
  return requestPlane<PlaneWorkItem>(`/workspaces/${encodeURIComponent(planeWorkspaceSlug)}/work-items/${encodeURIComponent(key)}/?expand=state`)
}

export function normalizePlaneWorkItem(item: PlaneWorkItem) {
  const stateGroup = item.state?.group || item.state?.group_name || undefined
  const approval = customValue(item.custom_fields, ['approval_status', '审批状态', 'approval'])
  const plannedStart = customValue(item.custom_fields, ['planned_start', '计划开始时间', 'start_time'])
  const plannedEnd = customValue(item.custom_fields, ['planned_end', '计划结束时间', 'end_time'])
  return {
    provider: 'plane',
    externalId: item.id,
    externalKey: item.identifier,
    workspaceSlug: planeWorkspaceSlug || '',
    projectId: item.project_id,
    title: item.name,
    url: planeWorkItemUrl(item) || `${trimSlash(planeBaseUrl)}/api/v2/workspaces/${encodeURIComponent(planeWorkspaceSlug || '')}/work-items/${encodeURIComponent(item.identifier)}/`,
    stateId: item.state_id || item.state?.id || undefined,
    stateGroup,
    priority: item.priority || undefined,
    approvalStatus: approval == null ? undefined : String(approval),
    plannedStart: dateValue(plannedStart) || dateValue(item.start_date),
    plannedEnd: dateValue(plannedEnd) || dateValue(item.target_date),
    snapshot: item,
  }
}

export async function addPlaneWorkItemComment(item: { projectId: string; externalId: string }, html: string, externalId: string) {
  if (!planeWorkspaceSlug) throw new Error('Plane Workspace 未配置')
  return requestPlane(`/workspaces/${encodeURIComponent(planeWorkspaceSlug)}/projects/${encodeURIComponent(item.projectId)}/work-items/${encodeURIComponent(item.externalId)}/comments/`, {
    method: 'POST',
    body: JSON.stringify({ comment_html: html, access: 'INTERNAL', external_id: externalId, external_source: 'ops-platform' }),
  })
}
