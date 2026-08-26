import { evaluateNetworkProbeRulesOnce } from '../data/networkProbes'
import { registerPlatformTask, trackPlatformTaskRun } from './platformRuntime'

let started = false
let running = false
export function startNetworkProbeScheduler() {
  if (started) return
  started = true
  const intervalMs = Math.max(10000, Number(process.env.NETWORK_PROBE_SCHEDULER_INTERVAL_MS || 30000))
  registerPlatformTask({ key: 'network-probe', name: '通用网络探测', category: 'monitor', intervalMs })
  const tick = async () => {
    if (running) return
    running = true
    try { await trackPlatformTaskRun('network-probe', evaluateNetworkProbeRulesOnce) }
    catch (error) { console.error('Network probe scheduler failed', error) }
    finally { running = false }
  }
  setInterval(tick, intervalMs)
  void tick()
}
