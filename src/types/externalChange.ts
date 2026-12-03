export interface ExternalChangeReference {
  id: string
  provider: 'plane' | string
  externalKey: string
  title: string
  url: string
  stateGroup?: string
  approvalStatus?: string
  plannedStart?: string
  plannedEnd?: string
  lastSyncedAt?: string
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

export interface PlaneMember {
  id: string
  display_name: string
  email?: string
  is_active?: boolean
}

export interface PlaneCollectionRule {
  memberIds: string[]
  matchAssignee: boolean
  matchMentions: boolean
}

export interface PlaneCollectionStatus {
  running: boolean
  phase: string
  scanned: number
  total: number
  matched: number
  lastSuccessAt: string | null
  lastError: string | null
}

export interface PlaneCollectionItem extends ExternalChangeReference {
  projectId: string
  projectKey: string
  priority?: string
  labels: Array<{ id: string; name: string; color?: string | null }>
  reasons: Array<'assignee' | 'description_mention' | 'comment_mention'>
  memberIds: string[]
  linkedCount: number
}
