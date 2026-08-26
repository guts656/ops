import { Router } from 'express'
import { z } from 'zod'
import { createConfiguredProvider } from '../ai/provider'
import { runAiConversation } from '../ai/orchestrator'
import { createReadToolRegistry } from '../ai/tools/readTools'
import { PERMISSIONS } from '../config/permissions'
import { appendAiMessage, archiveAiSession, createAiSession, createAiToolCall, finishAiToolCall, getAiSession, listAiMessages, listAiSessions, listAiToolCalls, updateAiSessionTitle } from '../data/ai'
import { authenticate } from '../middleware/authenticate'
import { requirePermission } from '../middleware/requirePermission'
import { requestTraceId } from '../middleware/trace'
import type { AuthRequest } from '../types/auth'

const createSessionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  contextType: z.string().trim().max(50).optional(),
  contextId: z.string().trim().max(200).optional(),
})
const sendMessageSchema = z.object({ content: z.string().trim().min(1).max(12_000), retryLastMessage: z.boolean().optional().default(false) })
const queryBooleanSchema = z.union([z.boolean(), z.enum(['true', 'false'])]).transform((value) => value === true || value === 'true')
const listSchema = z.object({ includeArchived: queryBooleanSchema.optional().default(false) })
const router = Router()

function boundedInteger(value: string | undefined, fallback: number, minimum: number, maximum: number) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(minimum, Math.min(maximum, Math.trunc(parsed)))
}

router.use(authenticate)
router.use(requirePermission(PERMISSIONS.AI_VIEW))

router.post('/sessions', async (req: AuthRequest, res, next) => {
  try {
    const input = createSessionSchema.parse(req.body)
    const provider = createConfiguredProvider()
    const session = await createAiSession({ userId: req.user!.id, title: input.title || '新会话', provider: provider.name, model: provider.model, contextType: input.contextType, contextId: input.contextId })
    res.status(201).json({ code: 0, message: 'success', data: session })
  } catch (error) {
    next(error)
  }
})

router.get('/sessions', async (req: AuthRequest, res, next) => {
  try {
    res.json({ code: 0, message: 'success', data: await listAiSessions(req.user!.id, listSchema.parse(req.query).includeArchived) })
  } catch (error) {
    next(error)
  }
})

router.get('/sessions/:id', async (req: AuthRequest, res, next) => {
  try {
    const session = await getAiSession(req.user!.id, req.params.id)
    if (!session) return res.status(404).json({ code: 404, message: 'AI 会话不存在' })
    return res.json({ code: 0, message: 'success', data: session })
  } catch (error) {
    next(error)
  }
})

router.get('/sessions/:id/messages', async (req: AuthRequest, res, next) => {
  try {
    const messages = await listAiMessages(req.user!.id, req.params.id)
    if (!messages) return res.status(404).json({ code: 404, message: 'AI 会话不存在' })
    return res.json({ code: 0, message: 'success', data: messages })
  } catch (error) {
    next(error)
  }
})

router.post('/sessions/:id/messages', async (req: AuthRequest, res, next) => {
  try {
    const input = sendMessageSchema.parse(req.body)
    const session = await getAiSession(req.user!.id, req.params.id)
    if (!session || session.status !== 'active') return res.status(404).json({ code: 404, message: 'AI 会话不存在或已归档' })
    const history = await listAiMessages(req.user!.id, session.id)
    if (!history) return res.status(404).json({ code: 404, message: 'AI 会话不存在' })
    const lastMessage = history.at(-1)
    const canRetry = input.retryLastMessage && lastMessage?.role === 'user' && lastMessage.content === input.content
    const userMessage = canRetry ? lastMessage : await appendAiMessage(session.id, { role: 'user', content: input.content })
    if (session.title === '新会话') await updateAiSessionTitle(session.id, input.content.slice(0, 40))

    const provider = createConfiguredProvider()
    const result = await runAiConversation({
      provider,
      registry: createReadToolRegistry(),
      maxToolRounds: boundedInteger(process.env.AI_MAX_TOOL_ROUNDS, 6, 1, 10),
      maxToolResultChars: boundedInteger(process.env.AI_MAX_TOOL_RESULT_CHARS, 32_000, 1_000, 128_000),
      onToolStart: async (event) => (await createAiToolCall({ sessionId: session.id, messageId: userMessage.id, traceId: requestTraceId(req), ...event })).id,
      onToolFinish: async (id, event) => {
        if (id) await finishAiToolCall(id, { status: event.status, durationMs: event.durationMs, result: event.result, error: event.error })
      },
    }, [...history.slice(-40).map((message) => ({ role: message.role as 'user' | 'assistant', content: message.content })), ...(canRetry ? [] : [{ role: 'user' as const, content: input.content }])], {
      userId: req.user!.id,
      permissions: req.user!.permissions,
      traceId: requestTraceId(req),
    })
    const assistantMessage = await appendAiMessage(session.id, { role: 'assistant', content: result.content, promptTokens: result.usage?.promptTokens, completionTokens: result.usage?.completionTokens })
    const toolCalls = await listAiToolCalls(req.user!.id, session.id)
    return res.json({ code: 0, message: 'success', data: { message: assistantMessage, toolCalls: toolCalls?.filter((call) => call.messageId === userMessage.id) ?? [] } })
  } catch (error) {
    next(error)
  }
})

router.post('/sessions/:id/archive', async (req: AuthRequest, res, next) => {
  try {
    const session = await archiveAiSession(req.user!.id, req.params.id)
    if (!session) return res.status(404).json({ code: 404, message: 'AI 会话不存在' })
    return res.json({ code: 0, message: 'success', data: session })
  } catch (error) {
    next(error)
  }
})

router.get('/sessions/:id/tool-calls', async (req: AuthRequest, res, next) => {
  try {
    const calls = await listAiToolCalls(req.user!.id, req.params.id)
    if (!calls) return res.status(404).json({ code: 404, message: 'AI 会话不存在' })
    return res.json({ code: 0, message: 'success', data: calls })
  } catch (error) {
    next(error)
  }
})

export default router
