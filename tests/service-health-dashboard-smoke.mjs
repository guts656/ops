import assert from 'node:assert/strict'
import { prisma } from '../server/db/prisma.ts'
import { getDashboardData, invalidateDashboardCache } from '../server/data/dashboard.ts'
import { getServiceHealthSettings } from '../server/data/settings.ts'

try {
  const settings = await getServiceHealthSettings()
  assert.ok(settings.defaultStaleAfterMinutes >= 1)

  invalidateDashboardCache()
  const dashboard = await getDashboardData()
  assert.ok(dashboard.services.every((service) => typeof service.healthReason === 'string' && service.healthReason.length > 0))
  assert.ok(dashboard.services.every((service) => ['核心', '重要', '普通'].includes(service.importance)))
  assert.ok(dashboard.services.filter((service) => service.status === '未知' || service.status === '维护').every((service) => service.healthScore === null))
  assert.ok(dashboard.serviceHealth.score === null || (dashboard.serviceHealth.score >= 0 && dashboard.serviceHealth.score <= 100))

  console.log(JSON.stringify({
    score: dashboard.serviceHealth.score,
    healthy: dashboard.serviceHealth.healthyServiceCount,
    warning: dashboard.serviceHealth.warningServiceCount,
    abnormal: dashboard.serviceHealth.abnormalServiceCount,
    unknown: dashboard.serviceHealth.unknownServiceCount,
    maintenance: dashboard.serviceHealth.maintenanceServiceCount,
    policies: settings.policies.length,
  }))
} finally {
  await prisma.$disconnect()
}
