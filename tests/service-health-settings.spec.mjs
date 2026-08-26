import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const dashboard = await readFile(new URL('../server/data/dashboard.ts', import.meta.url), 'utf8')
const settingsData = await readFile(new URL('../server/data/settings.ts', import.meta.url), 'utf8')
const settingsRoutes = await readFile(new URL('../server/routes/settings.ts', import.meta.url), 'utf8')
const settingsPage = await readFile(new URL('../src/pages/Settings.jsx', import.meta.url), 'utf8')
const dashboardPage = await readFile(new URL('../src/pages/Dashboard.jsx', import.meta.url), 'utf8')

assert.match(settingsData, /SERVICE_HEALTH_SETTING_KEY = 'serviceHealth'/, 'service health policies should use AppSetting storage')
assert.match(settingsRoutes, /router\.get\('\/service-health'/, 'settings API should expose service health reads')
assert.match(settingsRoutes, /router\.put\('\/service-health'/, 'settings API should expose service health writes')
assert.match(settingsRoutes, /minHealthyInstances > value\.expectedInstances/, 'settings API should reject an impossible minimum')
assert.match(settingsPage, /服务健康策略/, 'settings page should expose service health policies')
assert.match(settingsPage, /仅评估已配置服务/, 'settings page should support an explicit business-service allowlist')
assert.match(settingsPage, /期望实例/, 'settings page should expose expected capacity')
assert.match(settingsPage, /最低健康/, 'settings page should expose minimum healthy capacity')

assert.match(dashboard, /evaluateServiceHealth/, 'dashboard should use the service health policy evaluator')
assert.match(dashboard, /serviceImportanceWeight/, 'global service score should use service importance')
assert.match(dashboard, /maintenanceInstances/, 'maintenance instances should be excluded from health capacity')
assert.doesNotMatch(dashboard, /alertPenalty|instancePenalty|logPenalty/, 'alerts and logs should not be double-counted in service availability')
assert.match(dashboardPage, /healthReason/, 'dashboard should explain each service health decision')
assert.match(dashboardPage, /未知\/维护/, 'dashboard should distinguish unevaluated service states')

console.log('service-health-settings-ok')
