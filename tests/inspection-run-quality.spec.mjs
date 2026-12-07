import assert from 'node:assert/strict'
import test from 'node:test'
import pg from 'pg'

// All database operations used below are replaced; never connect to a real database.
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/inspection_test'
const { prisma } = await import('../server/db/prisma.ts')
const { runInspection } = await import('../server/data/inspections.ts')

test('inspection persists coverage statuses and correct totals without database access', async () => {
  let checks = []
  let savedRun
  let savedItems = []
  let hosts = []
  const restore = []
  const mock = (target, key, implementation) => {
    const original = target[key]
    target[key] = implementation
    restore.push(() => { target[key] = original })
  }
  mock(pg.Pool.prototype, 'connect', async () => ({ query: async () => ({ rows: [{ acquired: true }] }), release() {} }))
  mock(prisma.inspectionTemplate, 'upsert', async () => ({}))
  mock(prisma.inspectionTemplate, 'findFirst', async () => ({ id: 'test', name: 'test', checks }))
  mock(prisma.inspectionRun, 'create', async ({ data }) => {
    savedItems = []
    savedRun = { ...data, id: 'run', startedAt: new Date(), createdAt: new Date() }
    return savedRun
  })
  mock(prisma.inspectionRunItem, 'create', async ({ data }) => { savedItems.push(data); return data })
  mock(prisma.inspectionRun, 'update', async ({ data }) => { Object.assign(savedRun, data); return savedRun })
  mock(prisma.inspectionRun, 'findMany', async () => [{ ...savedRun, items: savedItems }])
  mock(prisma.inspectionRun, 'findUniqueOrThrow', async () => ({ ...savedRun, items: savedItems }))
  mock(prisma.host, 'findMany', async () => hosts)
  mock(prisma.logCollectionRule, 'findMany', async () => [{ enabled: true, scope: 'group', hostGroup: 'ops', hostId: null, paths: ['/app.log'] }])
  mock(prisma.hostLogCollectionStatus, 'findMany', async () => [])
  mock(prisma, '$transaction', async (operations) => Promise.all(operations))
  try {
    assert.equal((await runInspection('test', 'test')).status, 'skipped')
    checks = ['resources', 'hosts_agents', 'log_chain']
    let run = await runInspection('test', 'test')
    assert.equal(run.status, 'skipped')
    assert.match(run.summary, /通过 0.*跳过 3/)
    hosts = [{ id: 'a', ip: '127.0.0.1', hostname: 'test', group: 'ops', status: '在线', agentStatus: '正常', agentVersion: 'test', cpu: 10, memory: 20, disk: 30, lastMetricAt: new Date(), maintenanceEnabled: false, maintenanceUntil: null }]
    run = await runInspection('test', 'test')
    assert.equal(run.status, 'no_data')
    assert.match(run.summary, /通过 2.*数据不足 1.*跳过 0/)
    assert.equal(run.items.find((item) => item.checkKey === 'log_chain').evidence.missing[0].hostId, 'a')
    checks = ['resources', 'log_chain']
    hosts[0].cpu = 95
    run = await runInspection('test', 'test')
    assert.equal(run.status, 'failed')
    assert.match(run.summary, /通过 0.*异常 1.*数据不足 1/)
    checks = ['platform_tasks']
    assert.equal((await runInspection('test', 'test')).status, 'no_data')
  } finally {
    restore.reverse().forEach((fn) => fn())
    await prisma.$disconnect()
  }
})
