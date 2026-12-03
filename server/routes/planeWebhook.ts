import { createHmac, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { planeWebhookSecret } from '../config/env'
import { processPlaneWebhook } from '../data/externalChanges'

const router = Router()

function verifySignature(body: Buffer, signature: string | undefined) {
  if (!planeWebhookSecret || !signature) return false
  const expected = createHmac('sha256', planeWebhookSecret).update(body).digest('hex')
  const provided = Buffer.from(signature, 'utf8')
  const expectedBuffer = Buffer.from(expected, 'utf8')
  return provided.length === expectedBuffer.length && timingSafeEqual(provided, expectedBuffer)
}

router.post('/', async (req, res, next) => {
  try {
    const rawBody = Buffer.isBuffer((req as any).rawBody) ? (req as any).rawBody as Buffer : Buffer.from(JSON.stringify(req.body || {}))
    const signature = Array.isArray(req.headers['x-plane-signature']) ? req.headers['x-plane-signature'][0] : req.headers['x-plane-signature']
    if (!verifySignature(rawBody, signature?.toString())) return res.status(401).json({ message: 'Plane Webhook 签名无效' })
    const result = await processPlaneWebhook(req.body as Record<string, unknown>)
    res.json({ success: true, data: result })
  } catch (error) {
    next(error)
  }
})

export default router
