import { Router } from 'express'
import { z } from 'zod'
import { PERMISSIONS } from '../config/permissions'
import { getObservedService, listObservedServices } from '../data/serviceOverview'
import { authenticate } from '../middleware/authenticate'
import { requirePermission } from '../middleware/requirePermission'
import type { AuthRequest } from '../types/auth'

const router = Router()
router.use(authenticate, requirePermission(PERMISSIONS.HOSTS_VIEW))

router.get('/', async (_req, res, next) => {
  try {
    res.json({ data: await listObservedServices() })
  } catch (error) {
    next(error)
  }
})

router.get('/:kind/:id', async (req: AuthRequest, res, next) => {
  try {
    const { kind, id } = z.object({ kind: z.enum(['service', 'container']), id: z.string().min(1).max(2048) }).parse(req.params)
    const permissions = req.user!.permissions
    const data = await getObservedService(kind, id, {
      logs: permissions.includes(PERMISSIONS.LOGS_VIEW),
      alerts: permissions.includes(PERMISSIONS.ALERTS_VIEW),
      topology: permissions.includes(PERMISSIONS.TOPOLOGY_VIEW),
      changes: permissions.includes(PERMISSIONS.BATCH_VIEW),
    })
    if (!data) return res.status(404).json({ message: '服务实例不存在或已退出采集，请从服务列表重新打开' })
    res.json({ data })
  } catch (error) {
    next(error)
  }
})

export default router
