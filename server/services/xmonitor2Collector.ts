import type { Prisma } from '../../src/generated/prisma/client'
import { prisma } from '../db/prisma'
import { resolveAlert } from '../data/alerts'
import { ingestAlert, toAlertItem } from './alertIngestionService'
import { emitAlertEvent } from './realtime'
import { activeXMonitorChecks, xmonitorAlertText, type XMonitorCheck, type XMonitorMachine, type XMonitorStatus } from './xmonitor2Policy'

const baseUrl = (process.env.XMONITOR2_BASE_URL || '').replace(/\/+$/, '')
const username = process.env.XMONITOR2_USERNAME || ''
const password = process.env.XMONITOR2_PASSWORD || ''
const configuredInterval = Number(process.env.XMONITOR2_POLL_INTERVAL_SECONDS || 60)
const intervalMs = Number.isFinite(configuredInterval) && configuredInterval > 0 ? Math.max(30_000, configuredInterval * 1000) : 60_000
let cookie = ''
let timer: NodeJS.Timeout | undefined
let running = false

function endpoint(path: string) { return `${baseUrl}/server/${path}` }

async function request(path: string, init: RequestInit = {}) {
  const response = await fetch(endpoint(path), { ...init, headers: { ...init.headers, ...(cookie ? { Cookie: cookie } : {}) }, signal: AbortSignal.timeout(15_000), redirect: 'manual' })
  const cookies = response.headers.getSetCookie().map((value) => value.split(';', 1)[0])
  if (cookies.length) {
    const jar = new Map(cookie.split('; ').filter(Boolean).map((item) => [item.split('=', 1)[0], item]))
    for (const item of cookies) jar.set(item.split('=', 1)[0], item)
    cookie = [...jar.values()].join('; ')
  }
  return response
}

async function login() {
  const loginPage = await fetch(`${baseUrl}/client/index.jsp`, { signal: AbortSignal.timeout(15_000) })
  cookie = loginPage.headers.getSetCookie().map((value) => value.split(';', 1)[0]).join('; ')
  const body = new URLSearchParams({ oid: username, pwd: password })
  const response = await request('operator_login.jsp', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
  if (response.status >= 400) throw new Error(`XMonitor2 login HTTP ${response.status}`)
}

async function fetchArray<T>(path: string): Promise<T[]> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!cookie) await login()
    const response = await request(path)
    if (response.ok) {
      const body = await response.text()
      try {
        const parsed: unknown = JSON.parse(body)
        if (Array.isArray(parsed)) return parsed as T[]
      } catch { /* Login pages are HTML even when HTTP status is 200. */ }
    }
    cookie = ''
  }
  throw new Error(`XMonitor2 ${path} did not return an authenticated JSON array`)
}

export async function probeXMonitor2() {
  if (!baseUrl || !username || !password) throw new Error('XMonitor2 credentials are not configured')
  if (!/^https?:\/\//.test(baseUrl)) throw new Error('XMONITOR2_BASE_URL must be an HTTP(S) URL')
  if (!cookie) await login()
  const machines = await fetchArray<XMonitorMachine>('get_machine.jsp')
  const checks = await fetchArray<XMonitorCheck>('get_config.jsp')
  const statuses = await fetchArray<XMonitorStatus>('get_status.jsp')
  return activeXMonitorChecks(machines, checks, statuses)
}

export async function collectXMonitor2() {
  if (!baseUrl || !username || !password) return { enabled: false, checked: 0, alerted: 0, resolved: 0 }
  const current = await probeXMonitor2()
  const history = await prisma.alert.findMany({ where: { source: 'XMonitor2' }, select: { id: true, fingerprint: true, status: true, title: true, content: true, metadata: true }, orderBy: { updatedAt: 'desc' } })
  const latestByFingerprint = new Map<string, typeof history[number]>()
  for (const item of history) if (!latestByFingerprint.has(item.fingerprint)) latestByFingerprint.set(item.fingerprint, item)
  let alerted = 0
  let resolved = 0
  for (const check of current) {
    const existing = latestByFingerprint.get(check.fingerprint)
    const metadata = existing?.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata) ? existing.metadata as Record<string, unknown> : {}
    const alertText = xmonitorAlertText({ ...check, observedAt: typeof metadata.observedAt === 'string' ? metadata.observedAt : check.observedAt })
    if (check.abnormal && (!existing || (existing.status === '已解决' && metadata.recoveredAfterResolve === true))) {
      const result = await ingestAlert({
        source: 'XMonitor2', level: '警告', service: check.host, title: alertText.title,
        content: alertText.content,
        fingerprint: check.fingerprint, outboundNotification: { channels: ['企业微信'] },
        metadata: { xmonitorMid: check.mid, xmonitorKey: check.key, checkType: check.type, trigger: check.trigger, observedAt: check.observedAt },
      })
      if (result.alert) alerted += 1
    } else if (check.abnormal && existing && existing.status !== '已解决' && (existing.title !== alertText.title || existing.content !== alertText.content)) {
      const updated = await prisma.alert.update({ where: { id: existing.id }, data: {
        title: alertText.title, content: alertText.content,
        metadata: { ...metadata, trigger: check.trigger } as Prisma.InputJsonValue,
      } })
      emitAlertEvent('alert:updated', toAlertItem(updated))
    } else if (!check.abnormal && existing && existing.status !== '已解决') {
      await prisma.alert.update({ where: { id: existing.id }, data: { metadata: { ...metadata, recoveredAfterResolve: true, recovery: { observedAt: check.observedAt, reason: 'xmonitor2_normal' } } as Prisma.InputJsonValue } })
      await resolveAlert(existing.id, 'XMonitor2')
      resolved += 1
    } else if (!check.abnormal && existing && metadata.recoveredAfterResolve !== true) {
      await prisma.alert.update({ where: { id: existing.id }, data: { metadata: { ...metadata, recoveredAfterResolve: true, recovery: { observedAt: check.observedAt, reason: 'xmonitor2_normal' } } as Prisma.InputJsonValue } })
    }
  }
  return { enabled: true, checked: current.length, alerted, resolved }
}

export function startXMonitor2Collector() {
  if (!baseUrl || !username || !password || process.env.XMONITOR2_ENABLED === 'false') return undefined
  if (timer) return timer
  const run = async () => {
    if (running) return
    running = true
    try { console.log('XMonitor2 collection:', await collectXMonitor2()) }
    catch (error) { console.error('XMonitor2 collection failed:', error) }
    finally { running = false }
  }
  timer = setInterval(run, intervalMs)
  timer.unref?.()
  void run()
  return timer
}
