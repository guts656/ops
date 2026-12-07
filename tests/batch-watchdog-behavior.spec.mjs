import assert from 'node:assert/strict'
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test'
const { prisma } = await import('../server/db/prisma.ts')
const { recoverStaleWindowsBatchJobs, rerunFailedBatchJob, getBatchJob } = await import('../server/data/batchJobs.ts')
const { startBatchJobWatchdog } = await import('../server/services/batchJobWatchdog.ts')

const now = new Date('2026-12-07T12:00:00Z')
const row = (id, status, seconds, age) => ({ id, hostId: id, status, updatedAt: new Date(+now - age * 1000), stdout: JSON.stringify({ batchJobId: id, batchTargetId: id, timeoutSeconds: seconds }) })
const rows = [row('queued', 'pending', 900, 301), row('long', 'running', 900, 301), row('expired', 'running', 900, 961), row('raced', 'pending', 120, 301)]
let targets = []
let refreshed = []
prisma.hostAgentJob.findMany = async () => rows
prisma.batchJob.findUnique = async ({ where, select }) => {
  if (select?.type) refreshed.push(where.id)
  return { type: 'run_script', status: 'failed', externalChange: null }
}
prisma.$transaction = async (callback) => callback({
  hostAgentJob: { updateMany: async ({ where }) => {
    assert.ok(where.updatedAt instanceof Date, 'must compare the observed update timestamp')
    assert.ok(where.status === 'pending' || where.status === 'running')
    return { count: where.id === 'raced' ? 0 : 1 }
  } },
  batchJobTarget: {
    updateMany: async (args) => { targets.push(args); return { count: 1 } },
    findMany: async () => [{ status: 'failed' }],
  },
  batchJob: { updateMany: async () => ({ count: 1 }) },
  $queryRaw: async () => [],
})
assert.equal(await recoverStaleWindowsBatchJobs(undefined, now), 2)
assert.deepEqual(targets.map((t) => t.where.id), ['queued', 'expired'])
assert.equal(targets[0].data.outcomeUnknown, false)
assert.equal(targets[1].data.outcomeUnknown, true)
assert.deepEqual(refreshed, ['queued', 'expired'])

prisma.batchJob.findUnique = async () => ({ id: 'legacy', startedAt: now, params: {}, targets: [{ id: 'legacy-target', status: 'failed', summary: 'Batch script timed out (120s)', startedAt: now, outcomeUnknown: false }] })
const legacy = await getBatchJob('legacy')
assert.equal(legacy.targets[0].outcomeUnknown, true, 'existing Agent timeout messages must remain recognizable without a protocol change')
assert.equal(legacy.targets[0].failureKind, 'execution_timeout')

// Persisted retry parameters must survive without executing anything remotely.
const source = { id: 'source', type: 'run_script', name: 'test', status: 'failed', targets: [{ hostId: 'host', status: 'failed' }], script: 'echo test', rollbackScript: 'echo rollback', params: { targetOs: 'Linux', connectTimeoutSeconds: 20, executionTimeoutSeconds: 900, fileTimeoutSeconds: 600 } }
prisma.batchJob.findUnique = async () => source
prisma.host.findMany = async () => [{ id: 'host', os: 'Linux', status: '在线', agentStatus: '正常', agentTokenHash: 'test' }]
prisma.batchJob.create = async ({ data }) => {
  assert.equal(data.params.executionTimeoutSeconds, 900)
  assert.equal(data.params.connectTimeoutSeconds, 20)
  assert.equal(data.params.fileTimeoutSeconds, 600)
  throw new Error('stop-before-execution')
}
await assert.rejects(() => rerunFailedBatchJob('source', 'test'), /stop-before-execution/)
prisma.host.findMany = async () => [{ id: 'host', os: 'Windows', agentVersion: 'v2.10.20', status: '在线', agentStatus: '正常', agentTokenHash: 'test' }]
await assert.rejects(() => rerunFailedBatchJob('source', 'test'), /120 秒/, 'Windows must retain the existing safe execution limit without changing its Agent')

// Watchdog runs without any page requests and skips overlapping ticks.
let calls = 0
let release
const stop = startBatchJobWatchdog(async () => { calls++; await new Promise((resolve) => { release = resolve }) }, 10)
await new Promise((resolve) => setTimeout(resolve, 45))
assert.equal(calls, 1)
release()
await new Promise((resolve) => setTimeout(resolve, 25))
assert.equal(calls, 2)
stop()
release()
await prisma.$disconnect()
console.log('batch-watchdog-behavior-ok')
