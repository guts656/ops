import assert from 'node:assert/strict'
import test from 'node:test'
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/coverage_test'
const { buildMonitoringCoverage, matchesResourceScope } = await import('../server/data/monitoringCoverage.ts')
const now = new Date('2026-12-09T00:00:00Z')
const host = (extra = {}) => ({ id: 'a', hostname: 'app', ip: '127.0.0.1', group: 'ops', owner: 'tester', status: '在线', cpu: 95, memory: 20, disk: 30, lastMetricAt: now, maintenanceEnabled: false, maintenanceUntil: null, ...extra })
const resource = (extra = {}) => ({ name: 'resource', enabled: true, hostScope: 'all', hostId: null, hostIds: [], hostGroup: null, metrics: ['cpu', 'memory', 'disk'], ...extra })
const log = (extra = {}) => ({ enabled: true, scope: 'group', hostGroup: 'ops', hostId: null, paths: ['/app.log'], ...extra })
const report = (extra = {}) => ({ hostId: 'a', sampledAt: now, status: 'ok', errorMessage: null, ...extra })
const evaluate = (hosts = [host()], logs = [log()], rules = [resource()], reports = [report()]) => buildMonitoringCoverage(hosts, logs, rules, reports, now)

test('zero objects and all-maintenance objects do not produce a fabricated 100 percent', () => {
  assert.equal(evaluate([]).summary.active, 0)
  const result = evaluate([host({ maintenanceEnabled: true })])
  assert.equal(result.summary.maintenance, 1)
  assert.equal(result.summary.freshMetrics, 0)
  assert.equal(result.summary.attention, 0)
  assert.equal(result.hosts[0].logs, 'maintenance')
  assert.equal(evaluate([host({ maintenanceEnabled: true, maintenanceUntil: now })]).summary.active, 1)
})
test('freshness, invalid data and offline states are checked independently of high utilization', () => {
  assert.equal(evaluate().hosts[0].metrics, 'healthy') // CPU=95 is data coverage, not resource health
  for (const [extra, expected] of [[{ lastMetricAt: null }, 'missing'], [{ lastMetricAt: new Date(now - 300001) }, 'stale'], [{ lastMetricAt: new Date(+now + 1) }, 'stale'], [{ cpu: NaN }, 'error'], [{ status: '离线' }, 'error']]) assert.equal(evaluate([host(extra)]).hosts[0].metrics, expected)
  assert.equal(evaluate([host({ lastMetricAt: new Date(now - 300000) })]).summary.freshMetrics, 1)
})
test('log scope includes group and host paths but excludes disabled and empty rules', () => {
  assert.equal(evaluate(undefined, [log({ scope: 'host', hostId: 'a' })]).hosts[0].logConfigured, true)
  for (const logs of [[], [log({ enabled: false })], [log({ paths: [' '] })], [log({ hostGroup: 'other' })]]) {
    const result = evaluate(undefined, logs)
    assert.equal(result.hosts[0].logs, 'unconfigured')
    assert.equal(result.summary.unconfiguredLogs, 1)
    assert.equal(result.summary.active, 1)
  }
})
test('log freshness and collection errors never count as normal reporting', () => {
  assert.equal(evaluate(undefined, undefined, undefined, []).hosts[0].logs, 'missing')
  assert.equal(evaluate(undefined, undefined, undefined, [report({ sampledAt: new Date(now - 600001) })]).hosts[0].logs, 'stale')
  assert.equal(evaluate(undefined, undefined, undefined, [report({ errorMessage: 'access denied' })]).hosts[0].logs, 'error')
  assert.equal(evaluate(undefined, undefined, undefined, [report({ status: 'warning' })]).summary.healthyLogs, 0)
})
test('resource scope matches all, single, multiple and group consistently', () => {
  for (const extra of [{}, { hostScope: 'single', hostId: 'a' }, { hostScope: 'single', hostIds: ['a'] }, { hostScope: 'multiple', hostIds: ['a'] }, { hostScope: 'group', hostGroup: 'ops' }]) assert.equal(matchesResourceScope(resource(extra), host()), true)
  for (const extra of [{ enabled: false }, { hostScope: 'single', hostId: 'b' }, { hostScope: 'multiple', hostIds: [] }, { hostScope: 'group', hostGroup: 'other' }]) assert.equal(matchesResourceScope(resource(extra), host()), false)
})
test('partial metric rules union across enabled rules; attention counts hosts only once', () => {
  const partial = evaluate(undefined, [], [resource({ metrics: ['cpu'] })])
  assert.equal(partial.hosts[0].rules, 'partial')
  assert.deepEqual(partial.hosts[0].missingMetrics, ['memory', 'disk'])
  assert.equal(partial.summary.attention, 1)
  const full = evaluate(undefined, undefined, [resource({ metrics: ['cpu'] }), resource({ metrics: ['memory', 'disk'] })])
  assert.equal(full.summary.fullRules, 1)
  assert.equal(full.summary.attention, 0)
})
