import type { Permission } from '../config/permissions'

export type AiProviderMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  toolCallId?: string
  toolCalls?: AiProviderToolCall[]
}

export type AiProviderToolCall = {
  id: string
  name: string
  arguments: string
}

export type AiProviderTool = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export type AiProviderUsage = { promptTokens?: number; completionTokens?: number }

export type AiProviderResponse = {
  content: string | null
  toolCalls: AiProviderToolCall[]
  usage?: AiProviderUsage
}

export interface AiProvider {
  readonly name: string
  readonly model: string
  complete(messages: AiProviderMessage[], tools: AiProviderTool[], signal?: AbortSignal): Promise<AiProviderResponse>
}

export type AiToolContext = { userId: string; permissions: Permission[]; traceId?: string }
