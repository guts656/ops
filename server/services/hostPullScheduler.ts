import { runDueHostPullMetrics } from '../data/hosts.ts'
import { registerPlatformTask, trackPlatformTaskRun } from './platformRuntime.ts'

let started = false
let running = false

export function startHostPullScheduler() {
  if (started) return
  started = true
  const intervalMs = 30_000
  registerPlatformTask({ key: 'host-pull', name: '主机自动 Pull', category: 'collection', intervalMs })

  async function tick() {
    if (running) return
    running = true
    try {
      await trackPlatformTaskRun('host-pull', runDueHostPullMetrics)
    } catch (error) {
      console.error('SSH 自动 Pull 指标调度失败', error)
    } finally {
      running = false
    }
  }

  setInterval(() => void tick(), intervalMs)
  void tick()
}
