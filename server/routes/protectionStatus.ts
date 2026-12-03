import { Router } from 'express'
import { z } from 'zod'
import { PERMISSIONS } from '../config/permissions.ts'
import { authenticate } from '../middleware/authenticate.ts'
import { requirePermission } from '../middleware/requirePermission.ts'
import { getProtectionStatuses, saveProtectionConfig } from '../services/protectionStatus.ts'

const router = Router()
router.use(authenticate)

router.get('/', requirePermission(PERMISSIONS.INSPECTION_VIEW), async (_req, res, next) => {
  try {
    res.json({ data: await getProtectionStatuses() })
  } catch (error) {
    next(error)
  }
})

router.put('/:hostId/config', requirePermission(PERMISSIONS.HOSTS_MANAGE), async (req, res, next) => {
  try {
    const config = z.object({ firewall: z.boolean(), antivirus: z.boolean(), backup: z.boolean() }).parse(req.body)
    res.json({ data: await saveProtectionConfig(String(req.params.hostId), config) })
  } catch (error) {
    next(error)
  }
})

export default router
