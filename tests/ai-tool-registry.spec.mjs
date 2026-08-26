import assert from 'node:assert/strict'
import { z } from 'zod'
import { PERMISSIONS } from '../server/config/permissions.ts'
import { AiToolRegistry } from '../server/ai/toolRegistry.ts'

const registry = new AiToolRegistry().register({
  name: 'read_status',
  description: 'test tool',
  requiredPermission: PERMISSIONS.HOSTS_VIEW,
  inputSchema: z.object({ id: z.string().min(1) }),
  jsonSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
  execute: async (_context, input) => ({ id: input.id, healthy: true }),
})

assert.equal(registry.providerTools([]).length, 0, 'tools without permission must not be advertised')
assert.equal(registry.providerTools([PERMISSIONS.HOSTS_VIEW]).length, 1, 'authorized tool should be advertised')
await assert.rejects(() => registry.execute('read_status', '{"id":"host-1"}', { userId: 'user-1', permissions: [] }), /Permission denied/)
await assert.rejects(() => registry.execute('read_status', '{bad json}', { userId: 'user-1', permissions: [PERMISSIONS.HOSTS_VIEW] }), /Invalid JSON/)
const execution = await registry.execute('read_status', '{"id":"host-1"}', { userId: 'user-1', permissions: [PERMISSIONS.HOSTS_VIEW] })
assert.deepEqual(execution.result, { id: 'host-1', healthy: true })

console.log('ai-tool-registry-ok')
