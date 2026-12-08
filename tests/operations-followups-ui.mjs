import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'

// Run against a local Vite preview; all API responses are fixtures, never production.
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const stamp = '2026-12-08T01:00:00Z'
const user = { id: 'tester', username: 'tester', displayName: 'Tester', role: 'admin', permissions: ['settings:view', 'batch:view', 'inspection:view', 'hosts:view', 'notifications:view'] }
const fleet = { targetVersion: 'test', current: 0, updateable: 0, updating: 0, manual: 0, offline: 0, versions: [] }
const job = { id: 'job-one', name: 'UI test task', type: 'run_script', status: 'failed', operator: 'Tester', summary: 'Result unknown', startedAt: stamp, totalTargets: 0, successTargets: 0, failedTargets: 0, targets: [], artifacts: [] }
let failFollowups = false
let linkedRequest = false
const followups = {
  generatedAt: stamp,
  inspection: { scheduler: { health: 'healthy', lastSucceededAt: stamp }, overdueMinutes: 2, templates: [{ id: 'i', name: '综合巡检', dailyTime: '08:30', state: 'overdue', nextRunAt: stamp, lastScheduledAt: stamp, latestRun: { status: 'no_data', summary: '缺报 1 台' } }] },
  plane: { enabled: true, memberCount: 1, state: 'failed', running: false, lastSuccessAt: stamp, lastError: '部分同步完成：1 条工作项读取失败', nextScheduledAt: stamp, schedule: '北京时间每天 08:00—18:00', schedulerStarted: true },
  batch: { approvalOverdueHours: 24, previewLimit: 50, pendingCount: 1, unknownCount: 1, pending: [{ ...job, createdAt: stamp }], unknown: [{ id: 'target', jobId: job.id, name: job.name, operator: 'Tester', hostname: 'host', hostIp: '127.0.0.1', summary: '超时后结果未知', updatedAt: stamp }] },
}
await page.addInitScript(({ user }) => localStorage.setItem('ops-platform.auth.session', JSON.stringify({ user, token: 'fixture' })), { user })
await page.route('**/api/**', async (route) => {
  const path = new URL(route.request().url()).pathname
  let body = { data: [] }
  if (path === '/api/auth/me') body = { user }
  if (path.endsWith('/overview')) body = { data: { generatedAt: stamp, status: 'healthy', api: { uptimeSeconds: 120, rssBytes: 100, nodeVersion: 'test' }, database: { latencyMs: 1 }, schedulers: { healthy: 0, warning: 0, tasks: [] }, notifications: { success: 0, failed: 0, skipped: 0 }, agents: fleet } }
  if (path.endsWith('/followups')) {
    if (failFollowups) return route.fulfill({ status: 500, json: { message: 'fixture unavailable' } })
    body = { data: followups }
  }
  if (path.endsWith('/agent-fleet')) body = { data: { data: [], pagination: { page: 1, pageSize: 20, total: 0 }, summary: fleet } }
  if (path.endsWith('/notification-deliveries')) body = { data: { data: [], pagination: { page: 1, pageSize: 20, total: 0 } } }
  if (path === '/api/batch-jobs/job-one') { body = { data: job }; linkedRequest = true }
  return route.fulfill({ json: body })
})
try {
  await page.goto('http://127.0.0.1:4187/platform-operations')
  await page.getByText('每日巡检调度', { exact: true }).waitFor()
  await page.getByText('Plane 变更同步', { exact: true }).waitFor()
  await page.getByText('批处理异常待办', { exact: true }).waitFor()
  await page.getByText('平台存在需要关注的运行项', { exact: true }).waitFor()
  assert.ok(await page.getByText('超期未执行', { exact: true }).isVisible())
  failFollowups = true
  await page.getByRole('button', { name: /刷\s*新/ }).click()
  await page.getByText('运行跟踪数据刷新失败', { exact: true }).waitFor()
  assert.ok(await page.getByText('综合巡检', { exact: true }).isVisible())
  failFollowups = false
  await page.getByRole('button', { name: /重\s*试/ }).click()
  await page.getByText('运行跟踪数据刷新失败', { exact: true }).waitFor({ state: 'hidden' })
  await page.getByRole('link', { name: '查看任务', exact: true }).first().click()
  await page.getByText('执行日志：UI test task', { exact: true }).waitFor()
  assert.equal(linkedRequest, true)
  console.log('operations-followups-ui: cards, warning, retry, stale data and task deep link passed')
} finally { await browser.close() }
