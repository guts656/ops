import { recoverStaleWindowsBatchJobs } from '../data/batchJobs'

export function startBatchJobWatchdog(check = recoverStaleWindowsBatchJobs, intervalMs = 30_000) {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      await check()
    } catch (error) {
      console.error('Batch job timeout recovery failed:', error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), intervalMs)
  timer.unref()
  void tick()
  return () => clearInterval(timer)
}
