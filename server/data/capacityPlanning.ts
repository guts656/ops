import type { CapacityDailyPoint, CapacityHostForecast, CapacityQuery, CapacityQueryResult, CapacityRisk } from '../../src/types/capacity'
import { Prisma } from '../../src/generated/prisma/client'
import { prisma } from '../db/prisma'
import { capacityRecommendation, forecastCapacityMetric } from '../services/capacityForecast'

type DailyRow = { hostId: string; day: Date; cpu: number; memory: number; disk: number; samples: bigint }

export async function queryCapacityPlanning(query: CapacityQuery): Promise<CapacityQueryResult> {
  const now = new Date()
  const page = query.page ?? 1
  const pageSize = query.pageSize ?? 20
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 30 * 86_400_000)
  const hosts = await prisma.host.findMany({ select: { id: true, hostname: true, ip: true, group: true, os: true, status: true, cpu: true, memory: true, disk: true, lastMetricAt: true } })
  const groups = [...new Set(hosts.map((host) => host.group))].sort()
  const keyword = query.keyword?.trim().toLowerCase()
  const matchingHosts = hosts.filter((host) => (!query.group || host.group === query.group)
    && (!keyword || [host.hostname, host.ip, host.group].some((value) => value.toLowerCase().includes(keyword))))
  const summary: Record<CapacityRisk, number> = { critical: 0, warning: 0, normal: 0, unknown: 0 }
  if (!matchingHosts.length) return { data: [], page, pageSize, total: 0, groups, summary, generatedAt: now.toISOString(), windowDays: 30 }

  const rows = await prisma.$queryRaw<DailyRow[]>(Prisma.sql`
      SELECT host_id AS "hostId", date_trunc('day', sampled_at) AS day,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY cpu) AS cpu,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY memory) AS memory,
        MAX(disk)::double precision AS disk, COUNT(*)::bigint AS samples
      FROM host_resource_points
      WHERE sampled_at >= ${since} AND host_id IN (${Prisma.join(matchingHosts.map((host) => host.id))})
      GROUP BY host_id, date_trunc('day', sampled_at)
      ORDER BY host_id, day
    `)
  const byHost = new Map<string, CapacityDailyPoint[]>()
  for (const row of rows) {
    const points = byHost.get(row.hostId) ?? []
    points.push({ date: row.day.toISOString(), cpu: Number(row.cpu), memory: Number(row.memory), disk: Number(row.disk), samples: Number(row.samples) })
    byHost.set(row.hostId, points)
  }
  const forecasts: CapacityHostForecast[] = matchingHosts.map((host) => {
    const history = byHost.get(host.id) ?? []
    const metrics = {
      cpu: forecastCapacityMetric('cpu', host.cpu, history, host.status === '在线' ? host.lastMetricAt : null, now),
      memory: forecastCapacityMetric('memory', host.memory, history, host.status === '在线' ? host.lastMetricAt : null, now),
      disk: forecastCapacityMetric('disk', host.disk, history, host.status === '在线' ? host.lastMetricAt : null, now),
    }
    const outcome = capacityRecommendation(metrics)
    return {
      id: host.id, hostname: host.hostname, ip: host.ip, group: host.group, os: host.os, status: host.status,
      lastMetricAt: host.lastMetricAt?.toISOString(), ...outcome, metrics, history,
    }
  })
  for (const host of forecasts) summary[host.risk] += 1
  const riskOrder: Record<CapacityRisk, number> = { critical: 0, warning: 1, unknown: 2, normal: 3 }
  const filtered = forecasts.filter((host) => !query.risk || host.risk === query.risk)
  filtered.sort((a, b) => riskOrder[a.risk] - riskOrder[b.risk]
    || (a.leadMetric ? a.metrics[a.leadMetric].daysTo90 ?? 366 : 366) - (b.leadMetric ? b.metrics[b.leadMetric].daysTo90 ?? 366 : 366)
    || a.hostname.localeCompare(b.hostname))
  return {
    data: filtered.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: filtered.length,
    groups, summary, generatedAt: now.toISOString(), windowDays: 30,
  }
}
