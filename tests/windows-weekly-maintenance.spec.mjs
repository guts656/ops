import assert from 'node:assert/strict'
import { prisma } from '../server/db/prisma.ts'
import { evaluateWindowsWeeklyMaintenance } from '../server/services/windowsWeeklyMaintenanceScheduler.ts'

const suffix = Date.now().toString(36)
const scheduledId = `weekly-maintenance-scheduled-${suffix}`
const manualId = `weekly-maintenance-manual-${suffix}`
const linuxId = `weekly-maintenance-linux-${suffix}`
const hostIds = [scheduledId, manualId, linuxId]
const hostnames = hostIds.map((id) => `${id}-hostname`)
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000

function nextSundayWindow(reference = new Date()) {
  const shanghai = new Date(reference.getTime() + SHANGHAI_OFFSET_MS)
  const daysUntilSunday = (7 - shanghai.getUTCDay()) || 7
  const sunday = new Date(Date.UTC(shanghai.getUTCFullYear(), shanghai.getUTCMonth(), shanghai.getUTCDate() + daysUntilSunday))
  const atShanghaiHour = (hour, minute = 0) => new Date(Date.UTC(sunday.getUTCFullYear(), sunday.getUTCMonth(), sunday.getUTCDate(), hour - 8, minute))
  return {
    saturdayDuring: new Date(atShanghaiHour(7, 30).getTime() - 24 * 60 * 60 * 1000),
    sundayDuring: atShanghaiHour(7, 30),
    sundayUntil: atShanghaiHour(8),
    manualStartedAt: atShanghaiHour(6),
    manualUntil: atShanghaiHour(9),
  }
}

const window = nextSundayWindow()

function hostData(id, ip, os = 'Windows') {
  return {
    id,
    ip,
    hostname: `${id}-hostname`,
    os,
    osVersion: 'Smoke OS',
    cpu: 0,
    memory: 0,
    disk: 0,
    status: '在线',
    group: '测试资源池',
    tags: [os],
    agentVersion: 'smoke',
    agentStatus: '正常',
    agentInstalledAt: '2026-08-01 00:00:00',
    lastHeartbeat: '2026-08-01 00:00:00',
    sshPort: os === 'Windows' ? 5985 : 22,
    owner: 'smoke',
    changeNo: 'SMOKE',
  }
}

async function cleanup() {
  await prisma.host.deleteMany({ where: { id: { in: hostIds } } })
  await prisma.hostAuditLog.deleteMany({ where: { target: { in: hostnames } } })
}

try {
  await cleanup()
  await prisma.host.createMany({ data: [
    hostData(scheduledId, '10.248.71.1'),
    {
      ...hostData(manualId, '10.248.71.2'),
      maintenanceEnabled: true,
      maintenanceReason: '人工变更',
      maintenanceUntil: window.manualUntil,
      maintenanceStartedAt: window.manualStartedAt,
      maintenanceOperator: 'manual-user',
    },
    hostData(linuxId, '10.248.71.3', 'Linux'),
  ] })

  const saturday = await evaluateWindowsWeeklyMaintenance(window.saturdayDuring, { hostIds })
  assert.deepEqual(saturday, { activeWindow: false, entered: 0, exited: 0, skipped: 0 })

  const first = await evaluateWindowsWeeklyMaintenance(window.sundayDuring, { hostIds })
  assert.deepEqual(first, { activeWindow: true, entered: 1, exited: 0, skipped: 1, until: window.sundayUntil.toISOString() })

  const scheduled = await prisma.host.findUniqueOrThrow({ where: { id: scheduledId } })
  assert.equal(scheduled.maintenanceEnabled, true)
  assert.equal(scheduled.maintenanceOperator, '系统定时维护')
  assert.equal(scheduled.maintenanceUntil?.toISOString(), window.sundayUntil.toISOString())
  assert.match(scheduled.maintenanceReason || '', /每周日 Windows 计划重启维护/)

  const manual = await prisma.host.findUniqueOrThrow({ where: { id: manualId } })
  assert.equal(manual.maintenanceOperator, 'manual-user', 'scheduler must not overwrite active manual maintenance')
  assert.equal(manual.maintenanceUntil?.toISOString(), window.manualUntil.toISOString())
  assert.equal((await prisma.host.findUniqueOrThrow({ where: { id: linuxId } })).maintenanceEnabled, false, 'Linux hosts must be excluded')

  const repeated = await evaluateWindowsWeeklyMaintenance(window.sundayDuring, { hostIds })
  assert.equal(repeated.entered, 0, 'repeated ticks must be idempotent')
  assert.equal(repeated.skipped, 2)

  const after = await evaluateWindowsWeeklyMaintenance(window.sundayUntil, { hostIds })
  assert.deepEqual(after, { activeWindow: false, entered: 0, exited: 1, skipped: 0 })
  assert.equal((await prisma.host.findUniqueOrThrow({ where: { id: scheduledId } })).maintenanceEnabled, false)
  assert.equal((await prisma.host.findUniqueOrThrow({ where: { id: manualId } })).maintenanceEnabled, true, 'scheduler must not exit manual maintenance')

  console.log('windows-weekly-maintenance-ok')
} finally {
  await cleanup()
  await prisma.$disconnect()
}
