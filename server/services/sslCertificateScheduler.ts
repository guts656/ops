import { evaluateDueSslCertificateMonitorsOnce } from '../data/sslCertificateMonitors'
import { registerPlatformTask, trackPlatformTaskRun } from './platformRuntime.ts'

let started = false
let running = false

export function startSslCertificateScheduler() {
  if (started) return
  started = true
  const intervalMs = Math.max(10000, Number(process.env.SSL_CERTIFICATE_SCHEDULER_INTERVAL_MS || 60000))
  registerPlatformTask({ key: 'ssl-monitor', name: 'SSL 证书监控', category: 'monitor', intervalMs })
  const tick = async () => {
    if (running) return
    running = true
    try {
      await trackPlatformTaskRun('ssl-monitor', evaluateDueSslCertificateMonitorsOnce)
    } catch (error) {
      console.error('SSL certificate scheduler failed', error)
    } finally {
      running = false
    }
  }
  setInterval(tick, intervalMs)
  void tick()
}
