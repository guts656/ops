import { Router } from 'express'
import { z } from 'zod'
import { PERMISSIONS } from '../config/permissions'
import { listInspectionRuns, listInspectionTemplates, runInspection, updateInspectionSchedule } from '../data/inspections'
import { authenticate } from '../middleware/authenticate'
import { requirePermission } from '../middleware/requirePermission'
import type { AuthRequest } from '../types/auth'

const router = Router()
router.use(authenticate)
router.use(requirePermission(PERMISSIONS.INSPECTION_VIEW))

router.get('/templates', async (_req, res, next) => {
  try { res.json({ data: await listInspectionTemplates() }) } catch (error) { next(error) }
})

router.get('/runs', async (req, res, next) => {
  try { res.json({ data: await listInspectionRuns(Number(req.query.limit) || 30) }) } catch (error) { next(error) }
})

router.put('/templates/:id/schedule', requirePermission(PERMISSIONS.SETTINGS_MANAGE), async (req, res, next) => {
  try {
    await updateInspectionSchedule(String(req.params.id), req.body)
    res.json({ data: { saved: true } })
  } catch (error) { next(error) }
})

router.post('/runs', async (req: AuthRequest, res, next) => {
  try {
    const input = z.object({ templateId: z.string().min(1) }).parse(req.body)
    res.json({ data: await runInspection(input.templateId, req.user!.displayName) })
  } catch (error) { next(error) }
})

export default router
