import assert from 'node:assert/strict'
import test from 'node:test'
import pg from 'pg'
import { inspectionScheduleSchema, nextInspectionTime, shouldNotifyInspection } from '../server/utils/inspectionSchedule.ts'

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/inspection_test'
const { prisma } = await import('../server/db/prisma.ts')
const { runInspection, updateInspectionSchedule } = await import('../server/data/inspections.ts')
const { runInspectionSchedulerOnce } = await import('../server/services/inspectionScheduler.ts')

test('daily scheduling uses Shanghai time independently of server timezone', () => {
  assert.equal(nextInspectionTime('08:30', new Date('2026-12-07T00:29:59Z')).toISOString(), '2026-12-07T00:30:00.000Z')
  assert.equal(nextInspectionTime('08:30', new Date('2026-12-07T00:30:00Z')).toISOString(), '2026-12-08T00:30:00.000Z')
  assert.equal(nextInspectionTime('00:00', new Date('2026-12-31T16:00:00Z')).toISOString(), '2027-01-01T16:00:00.000Z')
})

test('schedule validation rejects invalid time and coerced switches', () => {
  const input = { scheduleEnabled: true, dailyTime: '08:30', notifyOnAbnormal: true }
  assert.equal(inspectionScheduleSchema.safeParse(input).success, true)
  for (const dailyTime of ['', '8:30', '24:00', '08:60', '08:30:00']) assert.equal(inspectionScheduleSchema.safeParse({ ...input, dailyTime }).success, false)
  assert.equal(inspectionScheduleSchema.safeParse({ ...input, scheduleEnabled: 'true' }).success, false)
  for (const status of ['failed', 'warning', 'no_data']) assert.equal(shouldNotifyInspection(status), true)
  for (const status of ['passed', 'skipped', 'running']) assert.equal(shouldNotifyInspection(status), false)
})

test('scheduled execution, persisted next due time, notification policy and mutual exclusion', async () => {
  const restore = []
  const mock = (target, key, fn) => { const original = target[key]; target[key] = fn; restore.push(() => { target[key] = original }) }
  const template = { id: 'test-schedule', name: 'test', enabled: true, checks: ['resources'], scheduleEnabled: true, dailyTime: '08:30', notifyOnAbnormal: true, nextRunAt: new Date(0) }
  let run
  let items = []
  let runCount = 0
  let notifications = 0
  let locked = false
  let forceBusy = false
  let failNotification = false
  let hosts = [{ id: 'a', ip: '127.0.0.1', hostname: 'test', status: '在线', cpu: 10, memory: 10, disk: 10, lastMetricAt: null, maintenanceEnabled: false, maintenanceUntil: null }]
  mock(pg.Pool.prototype, 'connect', async () => ({
    query: async (sql) => {
      if (sql.includes('pg_try_advisory_lock')) { const acquired = !locked && !forceBusy; if (acquired) locked = true; return { rows: [{ acquired }] } }
      locked = false
      return { rows: [] }
    }, release() {},
  }))
  mock(prisma.inspectionTemplate, 'upsert', async () => ({}))
  mock(prisma.inspectionTemplate, 'findFirst', async () => ({ ...template }))
  mock(prisma.inspectionTemplate, 'findMany', async ({ where }) => template.scheduleEnabled && template.nextRunAt && template.nextRunAt <= where.nextRunAt.lte ? [{ ...template }] : [])
  mock(prisma.inspectionTemplate, 'update', async ({ data }) => Object.assign(template, data))
  mock(prisma.inspectionRun, 'create', async ({ data }) => { runCount++; items = []; run = { ...data, id: `run-${runCount}`, startedAt: new Date(), createdAt: new Date(), notificationResults: [] }; return run })
  mock(prisma.inspectionRunItem, 'create', async ({ data }) => { items.push(data); return data })
  mock(prisma.inspectionRun, 'update', async ({ data }) => Object.assign(run, data))
  mock(prisma.inspectionRun, 'updateMany', async ({ data }) => { if (run.status === 'running') Object.assign(run, data); return { count: 1 } })
  mock(prisma.inspectionRun, 'findUniqueOrThrow', async () => ({ ...run, items }))
  mock(prisma.host, 'findMany', async () => hosts)
  mock(prisma, '$transaction', async (operation) => typeof operation === 'function' ? operation(prisma) : Promise.all(operation))
  mock(prisma.appSetting, 'findUnique', async () => null) // defaults: in-app on, webhooks off
  mock(prisma.notification, 'create', async ({ data }) => { if (failNotification) throw new Error('notification unavailable'); notifications++; return { ...data, id: 'n', createdAt: new Date(), updatedAt: new Date() } })
  mock(prisma.notificationDelivery, 'create', async () => ({}))
  try {
    // An old overdue slot is caught up exactly once, and advances into the future.
    await runInspectionSchedulerOnce()
    assert.equal(runCount, 1)
    assert.equal(run.trigger, 'scheduled')
    assert.equal(run.status, 'no_data')
    assert.equal(notifications, 1)
    assert.match(run.notificationResults.join(','), /站内通知已发送/)
    assert.ok(template.nextRunAt > new Date())
    await runInspectionSchedulerOnce()
    assert.equal(runCount, 1)
    const next = template.nextRunAt
    await runInspection(template.id, 'manual')
    assert.equal(run.trigger, 'manual')
    assert.equal(notifications, 1)
    assert.equal(template.nextRunAt, next)

    template.nextRunAt = new Date(0)
    await updateInspectionSchedule(template.id, { scheduleEnabled: true, dailyTime: '08:30', notifyOnAbnormal: false })
    assert.equal(template.nextRunAt.getTime(), 0) // a notification edit cannot postpone today's run
    await runInspectionSchedulerOnce()
    assert.equal(notifications, 1)

    template.notifyOnAbnormal = true
    for (const freshHosts of [[], [{ ...hosts[0], lastMetricAt: new Date() }]]) {
      hosts = freshHosts
      template.nextRunAt = new Date(0)
      await runInspectionSchedulerOnce()
      assert.ok(['passed', 'skipped'].includes(run.status))
      assert.equal(notifications, 1)
    }

    hosts = [{ ...hosts[0], lastMetricAt: null }]
    template.nextRunAt = new Date(0)
    failNotification = true
    await runInspectionSchedulerOnce()
    assert.equal(run.status, 'no_data')
    assert.match(run.notificationResults.join(','), /站内通知失败/)
    failNotification = false

    template.nextRunAt = new Date(0)
    forceBusy = true
    const beforeBusy = runCount
    await runInspectionSchedulerOnce()
    assert.equal(runCount, beforeBusy)
    assert.equal(template.nextRunAt.getTime(), 0)
    await assert.rejects(() => runInspection(template.id, 'manual'), (error) => error.status === 409)
    forceBusy = false
    await Promise.all([runInspection(template.id, 'timer', 'scheduled'), runInspection(template.id, 'timer', 'scheduled')])
    assert.equal(runCount, beforeBusy + 1)

    await updateInspectionSchedule(template.id, { scheduleEnabled: false, dailyTime: '08:30', notifyOnAbnormal: true })
    assert.equal(template.nextRunAt, null)
    const beforeDisabled = runCount
    await runInspectionSchedulerOnce()
    await runInspection(template.id, 'timer', 'scheduled') // stale scheduler snapshot
    assert.equal(runCount, beforeDisabled)
  } finally {
    restore.reverse().forEach((fn) => fn())
    await prisma.$disconnect()
  }
})
