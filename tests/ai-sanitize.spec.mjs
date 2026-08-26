import assert from 'node:assert/strict'
import { sanitizeAiData } from '../server/ai/sanitize.ts'

assert.deepEqual(sanitizeAiData({
  username: 'operator',
  password: 'plain-text',
  nested: { apiKey: 'key-1', message: 'Authorization: Bearer abc.def.ghi' },
  command: 'token=secret-value action=inspect',
}), {
  username: 'operator',
  password: '[REDACTED]',
  nested: { apiKey: '[REDACTED]', message: 'Authorization: Bearer [REDACTED]' },
  command: 'token=[REDACTED] action=inspect',
})

console.log('ai-sanitize-ok')
