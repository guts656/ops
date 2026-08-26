import { Router } from 'express'
import { z } from 'zod'
import { PERMISSIONS } from '../config/permissions'
import { createNetworkProbeRule, deleteNetworkProbeRule, evaluateNetworkProbeRule, listNetworkProbeHistories, listNetworkProbeRules, updateNetworkProbeRule } from '../data/networkProbes'
import { authenticate } from '../middleware/authenticate'
import { requirePermission } from '../middleware/requirePermission'

const schema = z.object({
  name: z.string().min(1).max(100), description: z.string().max(500).optional(), enabled: z.boolean().optional(), type: z.enum(['ping', 'tcp', 'dns', 'http']), target: z.string().min(1).max(500).optional(),
  port: z.coerce.number().int().min(1).max(65535).nullable().optional(), url: z.string().max(2000).nullable().optional(), method: z.enum(['GET', 'HEAD']).optional(), keyword: z.string().max(500).optional(),
  expectedStatus: z.coerce.number().int().min(100).max(599).nullable().optional(), expectedAddress: z.string().max(255).nullable().optional(), sourceHostId: z.string().nullable().optional(),
  timeoutMs: z.coerce.number().int().min(500).max(120000).optional(), intervalSeconds: z.coerce.number().int().min(10).max(86400).optional(), failureThreshold: z.coerce.number().int().min(1).max(100).optional(), cooldownMinutes: z.coerce.number().int().min(1).max(10080).optional(),
  alertLevel: z.enum(['紧急', '严重', '警告', '提示']).optional(),
}).superRefine((value, ctx) => {
  if (value.type !== 'http' && !value.target) ctx.addIssue({ code: 'custom', path: ['target'], message: '请填写目标主机或域名' })
  if (value.type === 'tcp' && !value.port) ctx.addIssue({ code: 'custom', path: ['port'], message: '请填写 TCP 端口' })
  if (value.type === 'http' && !value.url) ctx.addIssue({ code: 'custom', path: ['url'], message: '请填写 URL' })
})
function id(value: string | string[]) { return Array.isArray(value) ? value[0] : value }
const router = Router()
router.use(authenticate)
router.get('/', requirePermission(PERMISSIONS.INSPECTION_VIEW), async (_req, res, next) => { try { res.json({ data: await listNetworkProbeRules() }) } catch (error) { next(error) } })
router.get('/histories', requirePermission(PERMISSIONS.INSPECTION_VIEW), async (req, res, next) => { try { res.json({ data: await listNetworkProbeHistories(typeof req.query.ruleId === 'string' ? req.query.ruleId : undefined) }) } catch (error) { next(error) } })
router.post('/', requirePermission(PERMISSIONS.LOGS_MANAGE), async (req, res, next) => { try { res.json({ data: await createNetworkProbeRule(schema.parse(req.body)) }) } catch (error) { next(error) } })
router.put('/:id', requirePermission(PERMISSIONS.LOGS_MANAGE), async (req, res, next) => { try { res.json({ data: await updateNetworkProbeRule(id(req.params.id), schema.parse(req.body)) }) } catch (error) { next(error) } })
router.delete('/:id', requirePermission(PERMISSIONS.LOGS_MANAGE), async (req, res, next) => { try { await deleteNetworkProbeRule(id(req.params.id)); res.json({ success: true }) } catch (error) { next(error) } })
router.post('/:id/evaluate', requirePermission(PERMISSIONS.LOGS_MANAGE), async (req, res, next) => { try { res.json({ data: await evaluateNetworkProbeRule(id(req.params.id), { force: true }) }) } catch (error) { next(error) } })
export default router
