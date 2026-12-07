import { z } from 'zod'
import { startOfShanghaiDayUtc } from './time'

export const inspectionScheduleSchema = z.object({
  scheduleEnabled: z.boolean(),
  dailyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '每日时间应为 HH:mm'),
  notifyOnAbnormal: z.boolean(),
}).strict()

export function nextInspectionTime(dailyTime: string, now = new Date()) {
  const [hours, minutes] = dailyTime.split(':').map(Number)
  const today = startOfShanghaiDayUtc(now).getTime() + (hours * 60 + minutes) * 60_000
  return new Date(today > now.getTime() ? today : today + 24 * 60 * 60_000)
}

export function shouldNotifyInspection(status: string) {
  return ['failed', 'warning', 'no_data'].includes(status)
}
