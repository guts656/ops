import assert from 'node:assert/strict'
import http from 'node:http'
import { OpenAiCompatibleProvider } from '../server/ai/provider.ts'

let received
const server = http.createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  received = { url: req.url, authorization: req.headers.authorization, body: JSON.parse(body) }
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({
    choices: [{ message: { content: null, tool_calls: [{ id: 'call-1', function: { name: 'query_alerts', arguments: '{"active":true}' } }] } }],
    usage: { prompt_tokens: 12, completion_tokens: 3 },
  }))
})

await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', resolve)
})

try {
  const address = server.address()
  const provider = new OpenAiCompatibleProvider({ baseUrl: `http://127.0.0.1:${address.port}/v1/`, apiKey: 'test-key', model: 'test-model', timeoutMs: 5_000 })
  const result = await provider.complete([{ role: 'user', content: '检查告警' }], [{ type: 'function', function: { name: 'query_alerts', description: 'query alerts', parameters: { type: 'object' } } }])
  assert.equal(received.url, '/v1/chat/completions')
  assert.equal(received.authorization, 'Bearer test-key')
  assert.equal(received.body.model, 'test-model')
  assert.equal(result.toolCalls[0].name, 'query_alerts')
  assert.equal(result.toolCalls[0].arguments, '{"active":true}')
  assert.deepEqual(result.usage, { promptTokens: 12, completionTokens: 3 })
  console.log('ai-provider-ok')
} finally {
  server.close()
}
