import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { defaultDashboardTradingSessionSettings, isResourceStatisticsTime } from '../server/utils/tradingSessions.ts'

const settingsPage = await readFile(new URL('../src/pages/Settings.jsx', import.meta.url), 'utf8')
const settingsApi = await readFile(new URL('../src/api/settings.ts', import.meta.url), 'utf8')
const dashboard = await readFile(new URL('../server/data/dashboard.ts', import.meta.url), 'utf8')
const settingsRoutes = await readFile(new URL('../server/routes/settings.ts', import.meta.url), 'utf8')

assert.match(settingsPage, /资源统计时段/, 'settings should restore the resource statistics schedule')
assert.match(settingsPage, /保存资源统计时段/, 'resource statistics schedule should be editable')
assert.match(settingsPage, /内盘/, 'settings should expose the internal market schedule')
assert.match(settingsPage, /外盘/, 'settings should expose the external market schedule')
assert.match(settingsApi, /dashboard-trading-sessions/, 'frontend should call the trading session settings API')
assert.match(dashboard, /isResourceStatisticsTime/, 'dashboard resources should use both market schedules')
assert.match(settingsRoutes, /saveDashboardTradingSessionSettings\(values\)[\s\S]*invalidateDashboardCache\(\)/, 'saving schedules should invalidate dashboard cache')

assert.equal(isResourceStatisticsTime(new Date('2026-08-07T02:00:00.000Z'), defaultDashboardTradingSessionSettings), true, 'Friday 10:00 Beijing should be in the internal session')
assert.equal(isResourceStatisticsTime(new Date('2026-08-07T04:00:00.000Z'), defaultDashboardTradingSessionSettings), false, 'Friday 12:00 Beijing should be outside both sessions')
assert.equal(isResourceStatisticsTime(new Date('2026-08-07T14:00:00.000Z'), defaultDashboardTradingSessionSettings), true, 'Friday 22:00 Beijing should be in the external session')
assert.equal(isResourceStatisticsTime(new Date('2026-08-07T17:00:00.000Z'), defaultDashboardTradingSessionSettings), true, 'Saturday 01:00 Beijing should remain in Friday overnight external session')

console.log('trading-session-settings-ui-ok')
