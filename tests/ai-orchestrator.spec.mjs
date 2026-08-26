import assert from 'node:assert/strict'
import { z } from 'zod'
import { runAiConversation } from '../server/ai/orchestrator.ts'
import { AiToolRegistry } from '../server/ai/toolRegistry.ts'
import { PERMISSIONS } from '../server/config/permissions.ts'

const calls = []
const audits = []
const provider = {
  name: 'fake',
  model: 'fake-model',
  async complete(messages, tools) {
    calls.push({ messages, tools })
    if (calls.length === 1) return { content: null, toolCalls: [{ id: 'call-1', name: 'read_status', arguments: '{"id":"host-1"}' }], usage: { promptTokens: 6, completionTokens: 1 } }
    assert.equal(messages.at(-1).role, 'tool')
    assert.match(messages.at(-1).content, /healthy/)
    return { content: '主机当前健康。', toolCalls: [], usage: { promptTokens: 10, completionTokens: 4 } }
  },
}
const registry = new AiToolRegistry().register({
  name: 'read_status',
  description: 'read host status',
  requiredPermission: PERMISSIONS.HOSTS_VIEW,
  inputSchema: z.object({ id: z.string() }),
  jsonSchema: { type: 'object', properties: { id: { type: 'string' } } },
  execute: async (_context, input) => ({ id: input.id, healthy: true }),
})

const result = await runAiConversation({
  provider,
  registry,
  onToolStart: async (event) => { audits.push({ phase: 'start', ...event }); return 'audit-1' },
  onToolFinish: async (id, event) => audits.push({ phase: 'finish', id, ...event }),
}, [{ role: 'user', content: '主机健康吗？' }], { userId: 'user-1', permissions: [PERMISSIONS.HOSTS_VIEW] })

assert.equal(result.content, '主机当前健康。')
assert.equal(calls.length, 2)
assert.equal(audits[0].phase, 'start')
assert.equal(audits[1].status, 'success')
assert.equal(audits[1].id, 'audit-1')
assert.deepEqual(result.usage, { promptTokens: 16, completionTokens: 5 })

const emptyResultCalls = []
const emptyResultProvider = {
  name: 'fake',
  model: 'fake-model',
  async complete(messages) {
    emptyResultCalls.push(messages)
    if (emptyResultCalls.length === 1) return { content: null, toolCalls: [{ id: 'call-empty', name: 'empty_result', arguments: '{}' }] }
    assert.equal(messages.at(-1).content, 'null')
    return { content: '没有查到数据。', toolCalls: [] }
  },
}
const emptyResultRegistry = new AiToolRegistry().register({
  name: 'empty_result',
  description: 'return no data',
  requiredPermission: PERMISSIONS.HOSTS_VIEW,
  inputSchema: z.object({}),
  jsonSchema: { type: 'object', properties: {} },
  execute: async () => undefined,
})

const emptyResult = await runAiConversation({ provider: emptyResultProvider, registry: emptyResultRegistry }, [{ role: 'user', content: '查询不存在的主机' }], { userId: 'user-1', permissions: [PERMISSIONS.HOSTS_VIEW] })
assert.equal(emptyResult.content, '没有查到数据。')

console.log('ai-orchestrator-ok')
