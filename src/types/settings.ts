export interface OutboundChannelSetting {
  enabled: boolean
  webhookUrl?: string
  receivers?: string
  keyword?: string
}

export interface OutboundNotificationSettings {
  inApp: { enabled: boolean }
  dingTalk: OutboundChannelSetting
  weCom: OutboundChannelSetting
}

export interface OutboundNotificationTestResult {
  results: string[]
}

export type HostMarketType = 'CN_INTERNAL' | 'GLOBAL_EXTERNAL' | 'ALWAYS_ON'

export interface TradingTimeRange {
  start: string
  end: string
}

export interface TradingMarketSession {
  key: HostMarketType
  label: string
  weekdays: number[]
  sessions: TradingTimeRange[]
}

export interface DashboardTradingSessionSettings {
  timezone: string
  windowDays: number
  markets: TradingMarketSession[]
}

export type ServiceImportance = '核心' | '重要' | '普通'

export interface ServiceHealthPolicy {
  service: string
  enabled: boolean
  importance: ServiceImportance
  expectedInstances: number
  minHealthyInstances: number
  staleAfterMinutes: number
}

export interface ServiceHealthSettings {
  scope: 'auto' | 'configured'
  defaultStaleAfterMinutes: number
  policies: ServiceHealthPolicy[]
}

export interface RetentionSettings {
  logsDays: number
  metricsDays: number
  resolvedAlertsDays: number
}
