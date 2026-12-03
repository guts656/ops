import { Router } from 'express'
import { z } from 'zod'
import { PERMISSIONS } from '../config/permissions'
import { getExternalChange, resolvePlaneChange } from '../data/externalChanges'
import { authenticate } from '../middleware/authenticate'
import { requireAnyPermission, requirePermission } from '../middleware/requirePermission'
import { getPlaneCollectionRule, getPlaneCollectionStatus, listPlaneCollectionItems, savePlaneCollectionRule, triggerPlaneCollectionSync } from '../services/planeCollection.ts'
import { listPlaneMembers } from '../services/planeClient.ts'

const router = Router()
router.use(authenticate)
router.use('/collection', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next() })

const collectionRuleSchema = z.object({
  memberIds: z.array(z.uuid()).max(100),
  matchAssignee: z.boolean(),
  matchMentions: z.boolean(),
}).refine((value) => !value.memberIds.length || value.matchAssignee || value.matchMentions, '请选择至少一种匹配方式')

router.get('/collection/members', requirePermission(PERMISSIONS.BATCH_VIEW), async (_req, res, next) => {
  try { res.json({ data: await listPlaneMembers() }) } catch (error) { next(error) }
})

router.get('/collection/rule', requirePermission(PERMISSIONS.BATCH_VIEW), async (_req, res, next) => {
  try { res.json({ data: await getPlaneCollectionRule() }) } catch (error) { next(error) }
})

router.put('/collection/rule', requirePermission(PERMISSIONS.BATCH_EXECUTE), async (req, res, next) => {
  try { res.json({ data: await savePlaneCollectionRule(collectionRuleSchema.parse(req.body)) }) } catch (error) { next(error) }
})

router.get('/collection/status', requirePermission(PERMISSIONS.BATCH_VIEW), async (_req, res, next) => {
  try { res.json({ data: await getPlaneCollectionStatus() }) } catch (error) { next(error) }
})

router.get('/collection/items', requirePermission(PERMISSIONS.BATCH_VIEW), async (_req, res, next) => {
  try { res.json({ data: await listPlaneCollectionItems() }) } catch (error) { next(error) }
})

router.post('/collection/sync', requirePermission(PERMISSIONS.BATCH_EXECUTE), (_req, res) => {
  res.status(202).json({ data: { started: triggerPlaneCollectionSync() } })
})

router.get('/plane/:identifier', requireAnyPermission(PERMISSIONS.BATCH_VIEW, PERMISSIONS.HOSTS_VIEW, PERMISSIONS.SELF_HEALING_VIEW), async (req, res, next) => {
  try {
    const identifier = z.string().trim().min(3).max(80).parse(req.params.identifier)
    res.json({ data: await resolvePlaneChange(identifier) })
  } catch (error) {
    next(error)
  }
})

router.get('/:id', requireAnyPermission(PERMISSIONS.BATCH_VIEW, PERMISSIONS.HOSTS_VIEW, PERMISSIONS.SELF_HEALING_VIEW), async (req, res, next) => {
  try {
    const change = await getExternalChange(String(req.params.id))
    if (!change) return res.status(404).json({ message: '外部变更单不存在' })
    res.json({ data: change })
  } catch (error) {
    next(error)
  }
})

export default router
