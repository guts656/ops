import assert from 'node:assert/strict'

process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/test'
const { buildProtectionHost } = await import('../server/services/protectionStatus.ts')

const now = new Date('2026-11-30T06:00:00.000Z')
const host = {
  id: 'host-1', hostname: 'linux-1', ip: '10.0.0.1', os: 'Linux', group: 'production',
  status: '在线', agentStatus: '正常', maintenanceEnabled: false, maintenanceUntil: null,
}
const noReport = buildProtectionHost(host, undefined, [], now)
assert.equal(noReport.signals[0].state, 'pending')
assert.equal(noReport.signals[1].state, 'pending')
assert.equal(noReport.state, 'partial')

const freshReport = {
  hostId: host.id,
  sampledAt: new Date('2026-11-30T05:45:00.000Z'),
  signals: [
    { key: 'firewall', state: 'healthy', summary: 'UFW 已启用', source: 'ufw status' },
    { key: 'antivirus', state: 'warning', summary: '最近扫描超过 8 天' },
    { key: 'backup', state: 'unconfigured', summary: '未检测到 vzdump' },
  ],
}
const fresh = buildProtectionHost(host, freshReport, [], now)
assert.equal(fresh.signals[0].state, 'healthy')
assert.equal(fresh.signals[0].summary, 'UFW 已启用')
assert.equal(fresh.signals[1].state, 'warning')
assert.equal(fresh.signals[2].state, 'unconfigured')
assert.equal(fresh.state, 'attention')

const changed = buildProtectionHost(host, freshReport, [], now, { firewall: true, antivirus: false, backup: true, updatedAt: now })
assert.equal(changed.signals[0].state, 'pending')
assert.equal(changed.signals[1].state, 'unconfigured')
assert.equal(changed.config.antivirus, false)

const stale = buildProtectionHost(host, { ...freshReport, sampledAt: new Date('2026-11-30T03:00:00.000Z') }, [], now)
assert.equal(stale.signals[0].state, 'stale')
assert.equal(stale.state, 'attention')
assert.equal(stale.signals[2].state, 'unconfigured')

const infected = buildProtectionHost(host, { ...freshReport, signals: [
  { key: 'firewall', state: 'healthy', summary: 'UFW 已启用' },
  { key: 'antivirus', state: 'error', summary: '扫描发现 1 个感染文件' },
] }, [], now)
assert.equal(infected.signals[1].state, 'error')
assert.equal(infected.signals[2].state, 'pending')

const drift = buildProtectionHost(host, undefined, [{
  hostId: host.id, name: 'ssh-config', intervalMinutes: 60, lastCheckedAt: now,
  lastStatus: 'drift', lastError: null,
}], now)
assert.equal(drift.signals[3].state, 'error')
assert.equal(drift.state, 'attention')

console.log('protection-status-ok')
