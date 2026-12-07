import { createNotification } from './notificationService'
import { sendMonitorNotifications } from './outboundNotificationService'
import { shouldNotifyInspection } from '../utils/inspectionSchedule'
import { getOutboundNotificationSettings } from '../data/settings'

export async function notifyInspection(run: { id: string; templateName: string; status: string; summary: string; items: Array<{ name: string; status: string; detail: string }> }) {
  const title = `定时巡检需关注：${run.templateName}`
  const content = [title, run.summary, ...run.items.filter((item) => shouldNotifyInspection(item.status)).map((item) => `${item.name}：${item.detail}`)].join('\n')
  const results: string[] = []
  try {
    const settings = await getOutboundNotificationSettings()
    if (settings.inApp.enabled) {
      await createNotification({ type: 'system', level: run.status === 'failed' ? 'error' : 'warning', title, content, entityType: 'inspection_run', entityId: run.id })
      results.push('站内通知已发送')
    } else results.push('站内通知未启用')
  } catch (error) { results.push(`站内通知失败：${error instanceof Error ? error.message : String(error)}`) }
  try {
    const outbound = await sendMonitorNotifications({ content, context: { eventType: 'inspection', entityType: 'inspection_run', entityId: run.id } })
    results.push(...(outbound.length ? outbound : ['未启用外部通知渠道']))
  } catch (error) { results.push(`外部通知失败：${error instanceof Error ? error.message : String(error)}`) }
  return results
}
