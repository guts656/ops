import type { Prisma } from '../../src/generated/prisma/client'
import { prisma } from '../db/prisma.ts'
import { createNotification } from './notificationService.ts'
import { sendMonitorNotifications } from './outboundNotificationService.ts'
import { planeWorkItemUrl } from './planeClient.ts'
import { hasPurpleCardLabel, isDonePlaneChange, pendingPurpleCardChannels, PURPLE_CARD_CHANNELS } from './planePurpleCardPolicy.ts'
import { emitNotificationRefresh } from './realtime.ts'

const ENTITY_TYPE = 'planePurpleCard'
const EVENT_TYPE = 'plane_purple_card'

export async function notifyCollectedPurpleCards(
  associations: Array<Pick<Prisma.ChangeAssociationCreateManyInput, 'changeId' | 'metadata'>>,
  onProgress?: (completed: number, total: number) => void,
) {
  const ids = [...new Set(associations.filter((item) => hasPurpleCardLabel(item.metadata)).map((item) => item.changeId))]
  if (!ids.length) return

  const [changes, notifications, deliveries] = await Promise.all([
    prisma.externalChange.findMany({ where: { id: { in: ids } }, select: { id: true, externalKey: true, title: true, url: true, workspaceSlug: true, stateGroup: true, snapshot: true } }),
    prisma.notification.findMany({ where: { entityType: ENTITY_TYPE, entityId: { in: ids } }, select: { entityId: true } }),
    prisma.notificationDelivery.findMany({
      where: { eventType: EVENT_TYPE, entityType: ENTITY_TYPE, entityId: { in: ids }, channel: { in: [...PURPLE_CARD_CHANNELS] }, status: 'success', finalAttempt: true },
      select: { entityId: true, channel: true },
    }),
  ])
  const notified = new Set(notifications.map((item) => item.entityId))
  const delivered = new Map<string, Set<string>>()
  for (const item of deliveries) {
    if (!item.entityId) continue
    if (!delivered.has(item.entityId)) delivered.set(item.entityId, new Set())
    delivered.get(item.entityId)!.add(item.channel)
  }

  let completed = 0
  for (const change of changes) {
    const url = planeWorkItemUrl({ identifier: change.externalKey }, change.workspaceSlug) || change.url
    try {
      if (isDonePlaneChange(change.stateGroup, change.snapshot)) {
        const cleared = await prisma.notification.updateMany({ where: { entityType: ENTITY_TYPE, entityId: change.id, readAt: null }, data: { readAt: new Date() } })
        if (cleared.count) emitNotificationRefresh()
        continue
      }
      if (!notified.has(change.id)) {
        await createNotification({
          type: 'plane_purple_card',
          level: 'warning',
          title: `Plane 紫卡：${change.externalKey}`,
          content: change.title,
          entityType: ENTITY_TYPE,
          entityId: change.id,
          metadata: { externalKey: change.externalKey, url, label: '紫卡' },
        })
      }
      const channels = pendingPurpleCardChannels(delivered.get(change.id) || new Set())
      if (channels.length) {
        await sendMonitorNotifications({
          channels,
          content: `【Plane 紫卡】${change.externalKey} ${change.title}\n${url}`,
          context: { eventType: EVENT_TYPE, entityType: ENTITY_TYPE, entityId: change.id },
        })
      }
    } catch (error) {
      console.error(`Plane 紫卡提醒失败 ${change.externalKey}:`, error)
    } finally {
      onProgress?.(++completed, changes.length)
    }
  }
}
