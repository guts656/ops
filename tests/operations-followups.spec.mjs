import assert from 'node:assert/strict'
import test from 'node:test'
import pg from 'pg'

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/operations_test'
const { prisma } = await import('../server/db/prisma.ts')
const { inspectionScheduleState, getOperationsFollowups, getBatchFollowups, getPlaneOperations } = await import('../server/data/operationsFollowups.ts')
const { runInspectionSchedulerOnce } = await import('../server/services/inspectionScheduler.ts')
const { getPlatformTaskSnapshots, registerPlatformTask, trackPlatformTaskRun } = await import('../server/services/platformRuntime.ts')
const { triggerPlaneCollectionSync, getPlaneCollectionStatus, startPlaneCollectionScheduler } = await import('../server/services/planeCollection.ts')

function mock(t, target, key, fn) {
  const original = target[key]
  target[key] = fn
  t.after(() => { target[key] = original })
}

const now = new Date('2026-12-08T01:00:00Z')
test('inspection schedule state separates due time, disabled schedules and inspection results', () => {
  const template = { enabled: true, scheduleEnabled: true, nextRunAt: new Date(now.getTime() - 120_000) }
  assert.equal(inspectionScheduleState(template, { status: 'failed' }, now), 'scheduled')
  assert.equal(inspectionScheduleState({ ...template, nextRunAt: new Date(now.getTime() - 120_001) }, undefined, now), 'overdue')
  assert.equal(inspectionScheduleState({ ...template, nextRunAt: null }, undefined, now), 'unscheduled')
  assert.equal(inspectionScheduleState(template, { status: 'running' }, now), 'running')
  assert.equal(inspectionScheduleState({ ...template, scheduleEnabled: false }, { status: 'running' }, now), 'disabled')
})

test('read permissions exclude all unauthorized data sources', async () => {
  const result = await getOperationsFollowups({ inspection: false, batch: false })
  assert.equal(result.inspection, null)
  assert.equal(result.batch, null)
  assert.equal(result.plane, null)
})

test('batch counts are exact, previews bounded, pending boundary fixed and rollback uncertainty included', async (t) => {
  const queries = []
  mock(t, prisma.batchJob, 'count', async ({ where }) => { queries.push(where); return 78 })
  mock(t, prisma.batchJobTarget, 'count', async ({ where }) => { queries.push(where); return 92 })
  mock(t, prisma.batchJob, 'findMany', async (query) => { assert.equal(query.take, 50); return [{ id: 'job', name: 'test', operator: 'tester', summary: '', createdAt: now }] })
  mock(t, prisma.batchJobTarget, 'findMany', async (query) => { assert.equal(query.take, 50); return [{ id: 'target', jobId: 'job', hostname: 'host', hostIp: '127.0.0.1', summary: 'unknown', updatedAt: now, rollbackStatus: 'unknown', job: { name: 'test', operator: 'tester' } }] })
  const result = await getBatchFollowups(now)
  assert.equal(result.pendingCount, 78)
  assert.equal(result.unknownCount, 92)
  assert.equal(result.unknown[0].name, 'test')
  assert.equal(queries[0].status, 'pending_approval')
  assert.equal(queries[0].createdAt.lte.toISOString(), '2026-12-07T01:00:00.000Z')
  assert.deepEqual(queries[1].OR[1], { rollbackStatus: 'unknown' })
  assert.equal(queries[1].OR[0].OR[1].job.type, 'run_script')
  assert.ok(!('script' in result.pending[0]))
})

test('Plane without collection members is disabled and never presents a next sync', async (t) => {
  mock(t, prisma.appSetting, 'findUnique', async ({ where }) => ({ value: where.key === 'plane_collection_rule' ? { memberIds: [] } : { lastSuccessAt: now.toISOString() } }))
  const result = await getPlaneOperations()
  assert.equal(result.state, 'disabled')
  assert.equal(result.nextScheduledAt, null)
  assert.equal(result.lastSuccessAt, now.toISOString())
})

test('Plane scheduler reports its real next slot and cannot register duplicate timers', async (t) => {
  let timers = 0
  mock(t, globalThis, 'setTimeout', (_fn, delay) => { timers++; assert.ok(delay >= 0); return 1 })
  mock(t, prisma.appSetting, 'findUnique', async ({ where }) => ({ value: where.key === 'plane_collection_rule' ? { memberIds: ['member'], matchAssignee: true } : {} }))
  startPlaneCollectionScheduler()
  startPlaneCollectionScheduler()
  const result = await getPlaneOperations()
  assert.equal(timers, 1)
  assert.equal(result.state, 'pending')
  assert.ok(new Date(result.nextScheduledAt) > new Date())
  assert.ok([0, 2, 4, 6, 8, 10].includes(new Date(result.nextScheduledAt).getUTCHours()))
})

test('inspection errors do not block other templates and scheduler reports failure', async (t) => {
  const visited = []
  mock(t, pg.Pool.prototype, 'connect', async () => ({ query: async () => ({ rows: [{ acquired: true }] }), release() {} }))
  mock(t, prisma.inspectionTemplate, 'findMany', async () => [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }])
  mock(t, prisma.inspectionTemplate, 'upsert', async () => ({}))
  mock(t, prisma.inspectionTemplate, 'findFirst', async ({ where }) => { visited.push(where.id); if (where.id === 'one') throw new Error('database unavailable'); return { id: 'two', scheduleEnabled: false } })
  mock(t, console, 'error', () => {})
  registerPlatformTask({ key: 'test-inspection', name: 'test', category: 'monitor', intervalMs: 30_000 })
  await assert.rejects(() => trackPlatformTaskRun('test-inspection', () => runInspectionSchedulerOnce(now), { distributed: false }), /One.*database unavailable/)
  assert.deepEqual(visited, ['one', 'two'])
  assert.equal(getPlatformTaskSnapshots().find((item) => item.key === 'test-inspection').health, 'failed')
  await trackPlatformTaskRun('test-inspection', async () => {}, { distributed: false })
  const snapshot = getPlatformTaskSnapshots().find((item) => item.key === 'test-inspection')
  assert.equal(snapshot.lastError, undefined)
  assert.equal(snapshot.failureCount, 1)
})

test('Plane completion clears saved errors and persists timestamps without making external requests', async (t) => {
  let saved = { lastSuccessAt: now.toISOString(), lastError: 'old error' }
  mock(t, prisma.appSetting, 'findUnique', async ({ where }) => ({ value: where.key === 'plane_collection_rule' ? { memberIds: [] } : saved }))
  mock(t, prisma.appSetting, 'upsert', async ({ update }) => { saved = update.value; return {} })
  assert.equal(triggerPlaneCollectionSync(), true)
  assert.equal(triggerPlaneCollectionSync(), false)
  for (let i = 0; i < 20 && (await getPlaneCollectionStatus()).running; i++) await new Promise((resolve) => setImmediate(resolve))
  const result = await getPlaneCollectionStatus()
  assert.equal(result.running, false)
  assert.equal(result.lastError, null)
  assert.ok(result.lastStartedAt)
  assert.ok(result.lastFinishedAt)
  assert.equal(saved.lastSuccessAt, now.toISOString())
})

test.after(async () => { await prisma.$disconnect() })
