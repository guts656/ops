import { prisma } from '../db/prisma'
import { runInspection } from '../data/inspections'

let started = false
let running = false

export async function runInspectionSchedulerOnce(now = new Date()) {
  const due = await prisma.inspectionTemplate.findMany({ where: { enabled: true, scheduleEnabled: true, nextRunAt: { lte: now } }, orderBy: { nextRunAt: 'asc' } })
  for (const template of due) {
    try { await runInspection(template.id, '系统定时巡检', 'scheduled') }
    catch (error) { console.error('Scheduled inspection failed:', template.id, error) }
  }
}

export function startInspectionScheduler() {
  if (started) return
  started = true
  const tick = async () => {
    if (running) return
    running = true
    try { await runInspectionSchedulerOnce() }
    catch (error) { console.error('Inspection scheduler failed:', error) }
    finally { running = false }
  }
  setInterval(() => void tick(), 30_000)
  void tick()
}
