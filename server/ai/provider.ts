import type { AiProvider, AiProviderMessage, AiProviderResponse, AiProviderTool } from './types'

type OpenAiCompatibleOptions = { baseUrl: string; apiKey: string; model: string; timeoutMs: number }
type OpenAiResponse = {
  choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> } }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  error?: { message?: string }
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly name = 'openai-compatible'
  readonly model: string
  private readonly options: OpenAiCompatibleOptions

  constructor(options: OpenAiCompatibleOptions) {
    this.options = { ...options, baseUrl: options.baseUrl.replace(/\/+$/, '') }
    this.model = options.model
  }

  async complete(messages: AiProviderMessage[], tools: AiProviderTool[], signal?: AbortSignal): Promise<AiProviderResponse> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs)
    const response = await fetch(`${this.options.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.options.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.options.model,
        messages: messages.map((message) => ({
          role: message.role,
          content: message.content,
          tool_call_id: message.toolCallId,
          tool_calls: message.toolCalls?.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
        })),
        tools,
        tool_choice: 'auto',
        temperature: 0.2,
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    const payload = await response.json() as OpenAiResponse
    if (!response.ok) throw new Error(`AI provider request failed (${response.status}): ${payload.error?.message || response.statusText}`)
    const message = payload.choices?.[0]?.message
    if (!message) throw new Error('AI provider returned no message')
    return {
      content: message.content ?? null,
      toolCalls: (message.tool_calls ?? []).map((call) => ({ id: call.id || crypto.randomUUID(), name: call.function?.name || '', arguments: call.function?.arguments || '{}' })),
      usage: { promptTokens: payload.usage?.prompt_tokens, completionTokens: payload.usage?.completion_tokens },
    }
  }
}

export function createConfiguredProvider() {
  const apiKey = process.env.AI_API_KEY?.trim()
  const model = process.env.AI_MODEL?.trim()
  if (!apiKey || !model) throw new Error('AI provider is not configured: set AI_API_KEY and AI_MODEL')
  const configuredTimeout = Number(process.env.AI_REQUEST_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(configuredTimeout) ? Math.max(1_000, Math.trunc(configuredTimeout)) : 60_000
  return new OpenAiCompatibleProvider({
    apiKey,
    model,
    baseUrl: process.env.AI_BASE_URL?.trim() || 'https://api.openai.com/v1',
    timeoutMs,
  })
}
