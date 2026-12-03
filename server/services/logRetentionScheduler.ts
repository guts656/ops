import { cleanupOldAppLogs } from '../data/logs'
import { registerPlatformTask, trackPlatformTaskRun } from './platformRuntime.ts'

let started = false
let running = false

export async function runLogRetentionCleanupOnce() {
  return cleanupOldAppLogs()
}

export function startLogRetentionScheduler() {
  if (started) return
  started = true
  const configuredIntervalMs = Number(process.env.LOG_RETENTION_CLEANUP_INTERVAL_MS || 5 * 60 * 1000)
  const intervalMs = Number.isFinite(configuredIntervalMs) ? Math.max(60_000, configuredIntervalMs) : 5 * 60 * 1000
  registerPlatformTask({ key: 'log-retention', name: '日志保留清理', category: 'maintenance', intervalMs })

  async function tick() {
    if (running) return
    running = true
    try {
      const result = await trackPlatformTaskRun('log-retention', runLogRetentionCleanupOnce)
      if (result?.count || result?.metrics || result?.alerts) console.log('数据保留清理完成', result)
    } catch (error) {
      console.error('日志保留清理任务失败', error)
    } finally {
      running = false
    }
  }

  setInterval(() => void tick(), intervalMs)
  void tick()
}
