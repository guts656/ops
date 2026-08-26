import { evaluateCgiMonitorRulesOnce } from '../data/cgiMonitorRules'
import { registerPlatformTask, trackPlatformTaskRun } from './platformRuntime.ts'

let started = false
let running = false

export function startCgiMonitorEvaluator() {
  if (started) return
  started = true
  const intervalMs = Number(process.env.CGI_MONITOR_EVALUATOR_INTERVAL_MS || 30000)
  registerPlatformTask({ key: 'cgi-monitor', name: 'CGI/HTTP 监控评估', category: 'monitor', intervalMs })
  const tick = async () => {
    if (running) return
    running = true
    try {
      await trackPlatformTaskRun('cgi-monitor', evaluateCgiMonitorRulesOnce)
    } catch (error) {
      console.error('CGI monitor evaluator failed', error)
    } finally {
      running = false
    }
  }
  setInterval(tick, intervalMs)
  void tick()
}
