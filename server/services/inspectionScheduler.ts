import { prisma } from '../db/prisma'
import { runInspection } from '../data/inspections'
import { registerPlatformTask, trackPlatformTaskRun } from './platformRuntime'

let started = false
let running = false

export async function runInspectionSchedulerOnce(now = new Date()) {
  const due = await prisma.inspectionTemplate.findMany({ where: { enabled: true, scheduleEnabled: true, nextRunAt: { lte: now } }, orderBy: { nextRunAt: 'asc' } })
  const errors: string[] = []
  for (const template of due) {
    try { await runInspection(template.id, '系统定时巡检', 'scheduled') }
    catch (error) {
      errors.push(`${template.name || template.id}：${error instanceof Error ? error.message : String(error)}`)
      console.error('Scheduled inspection failed:', template.id, error)
    }
  }
  if (errors.length) throw new Error(errors.join('；'))
}

export function startInspectionScheduler() {
  if (started) return
  started = true
  registerPlatformTask({ key: 'inspection-scheduler', name: '每日巡检调度', category: 'monitor', intervalMs: 30_000 })
  const tick = async () => {
    if (running) return
    running = true
    // Each template already acquires its own distributed lock. Do not hold a second pool connection.
    try { await trackPlatformTaskRun('inspection-scheduler', runInspectionSchedulerOnce, { distributed: false }) }
    catch (error) { console.error('Inspection scheduler failed:', error) }
    finally { running = false }
  }
  setInterval(() => void tick(), 30_000)
  void tick()
}
