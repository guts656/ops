import { http } from './http'

export type AiSession = {
  id: string
  title: string
  provider: string
  model: string
  status: 'active' | 'archived'
  createdAt: string
  updatedAt: string
}

export type AiMessage = {
  id: string
  sessionId: string
  sequence: number
  role: 'user' | 'assistant'
  content: string
  createdAt: string
}

export type AiToolCall = {
  id: string
  messageId?: string
  toolName: string
  arguments: unknown
  result?: unknown
  status: 'running' | 'success' | 'failed'
  durationMs?: number
  traceId?: string
  error?: string
  startedAt: string
}

type ApiResponse<T> = { code: number; message: string; data: T }

export async function createAiSession(title?: string): Promise<AiSession> {
  const response = await http.post<ApiResponse<AiSession>>('/ai/sessions', { title })
  return response.data.data
}

export async function listAiSessions(): Promise<AiSession[]> {
  const response = await http.get<ApiResponse<AiSession[]>>('/ai/sessions')
  return response.data.data
}

export async function listAiMessages(sessionId: string): Promise<AiMessage[]> {
  const response = await http.get<ApiResponse<AiMessage[]>>(`/ai/sessions/${sessionId}/messages`)
  return response.data.data
}

export async function listAiToolCalls(sessionId: string): Promise<AiToolCall[]> {
  const response = await http.get<ApiResponse<AiToolCall[]>>(`/ai/sessions/${sessionId}/tool-calls`)
  return response.data.data
}

export async function sendAiMessage(sessionId: string, content: string, retryLastMessage = false): Promise<{ message: AiMessage; toolCalls: AiToolCall[] }> {
  const response = await http.post<ApiResponse<{ message: AiMessage; toolCalls: AiToolCall[] }>>(`/ai/sessions/${sessionId}/messages`, { content, retryLastMessage })
  return response.data.data
}

export async function archiveAiSession(sessionId: string): Promise<AiSession> {
  const response = await http.post<ApiResponse<AiSession>>(`/ai/sessions/${sessionId}/archive`)
  return response.data.data
}
