export type CoverageState = 'healthy' | 'missing' | 'stale' | 'error' | 'unconfigured' | 'partial' | 'maintenance'
export interface CoverageHost {
  id: string; hostname: string; ip: string; group: string; owner: string; maintenance: boolean
  metrics: CoverageState; lastMetricAt: string | null
  logs: CoverageState; logConfigured: boolean; lastLogAt: string | null; logError: string | null
  rules: CoverageState; coveredMetrics: string[]; missingMetrics: string[]; ruleNames: string[]
  needsAttention: boolean
}
export interface MonitoringCoverage {
  generatedAt: string
  summary: { total: number; active: number; maintenance: number; freshMetrics: number; logConfigured: number; healthyLogs: number; unconfiguredLogs: number; fullRules: number; attention: number }
  hosts: CoverageHost[]
}
