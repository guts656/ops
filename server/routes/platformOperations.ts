import { Router } from 'express'
import { z } from 'zod'
import { PERMISSIONS } from '../config/permissions.ts'
import { getAgentFleet, getPlatformOperationsOverview, listNotificationDeliveries } from '../data/platformOperations.ts'
import { authenticate } from '../middleware/authenticate.ts'
import { requirePermission } from '../middleware/requirePermission.ts'
import { getOperationsFollowups } from '../data/operationsFollowups'
import type { AuthRequest } from '../types/auth'
import { getMonitoringCoverage } from '../data/monitoringCoverage'

const pageSchema = {
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
}

const deliveryQuerySchema = z.object({
  ...pageSchema,
  channel: z.string().trim().max(30).optional(),
  status: z.enum(['success', 'failed', 'skipped']).optional(),
  eventType: z.string().trim().max(50).optional(),
  keyword: z.string().trim().max(200).optional(),
  hours: z.coerce.number().int().min(1).max(24 * 90).optional(),
})

const agentQuerySchema = z.object({
  ...pageSchema,
  keyword: z.string().trim().max(200).optional(),
  os: z.enum(['Linux', 'Windows']).optional(),
  status: z.enum(['current', 'updateable', 'updating', 'offline', 'manual', 'unmanaged']).optional(),
  version: z.string().trim().max(50).optional(),
})

const router = Router()
router.use(authenticate)

router.get('/monitoring-coverage', requirePermission(PERMISSIONS.SETTINGS_VIEW), requirePermission(PERMISSIONS.HOSTS_VIEW), requirePermission(PERMISSIONS.LOGS_VIEW), async (_req, res, next) => {
  try { res.json({ data: await getMonitoringCoverage() }) } catch (error) { next(error) }
})

router.get('/followups', requirePermission(PERMISSIONS.SETTINGS_VIEW), async (req: AuthRequest, res, next) => {
  try {
    const permissions = req.user!.permissions
    res.json({ data: await getOperationsFollowups({ inspection: permissions.includes(PERMISSIONS.INSPECTION_VIEW), batch: permissions.includes(PERMISSIONS.BATCH_VIEW) }) })
  } catch (error) { next(error) }
})

router.get('/overview', requirePermission(PERMISSIONS.SETTINGS_VIEW), async (_req, res, next) => {
  try {
    res.json({ data: await getPlatformOperationsOverview() })
  } catch (error) {
    next(error)
  }
})

router.get('/notification-deliveries', requirePermission(PERMISSIONS.NOTIFICATIONS_VIEW), async (req, res, next) => {
  try {
    res.json({ data: await listNotificationDeliveries(deliveryQuerySchema.parse(req.query)) })
  } catch (error) {
    next(error)
  }
})

router.get('/agent-fleet', requirePermission(PERMISSIONS.HOSTS_VIEW), async (req, res, next) => {
  try {
    res.json({ data: await getAgentFleet(agentQuerySchema.parse(req.query)) })
  } catch (error) {
    next(error)
  }
})

export default router
