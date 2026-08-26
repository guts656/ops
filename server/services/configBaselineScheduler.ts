import { evaluateDueConfigBaselinesOnce } from '../data/configBaselines'
import { registerPlatformTask, trackPlatformTaskRun } from './platformRuntime'

let started = false
let running = false

export function startConfigBaselineScheduler() {
  if (started) return
  started = true
  const intervalMs = Math.max(15000, Number(process.env.CONFIG_BASELINE_SCHEDULER_INTERVAL_MS || 30000))
  registerPlatformTask({ key: 'config-baseline', name: '配置基线检查', category: 'monitor', intervalMs })
  const tick = async () => {
    if (running) return
    running = true
    try { await trackPlatformTaskRun('config-baseline', evaluateDueConfigBaselinesOnce) }
    catch (error) { console.error('Config baseline scheduler failed', error) }
    finally { running = false }
  }
  setInterval(tick, intervalMs)
  void tick()
}
