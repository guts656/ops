import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { associatedServiceFromDescription, resolveLogMonitorAlertService } from '../server/utils/logMonitorService.ts'

assert.equal(associatedServiceFromDescription('业务错误日志\n关联服务：QuoteSvcGQ\n联系值班人员'), 'QuoteSvcGQ')
assert.equal(associatedServiceFromDescription('health-service = OpsPlatformAgent'), 'OpsPlatformAgent')
assert.equal(associatedServiceFromDescription('处理建议：重启 QuoteSvcGQ'), undefined)
assert.equal(resolveLogMonitorAlertService({ description: '关联服务: BusinessSvc', service: 'file-name' }, 'host-a'), 'BusinessSvc')
assert.equal(resolveLogMonitorAlertService({ description: '', service: 'file-name' }, 'host-a'), 'file-name')
assert.equal(resolveLogMonitorAlertService({ description: '' }, 'host-a'), 'host-a')

const monitorData = await readFile(new URL('../server/data/logMonitorRules.ts', import.meta.url), 'utf8')
const monitorPage = await readFile(new URL('../src/pages/LogMonitoring.tsx', import.meta.url), 'utf8')
assert.match(monitorData, /resolveLogMonitorAlertService\(rule/, 'log alerts should resolve their health service association')
assert.match(monitorData, /healthService: resolveLogMonitorAlertService\(rule\)/, 'log alert metadata should retain the health service association')
assert.match(monitorPage, /关联服务：服务名/, 'the log monitor form should explain the explicit service association marker')
assert.match(monitorPage, /label="日志服务过滤"/, 'the existing service field should be identified as a log match filter')

console.log('log-monitor-service-association-ok')
