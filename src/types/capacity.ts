export type CapacityMetric = 'cpu' | 'memory' | 'disk'
export type CapacityRisk = 'critical' | 'warning' | 'normal' | 'unknown'
export type ForecastQuality = 'ready' | 'insufficient' | 'volatile' | 'flat' | 'stale'

export interface CapacityDailyPoint {
  date: string
  cpu: number
  memory: number
  disk: number
  samples: number
}

export interface CapacityMetricForecast {
  current: number
  recentPeak?: number
  dailyGrowth?: number
  confidence?: number
  daysTo90?: number
  reaches90At?: string
  quality: ForecastQuality
  risk: CapacityRisk
}

export interface CapacityHostForecast {
  id: string
  hostname: string
  ip: string
  group: string
  os: string
  status: string
  lastMetricAt?: string
  risk: CapacityRisk
  leadMetric?: CapacityMetric
  recommendation: string
  metrics: Record<CapacityMetric, CapacityMetricForecast>
  history: CapacityDailyPoint[]
}

export interface CapacityQuery {
  page?: number
  pageSize?: number
  keyword?: string
  group?: string
  risk?: CapacityRisk
}

export interface CapacityQueryResult {
  data: CapacityHostForecast[]
  page: number
  pageSize: number
  total: number
  groups: string[]
  summary: Record<CapacityRisk, number>
  generatedAt: string
  windowDays: number
}
