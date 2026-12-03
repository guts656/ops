import { Router } from 'express'
import { z } from 'zod'
import { PERMISSIONS } from '../config/permissions'
import { createConfigBaseline, deleteConfigBaseline, listConfigBaselineChecks, listConfigBaselines, startConfigBaselineCheck, updateConfigBaseline } from '../data/configBaselines'
import { authenticate } from '../middleware/authenticate'
import { requirePermission } from '../middleware/requirePermission'
import type { AuthRequest } from '../types/auth'

const inputSchema = z.object({
  name: z.string().min(1).max(100), description: z.string().max(500).optional(), enabled: z.boolean().optional(), hostId: z.string().min(1).optional(), hostIds: z.array(z.string().min(1)).max(500).optional(), hostGroup: z.string().trim().max(100).optional(),
  targetDirectory: z.string().min(1).max(500), fileName: z.string().min(1).max(255), expectedMd5: z.string().regex(/^[a-fA-F0-9]{32}$/).optional(), expectedContentBase64: z.string().optional(),
  maxFileSize: z.coerce.number().int().positive().max(5 * 1024 * 1024).optional(), intervalMinutes: z.coerce.number().int().min(1).max(10080).optional(), cooldownMinutes: z.coerce.number().int().min(1).max(10080).optional(),
  alertLevel: z.enum(['紧急', '严重', '警告', '提示']).optional(),
}).refine((value) => Boolean(value.hostId || value.hostIds?.length || value.hostGroup), { message: '请选择至少一台主机或主机组', path: ['hostIds'] })
  .refine((value) => !(value.hostIds?.length && value.hostGroup), { message: '主机和主机组只能选择一种范围', path: ['hostIds'] })
  .refine((value) => Boolean(value.expectedMd5 || value.expectedContentBase64 !== undefined), { message: '请填写 MD5 或上传基线文件', path: ['expectedMd5'] })

function id(value: string | string[]) { return Array.isArray(value) ? value[0] : value }
const router = Router()
router.use(authenticate)

router.get('/', requirePermission(PERMISSIONS.INSPECTION_VIEW), async (_req, res, next) => { try { res.json({ data: await listConfigBaselines() }) } catch (error) { next(error) } })
router.get('/checks', requirePermission(PERMISSIONS.INSPECTION_VIEW), async (req, res, next) => { try { res.json({ data: await listConfigBaselineChecks(typeof req.query.baselineId === 'string' ? req.query.baselineId : undefined) }) } catch (error) { next(error) } })
router.post('/', requirePermission(PERMISSIONS.BATCH_EXECUTE), async (req: AuthRequest, res, next) => { try { res.json({ data: await createConfigBaseline(inputSchema.parse(req.body), req.user!.displayName) }) } catch (error) { next(error) } })
router.put('/:id', requirePermission(PERMISSIONS.BATCH_EXECUTE), async (req, res, next) => { try { res.json({ data: await updateConfigBaseline(id(req.params.id), inputSchema.parse(req.body)) }) } catch (error) { next(error) } })
router.delete('/:id', requirePermission(PERMISSIONS.BATCH_EXECUTE), async (req, res, next) => { try { await deleteConfigBaseline(id(req.params.id)); res.json({ success: true }) } catch (error) { next(error) } })
router.post('/:id/check', requirePermission(PERMISSIONS.BATCH_EXECUTE), async (req: AuthRequest, res, next) => { try { res.json({ data: await startConfigBaselineCheck(id(req.params.id), req.user!.displayName) }) } catch (error) { next(error) } })

export default router
