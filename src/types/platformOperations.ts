export type PlatformTaskHealth = 'healthy' | 'running' | 'failed' | 'stale' | 'starting' | 'disabled'
export interface OperationsFollowups {
  generatedAt: string
  inspection: null | {
    scheduler: PlatformTaskSnapshot | null
    overdueMinutes: number
    templates: Array<{ id: string; name: string; enabled: boolean; scheduleEnabled: boolean; dailyTime: string; state: string; nextRunAt: string | null; lastScheduledAt: string | null; latestRun: null | { id: string; status: string; summary: string; startedAt: string; completedAt: string | null } }>
  }
  plane: null | { enabled: boolean; memberCount: number; state: string; running: boolean; phase: string; scanned: number; total: number; matched: number; lastSuccessAt: string | null; lastError: string | null; lastStartedAt: string | null; lastFinishedAt: string | null; schedulerStarted: boolean; schedulerError: string | null; nextScheduledAt: string | null; schedule: string }
  batch: null | { approvalOverdueHours: number; previewLimit: number; pendingCount: number; unknownCount: number;
    pending: Array<{ id: string; name: string; operator: string; createdAt: string; summary: string }>;
    unknown: Array<{ id: string; jobId: string; name: string; operator: string; hostname: string; hostIp: string; failureKind: string | null; rollbackStatus: string | null; summary: string; updatedAt: string }>;
  }
}
export type AgentGovernanceStatus = 'current' | 'updateable' | 'updating' | 'offline' | 'manual' | 'unmanaged'

export interface PlatformTaskSnapshot {
  key: string
  name: string
  category: 'monitor' | 'maintenance' | 'report' | 'collection'
  intervalSeconds: number
  health: PlatformTaskHealth
  running: boolean
  runCount: number
  failureCount: number
  lastStartedAt?: string
  lastFinishedAt?: string
  lastSucceededAt?: string
  lastFailedAt?: string
  lastDurationMs?: number
  lastError?: string
}

export interface AgentFleetSummary {
  targetVersion: string
  minimumSelfUpdateVersion: { Linux: string; Windows: string }
  total: number
  current: number
  updateable: number
  updating: number
  offline: number
  manual: number
  unmanaged: number
  versions: Array<{ os: string; version: string; count: number }>
}

export interface PlatformOperationsOverview {
  generatedAt: string
  status: 'healthy' | 'warning'
  api: { status: string; uptimeSeconds: number; nodeVersion: string; rssBytes: number; heapUsedBytes: number }
  database: { status: string; latencyMs: number }
  schedulers: { healthy: number; warning: number; running: number; disabled: number; tasks: PlatformTaskSnapshot[] }
  notifications: {
    periodHours: number
    success: number
    failed: number
    skipped: number
    byChannel: Array<{ channel: string; status: string; count: number }>
    channels: {
      inApp: { enabled: boolean }
      dingTalk: { enabled: boolean; configured: boolean }
      weCom: { enabled: boolean; configured: boolean }
    }
  }
  agents: AgentFleetSummary
}

export interface NotificationDeliveryItem {
  id: string
  eventType: string
  entityType?: string
  entityId?: string
  channel: string
  destination: string
  status: 'success' | 'failed' | 'skipped'
  attempt: number
  finalAttempt: boolean
  httpStatus?: number
  providerCode?: string
  providerMessage?: string
  errorMessage?: string
  durationMs?: number
  contentPreview: string
  createdAt: string
}

export interface AgentFleetItem {
  id: string
  ip: string
  hostname: string
  os: string
  osVersion: string
  group: string
  tags: string[]
  hostStatus: string
  agentStatus: string
  agentVersion: string
  governanceStatus: AgentGovernanceStatus
  lastMetricAt?: string
  lastHeartbeat: string
  latestUpdateJob?: { id: string; status: string; summary: string; operator: string; startedAt: string; completedAt?: string }
}

export interface PageResult<T> {
  data: T[]
  pagination: { page: number; pageSize: number; total: number }
}
