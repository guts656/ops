import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'
import { TextDecoder } from 'node:util'

const healthPage = await readFile(new URL('../public/dq2/dq2mon.html', import.meta.url), 'utf8')

assert.match(healthPage, /id="connections"/)
assert.match(healthPage, /id="connbox"/)
assert.match(healthPage, /id="connform"/)
assert.match(healthPage, /dq2mon\.connections\.v1/)
assert.match(healthPage, /data-conn-edit/)
assert.match(healthPage, /data-conn-delete/)

const inlineScript = [...healthPage.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .map((match) => match[1])
  .join('\n')
new Function(inlineScript)

const validationStart = inlineScript.indexOf('const BUILTIN_GROUPS')
const validationEnd = inlineScript.indexOf('// info =')
assert.ok(validationStart >= 0 && validationEnd > validationStart)

const storage = new Map()
const context = {
  TextDecoder,
  URL,
  setTimeout,
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  },
}
vm.runInNewContext(
  `${inlineScript.slice(validationStart, validationEnd)}\n` +
    'globalThis.validators={normalizeHost,normalizeWatch,sanitizeConnections,esc};',
  context,
)

const { normalizeHost, normalizeWatch, sanitizeConnections, esc } = context.validators
assert.equal(normalizeHost('dq2.example.com'), 'dq2.example.com')
assert.equal(normalizeHost('wss://DQ2.EXAMPLE.COM/nats/'), 'dq2.example.com')
assert.equal(normalizeHost('172.29.25.200:443'), '172.29.25.200')
assert.throws(() => normalizeHost('https://dq2.example.com'), /wss/)
assert.throws(() => normalizeHost('wss://dq2.example.com/private'), /不需要路徑/)
assert.deepEqual(
  Array.from(normalizeWatch('I.F.TWF.TXF.HOT\nI.S.TWS.2330, I.F.TWF.TXF.HOT')),
  ['I.F.TWF.TXF.HOT', 'I.S.TWS.2330'],
)
assert.throws(() => normalizeWatch('I.F.TWF.<script>'), /格式不正確/)
assert.equal(esc('<img onerror="x">'), '&lt;img onerror=&quot;x&quot;&gt;')

const rows = sanitizeConnections([
  { id: 'custom-test', name: 'Test', host: 'wss://dq2.example.com/dispatcher', watch: ['I.F.TWF.TXF.HOT'] },
  { id: 'office-uat', name: 'Override', host: 'evil.example.com', watch: [] },
])
assert.equal(rows.length, 1)
assert.equal(rows[0].host, 'dq2.example.com')

console.log('dq2-connections-ok')
