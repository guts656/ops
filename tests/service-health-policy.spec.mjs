import assert from 'node:assert/strict'
import {
  evaluateServiceHealth,
  isHostMaintenanceActive,
  normalizeServiceHealthSettings,
  resolveServiceHealthPolicy,
} from '../server/utils/serviceHealth.ts'

const now = new Date('2026-08-06T04:00:00.000Z')
const fresh = new Date('2026-08-06T03:59:00.000Z')
const stale = new Date('2026-08-06T03:50:00.000Z')

assert.equal(isHostMaintenanceActive({ maintenanceEnabled: false, maintenanceUntil: null }, now), false)
assert.equal(isHostMaintenanceActive({ maintenanceEnabled: true, maintenanceUntil: null }, now), true)
assert.equal(isHostMaintenanceActive({ maintenanceEnabled: true, maintenanceUntil: new Date('2026-08-06T04:01:00.000Z') }, now), true)
assert.equal(isHostMaintenanceActive({ maintenanceEnabled: true, maintenanceUntil: new Date('2026-08-06T03:59:00.000Z') }, now), false, 'expired maintenance must resume service scoring')

const settings = normalizeServiceHealthSettings({
  scope: 'auto',
  defaultStaleAfterMinutes: 5,
  policies: [{ service: 'quote-api', enabled: true, importance: '核心', expectedInstances: 2, minHealthyInstances: 1, staleAfterMinutes: 5 }],
})
const policy = resolveServiceHealthPolicy(settings, 'quote-api', 2)

const healthy = evaluateServiceHealth([
  { statusBucket: 'healthy', lastReportedAt: fresh, hostOnline: true },
  { statusBucket: 'healthy', lastReportedAt: fresh, hostOnline: true },
], policy, { now })
assert.equal(healthy.status, '健康')
assert.equal(healthy.healthScore, 100)

const reduced = evaluateServiceHealth([
  { statusBucket: 'healthy', lastReportedAt: fresh, hostOnline: true },
  { statusBucket: 'abnormal', lastReportedAt: fresh, hostOnline: true },
], policy, { now })
assert.equal(reduced.status, '警告', 'minimum healthy capacity should keep a partially degraded service in warning')
assert.equal(reduced.healthScore, 50)

const down = evaluateServiceHealth([
  { statusBucket: 'abnormal', lastReportedAt: fresh, hostOnline: true },
], { ...policy, expectedInstances: 1, minHealthyInstances: 1 }, { now })
assert.equal(down.status, '异常')
assert.equal(down.healthScore, 0)

const unknown = evaluateServiceHealth([
  { statusBucket: 'healthy', lastReportedAt: stale, hostOnline: true },
], { ...policy, expectedInstances: 1, minHealthyInstances: 1 }, { now })
assert.equal(unknown.status, '未知')
assert.equal(unknown.healthScore, null, 'fully stale services should not distort the aggregate score')

const offline = evaluateServiceHealth([
  { statusBucket: 'healthy', lastReportedAt: fresh, hostOnline: false },
], { ...policy, expectedInstances: 1, minHealthyInstances: 1 }, { now })
assert.equal(offline.status, '异常', 'an offline host cannot provide a healthy service instance')

const maintained = evaluateServiceHealth([], { ...policy, expectedInstances: 1, minHealthyInstances: 1 }, { now, maintenanceInstances: 1 })
assert.equal(maintained.status, '维护')
assert.equal(maintained.healthScore, null)

const partialMaintenanceFailure = evaluateServiceHealth([
  { statusBucket: 'abnormal', lastReportedAt: fresh, hostOnline: true },
], policy, { now, maintenanceInstances: 1 })
assert.equal(partialMaintenanceFailure.minHealthyInstances, 1)
assert.equal(partialMaintenanceFailure.status, '异常', 'remaining capacity must still satisfy the configured minimum during maintenance')

const missingPolicy = resolveServiceHealthPolicy(settings, 'missing-business-service', 0)
const missing = evaluateServiceHealth([], missingPolicy, { now })
assert.equal(missing.status, '异常', 'a configured or alert-derived missing service should not be treated as healthy')

const normalized = normalizeServiceHealthSettings({
  defaultStaleAfterMinutes: 0,
  policies: [
    { service: 'demo', enabled: true, importance: 'invalid', expectedInstances: 2, minHealthyInstances: 9, staleAfterMinutes: 999 },
    { service: 'DEMO', enabled: false, importance: '重要', expectedInstances: 3, minHealthyInstances: 2, staleAfterMinutes: 10 },
  ],
})
assert.equal(normalized.defaultStaleAfterMinutes, 1)
assert.equal(normalized.scope, 'auto')
assert.equal(normalized.policies.length, 1, 'service policies should be unique case-insensitively')
assert.deepEqual(normalized.policies[0], { service: 'DEMO', enabled: false, importance: '重要', expectedInstances: 3, minHealthyInstances: 2, staleAfterMinutes: 10 })

const configuredOnly = normalizeServiceHealthSettings({ scope: 'configured', defaultStaleAfterMinutes: 5, policies: [] })
assert.equal(configuredOnly.scope, 'configured')

console.log('service-health-policy-ok')
