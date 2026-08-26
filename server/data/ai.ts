import type { Prisma } from '../../src/generated/prisma/client'
import { sanitizeAiData } from '../ai/sanitize'
import { prisma } from '../db/prisma'

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(sanitizeAiData(value) ?? null)) as Prisma.InputJsonValue
}

export async function createAiSession(input: { userId: string; title: string; provider: string; model: string; contextType?: string; contextId?: string }) {
  return prisma.aiSession.create({ data: input })
}

export async function listAiSessions(userId: string, includeArchived = false) {
  return prisma.aiSession.findMany({
    where: { userId, status: includeArchived ? undefined : 'active' },
    orderBy: { updatedAt: 'desc' },
    take: 100,
    include: { messages: { orderBy: { sequence: 'desc' }, take: 1 } },
  })
}

export async function getAiSession(userId: string, id: string) {
  return prisma.aiSession.findFirst({ where: { id, userId } })
}

export async function listAiMessages(userId: string, sessionId: string) {
  const session = await getAiSession(userId, sessionId)
  if (!session) return undefined
  return prisma.aiMessage.findMany({ where: { sessionId }, orderBy: { sequence: 'asc' } })
}

export async function appendAiMessage(sessionId: string, data: { role: 'user' | 'assistant'; content: string; promptTokens?: number; completionTokens?: number }) {
  return prisma.$transaction(async (tx) => {
    const session = await tx.aiSession.update({ where: { id: sessionId }, data: { nextSequence: { increment: 1 } }, select: { nextSequence: true } })
    return tx.aiMessage.create({ data: { sessionId, sequence: session.nextSequence, ...data } })
  })
}

export async function updateAiSessionTitle(sessionId: string, title: string) {
  return prisma.aiSession.update({ where: { id: sessionId }, data: { title } })
}

export async function archiveAiSession(userId: string, id: string) {
  const session = await getAiSession(userId, id)
  if (!session) return undefined
  return prisma.aiSession.update({ where: { id }, data: { status: 'archived' } })
}

export async function createAiToolCall(input: { sessionId: string; messageId?: string; providerCallId: string; toolName: string; rawArguments: string; traceId?: string }) {
  let args: Prisma.InputJsonValue = {}
  if (input.rawArguments.length > 32_000) {
    args = toJsonValue({ truncated: true, originalChars: input.rawArguments.length, preview: input.rawArguments.slice(0, 31_000) })
  } else {
    try {
      args = toJsonValue(JSON.parse(input.rawArguments || '{}'))
    } catch {
      args = toJsonValue({ invalidJson: input.rawArguments })
    }
  }
  return prisma.aiToolCall.create({ data: { sessionId: input.sessionId, messageId: input.messageId, providerCallId: input.providerCallId, toolName: input.toolName, arguments: args, status: 'running', traceId: input.traceId } })
}

export async function finishAiToolCall(id: string, input: { status: 'success' | 'failed'; durationMs: number; result?: unknown; error?: string }) {
  const serializedResult = input.result === undefined ? undefined : JSON.stringify(input.result)
  const storedResult = serializedResult === undefined
    ? undefined
    : serializedResult.length <= 32_000
      ? toJsonValue(JSON.parse(serializedResult))
      : toJsonValue({ truncated: true, originalChars: serializedResult.length, preview: serializedResult.slice(0, 31_000) })
  return prisma.aiToolCall.update({
    where: { id },
    data: {
      status: input.status,
      durationMs: input.durationMs,
      result: storedResult,
      error: input.error,
      completedAt: new Date(),
    },
  })
}

export async function listAiToolCalls(userId: string, sessionId: string) {
  const session = await getAiSession(userId, sessionId)
  if (!session) return undefined
  return prisma.aiToolCall.findMany({ where: { sessionId }, orderBy: { startedAt: 'asc' } })
}
