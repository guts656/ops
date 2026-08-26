import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { getPlatformTaskSnapshots, registerPlatformTask, trackPlatformTaskRun } from '../server/services/platformRuntime.ts'

const key = `test-platform-task-${Date.now()}`
registerPlatformTask({ key, name: '测试平台任务', category: 'monitor', intervalMs: 30_000 })
assert.equal(getPlatformTaskSnapshots().find((task) => task.key === key)?.health, 'starting')

const value = await trackPlatformTaskRun(key, async () => 42)
assert.equal(value, 42)
let snapshot = getPlatformTaskSnapshots().find((task) => task.key === key)
assert.equal(snapshot?.health, 'healthy')
assert.equal(snapshot?.runCount, 1)
assert.equal(snapshot?.failureCount, 0)
assert.ok(snapshot?.lastSucceededAt)

await assert.rejects(() => trackPlatformTaskRun(key, async () => { throw new Error('expected test failure') }))
snapshot = getPlatformTaskSnapshots().find((task) => task.key === key)
assert.equal(snapshot?.health, 'failed')
assert.equal(snapshot?.runCount, 2)
assert.equal(snapshot?.failureCount, 1)
assert.match(snapshot?.lastError ?? '', /expected test failure/)

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const [schema, route, data, outbound, notifications, alertIngestion, page, navigation, index] = await Promise.all([
  read('../prisma/schema.prisma'),
  read('../server/routes/platformOperations.ts'),
  read('../server/data/platformOperations.ts'),
  read('../server/services/outboundNotificationService.ts'),
  read('../server/services/notificationService.ts'),
  read('../server/services/alertIngestionService.ts'),
  read('../src/pages/PlatformOperations.tsx'),
  read('../src/config/navigation.jsx'),
  read('../server/index.ts'),
])

assert.match(schema, /model NotificationDelivery/)
assert.match(schema, /finalAttempt\s+Boolean/)
assert.match(outbound, /prisma\.notificationDelivery\.create/)
assert.match(outbound, /maxAttempts = destination === 'global' \? 2 : 1/)
assert.match(notifications, /channel: '站内告警'/)
assert.match(alertIngestion, /eventType: 'alert', entityType: 'alert', entityId: alert\.id/)
assert.match(data, /finalAttempt: true/)
assert.match(data, /targetVersion: AGENT_VERSION/)
assert.match(route, /\/notification-deliveries/)
assert.match(route, /\/agent-fleet/)
assert.match(page, /平台运行状态/)
assert.match(page, /告警投递明细/)
assert.match(page, /Agent 版本治理/)
assert.match(page, /灰度更新所选/)
assert.match(navigation, /path: '\/platform-operations'/)
assert.match(index, /app\.use\('\/api\/platform-operations'/)

console.log('platform-operations-ok')
