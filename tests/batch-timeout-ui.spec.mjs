import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const baseUrl = process.env.OPS_TEST_BASE_URL || 'http://127.0.0.1:5173'
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage()
await page.addInitScript(() => localStorage.setItem('ops-platform.auth.session', JSON.stringify({
  token: 'test', user: { id: 'test', username: 'tester', displayName: 'tester', role: 'sre', enabled: true, tokenVersion: 1, permissions: ['batch:view', 'batch:execute'] },
})))
let submitted
const target = { id: 'target', jobId: 'job', hostId: 'host', hostIp: '192.0.2.10', hostname: 'test-linux', status: 'failed', stdout: 'checkpoint', stderr: 'timeout', summary: '远端结果待确认', outcomeUnknown: true, failureKind: 'execution_timeout', startedAt: '2026-12-07 12:00:00' }
const job = { id: 'job', name: 'timeout test', type: 'run_script', status: 'failed', operator: 'tester', summary: '超时', targets: [target], totalTargets: 1, successTargets: 0, failedTargets: 1, startedAt: target.startedAt, executionTimeoutSeconds: 900 }
await page.route(`${baseUrl}/api/**`, async (route) => {
  const path = new URL(route.request().url()).pathname
  let data = []
  if (path === '/api/batch-jobs') {
    if (route.request().method() === 'POST') { submitted = route.request().postDataJSON(); data = job }
    else data = [job]
  }
  if (path === '/api/hosts') data = [{ id: 'host', ip: '192.0.2.10', hostname: 'test-linux', os: 'Linux', status: '在线', agentStatus: '正常', group: 'test', tags: [] }]
  await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) })
})
try {
  await page.goto(`${baseUrl}/batch-jobs`)
  await page.getByText('结果待确认', { exact: true }).first().waitFor()
  await page.getByRole('button', { name: '新建批处理' }).click()
  await page.getByLabel('任务名称', { exact: true }).fill('timeout config')
  await page.getByText('批量执行脚本', { exact: true }).last().click()
  await page.getByLabel('连接超时（秒）', { exact: true }).fill('20')
  await page.getByLabel('脚本执行超时（秒）', { exact: true }).fill('900')
  await page.getByLabel('脚本内容', { exact: true }).fill('echo test')
  await page.getByLabel('回滚脚本', { exact: true }).fill('echo rollback')
  await page.getByLabel('目标主机', { exact: true }).click()
  await page.locator('.ant-select-item-option').filter({ hasText: '192.0.2.10' }).click()
  await page.getByRole('button', { name: '创建并执行' }).click()
  await page.getByText('连接超时：', { exact: false }).waitFor()
  assert.equal(submitted.connectTimeoutSeconds, 20)
  assert.equal(submitted.executionTimeoutSeconds, 900)
  assert.deepEqual(submitted.hostIds, ['host'])
  await page.getByText('部分主机远端结果待确认：', { exact: false }).waitFor()
  console.log('batch-timeout-ui-ok')
} finally { await browser.close() }
