import assert from 'node:assert/strict'
import test from 'node:test'
import { aggregateStatus, evaluateLogs, evaluateResources, isActive, isFresh, METRIC_MAX_AGE_MS, LOG_MAX_AGE_MS } from '../server/data/inspectionQuality.ts'

const now = Date.parse('2026-12-07T00:00:00Z')
const host = (overrides = {}) => ({ id: 'a', ip: '127.0.0.1', hostname: 'test', group: 'ops', status: '在线', cpu: 10, memory: 20, disk: 30, lastMetricAt: new Date(now), maintenanceEnabled: false, maintenanceUntil: null, ...overrides })
const rule = (overrides = {}) => ({ enabled: true, scope: 'group', hostId: null, hostGroup: 'ops', paths: ['/var/log/app.log'], ...overrides })
const report = (overrides = {}) => ({ hostId: 'a', status: 'ok', sampledAt: new Date(now), errorMessage: null, ...overrides })

test('freshness includes cutoff but rejects absent, invalid and future timestamps', () => {
  for (const limit of [METRIC_MAX_AGE_MS, LOG_MAX_AGE_MS]) {
    assert.equal(isFresh(new Date(now - limit), now, limit), true)
    for (const date of [null, new Date(NaN), new Date(now + 1), new Date(now - limit - 1)]) assert.equal(isFresh(date, now, limit), false)
  }
})

test('maintenance excludes hosts until expiry, including indefinite maintenance', () => {
  assert.equal(isActive(host({ maintenanceEnabled: true }), now), false)
  assert.equal(isActive(host({ maintenanceEnabled: true, maintenanceUntil: new Date(now + 1) }), now), false)
  assert.equal(isActive(host({ maintenanceEnabled: true, maintenanceUntil: new Date(now) }), now), true)
})

test('empty resources and all-maintenance resources never pass', () => {
  assert.equal(evaluateResources([], now).status, 'skipped')
  assert.equal(evaluateResources([host({ maintenanceEnabled: true, cpu: 99 })], now).status, 'skipped')
})

test('stale low and high readings, offline hosts and invalid values are insufficient data', () => {
  for (const overrides of [{ lastMetricAt: null }, { lastMetricAt: new Date(now - METRIC_MAX_AGE_MS - 1) }, { cpu: 99, lastMetricAt: new Date(now - METRIC_MAX_AGE_MS - 1) }, { status: '离线' }, { cpu: NaN }, { memory: -1 }, { disk: 101 }]) {
    const result = evaluateResources([host(overrides)], now)
    assert.equal(result.status, 'no_data')
    assert.equal(result.evidence.missing.length, 1)
    assert.equal(result.evidence.fresh, 0)
  }
})

test('resource thresholds and mixed coverage preserve confirmed critical findings', () => {
  assert.equal(evaluateResources([host()], now).status, 'passed')
  assert.equal(evaluateResources([host({ cpu: 80 })], now).status, 'warning')
  assert.equal(evaluateResources([host({ disk: 90 })], now).status, 'failed')
  const missing = host({ id: 'b', lastMetricAt: null })
  assert.equal(evaluateResources([host({ cpu: 80 }), missing], now).status, 'no_data')
  const result = evaluateResources([host({ cpu: 90 }), missing], now)
  assert.equal(result.status, 'failed')
  assert.equal(result.evidence.missing.length, 1)
})

test('log coverage counts missing group and host targets rather than only existing reports', () => {
  const result = evaluateLogs([host(), host({ id: 'b' }), host({ id: 'c', group: 'other' })], [rule(), rule({ scope: 'host', hostId: 'c' })], [report()], now)
  assert.equal(result.status, 'no_data')
  assert.equal(result.evidence.total, 3)
  assert.equal(result.evidence.healthy, 1)
  assert.deepEqual(result.evidence.missing.map((item) => item.hostId), ['b', 'c'])
})

test('log scope excludes disabled and blank rules, retains reporters, excludes maintenance', () => {
  assert.equal(evaluateLogs([host()], [rule({ enabled: false })], [], now).status, 'skipped')
  assert.equal(evaluateLogs([host()], [rule({ paths: [' '] })], [], now).status, 'skipped')
  assert.equal(evaluateLogs([host()], [], [report()], now).status, 'passed')
  assert.equal(evaluateLogs([host({ maintenanceEnabled: true })], [rule()], [report()], now).status, 'skipped')
  assert.equal(evaluateLogs([], [], [], now).status, 'skipped')
})

test('logs distinguish outdated reports from current errors, retaining both evidence lists', () => {
  const result = evaluateLogs([host(), host({ id: 'b' })], [rule()], [report({ status: 'error', errorMessage: 'denied' }), report({ hostId: 'b', sampledAt: new Date(now - LOG_MAX_AGE_MS - 1) })], now)
  assert.equal(result.status, 'no_data')
  assert.equal(result.evidence.abnormal.length, 1)
  assert.equal(result.evidence.missing.length, 1)
  assert.equal(evaluateLogs([host()], [], [report({ errorMessage: 'denied' })], now).status, 'warning')
})

test('aggregation never converts empty, skipped or insufficient checks into passes', () => {
  for (const statuses of [[], ['skipped'], ['skipped', 'skipped']]) assert.equal(aggregateStatus(statuses), 'skipped')
  assert.equal(aggregateStatus(['passed', 'skipped']), 'passed')
  assert.equal(aggregateStatus(['passed', 'warning']), 'warning')
  assert.equal(aggregateStatus(['passed', 'warning', 'no_data']), 'no_data')
  assert.equal(aggregateStatus(['no_data', 'failed']), 'failed')
})
