import { Router } from 'express'
import { z } from 'zod'
import { PERMISSIONS } from '../config/permissions'
import { queryCapacityPlanning } from '../data/capacityPlanning'
import { authenticate } from '../middleware/authenticate'
import { requirePermission } from '../middleware/requirePermission'

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().trim().max(100).optional(),
  group: z.string().trim().max(100).optional(),
  risk: z.enum(['critical', 'warning', 'normal', 'unknown']).optional(),
})

const router = Router()
router.use(authenticate)
router.get('/', requirePermission(PERMISSIONS.HOSTS_VIEW), async (req, res, next) => {
  try { res.json(await queryCapacityPlanning(querySchema.parse(req.query))) }
  catch (error) { next(error) }
})

export default router
