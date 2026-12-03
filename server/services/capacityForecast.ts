import type { CapacityDailyPoint, CapacityMetric, CapacityMetricForecast, CapacityRisk } from '../../src/types/capacity'

const DAY_MS = 86_400_000
const METRIC_LABEL: Record<CapacityMetric, string> = { cpu: 'CPU', memory: '内存', disk: '磁盘' }

function round(value: number, digits = 1) {
  return Number(value.toFixed(digits))
}

function riskRank(risk: CapacityRisk) {
  return { critical: 0, warning: 1, unknown: 2, normal: 3 }[risk]
}

export function forecastCapacityMetric(metric: CapacityMetric, current: number, history: CapacityDailyPoint[], lastMetricAt?: Date | null, now = new Date()): CapacityMetricForecast {
  const completedToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const values = history.filter((point) => point.samples >= 4 && new Date(point.date) < completedToday)
  const recentPeak = values[values.length - 1]?.[metric]
  const stale = !lastMetricAt || now.getTime() - lastMetricAt.getTime() > 48 * 60 * 60 * 1000
  const result: CapacityMetricForecast = { current, recentPeak, quality: 'insufficient', risk: 'unknown' }
  if (stale) {
    result.quality = 'stale'
    return result
  }

  const observed = Math.max(current, recentPeak ?? 0)
  result.risk = observed >= 90 ? 'critical' : observed >= 80 ? 'warning' : 'unknown'
  if (values.length < 7 || new Date(values[values.length - 1].date).getTime() - new Date(values[0].date).getTime() < 6 * DAY_MS) return result
  if (result.risk === 'unknown') result.risk = 'normal'

  const origin = new Date(values[0].date).getTime()
  const points = values.map((point) => ({ x: (new Date(point.date).getTime() - origin) / DAY_MS, y: point[metric] }))
  const meanX = points.reduce((sum, point) => sum + point.x, 0) / points.length
  const meanY = points.reduce((sum, point) => sum + point.y, 0) / points.length
  const varianceX = points.reduce((sum, point) => sum + (point.x - meanX) ** 2, 0)
  const slope = points.reduce((sum, point) => sum + (point.x - meanX) * (point.y - meanY), 0) / varianceX
  const intercept = meanY - slope * meanX
  const totalVariance = points.reduce((sum, point) => sum + (point.y - meanY) ** 2, 0)
  const residual = points.reduce((sum, point) => sum + (point.y - intercept - slope * point.x) ** 2, 0)
  const confidence = totalVariance > 0 ? Math.max(0, 1 - residual / totalVariance) : 0
  result.dailyGrowth = round(slope, 2)
  result.confidence = round(confidence, 2)
  if (slope < 0.1) {
    result.quality = 'flat'
    return result
  }
  if (confidence < 0.55) {
    result.quality = 'volatile'
    return result
  }

  result.quality = 'ready'
  const baseline = values.slice(-3).reduce((sum, point) => sum + point[metric], 0) / Math.min(3, values.length)
  const days = baseline >= 90 ? 0 : Math.ceil((90 - baseline) / slope)
  if (days <= 365) {
    result.daysTo90 = days
    result.reaches90At = new Date(now.getTime() + days * DAY_MS).toISOString()
    if (days <= 14) result.risk = 'critical'
    else if (days <= 90 && result.risk !== 'critical') result.risk = 'warning'
  }
  return result
}

export function capacityRecommendation(metrics: Record<CapacityMetric, CapacityMetricForecast>): { risk: CapacityRisk; leadMetric?: CapacityMetric; recommendation: string } {
  const metricNames: CapacityMetric[] = ['disk', 'memory', 'cpu']
  const ordered = metricNames.sort((a, b) => riskRank(metrics[a].risk) - riskRank(metrics[b].risk) || (metrics[a].daysTo90 ?? 366) - (metrics[b].daysTo90 ?? 366))
  const leadMetric = ordered[0]
  const lead = metrics[leadMetric]
  if (lead.risk === 'unknown') return { risk: 'unknown', recommendation: '指标过期或有效历史不足，先恢复采集并积累至少 7 天数据。' }
  if (lead.risk === 'normal') return { risk: 'normal', recommendation: '资源水位稳定，保持现有采集与周期复核。' }
  const action = leadMetric === 'disk' ? '清理历史文件并评估扩容磁盘' : leadMetric === 'memory' ? '定位常驻进程和缓存，再评估扩容内存' : '检查持续高负载任务并评估横向扩容'
  const timing = lead.daysTo90 === 0 || (lead.recentPeak ?? 0) >= 90 || lead.current >= 90
    ? '已达到 90% 高水位'
    : lead.daysTo90 !== undefined ? `预计 ${lead.daysTo90} 天后达到 90%` : '近期峰值偏高'
  return { risk: lead.risk, leadMetric, recommendation: `${METRIC_LABEL[leadMetric]} ${timing}；${action}。` }
}
