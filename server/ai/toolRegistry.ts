import { z } from 'zod'
import type { Permission } from '../config/permissions'
import type { AiProviderTool, AiToolContext } from './types'

export type AiToolDefinition<TInput = unknown> = {
  name: string
  description: string
  inputSchema: z.ZodType<TInput>
  jsonSchema: Record<string, unknown>
  requiredPermission: Permission
  execute(context: AiToolContext, input: TInput): Promise<unknown>
}

export class AiToolRegistry {
  private readonly tools = new Map<string, AiToolDefinition>()

  register<TInput>(definition: AiToolDefinition<TInput>) {
    if (this.tools.has(definition.name)) throw new Error(`AI tool already registered: ${definition.name}`)
    this.tools.set(definition.name, definition as AiToolDefinition)
    return this
  }

  providerTools(permissions: Permission[]): AiProviderTool[] {
    return Array.from(this.tools.values())
      .filter((tool) => permissions.includes(tool.requiredPermission))
      .map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.jsonSchema } }))
  }

  async execute(name: string, rawArguments: string, context: AiToolContext) {
    const tool = this.tools.get(name)
    if (!tool) throw new Error(`Unknown AI tool: ${name}`)
    if (!context.permissions.includes(tool.requiredPermission)) throw new Error(`Permission denied for AI tool: ${name}`)
    let parsed: unknown
    try {
      parsed = JSON.parse(rawArguments || '{}')
    } catch {
      throw new Error(`Invalid JSON arguments for AI tool: ${name}`)
    }
    const input = tool.inputSchema.parse(parsed)
    return { input, result: await tool.execute(context, input) }
  }
}
