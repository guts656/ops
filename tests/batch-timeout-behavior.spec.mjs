import assert from 'node:assert/strict'
import ssh2 from 'ssh2'
import { generateKeyPairSync } from 'node:crypto'
import { runSshCommand, uploadSshFile } from '../server/remote/ssh.ts'
import { batchTimeouts, agentResultTimeoutMs } from '../server/utils/batchTimeouts.ts'
const { Server } = ssh2

assert.deepEqual(batchTimeouts(), { connectTimeoutSeconds: 15, executionTimeoutSeconds: 120, fileTimeoutSeconds: 120 })
for (const invalid of [0, -1, 3601, NaN, 1.5]) assert.throws(() => batchTimeouts({ executionTimeoutSeconds: invalid }))
assert.equal(agentResultTimeoutMs('pending', 3600), 300_000)
assert.equal(agentResultTimeoutMs('running', 900), 960_000)
assert.equal(agentResultTimeoutMs('running'), 300_000)

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'pkcs1', format: 'pem' } })
const clients = new Set()
let executions = 0
const server = new Server({ hostKeys: [privateKey] }, (client) => {
  clients.add(client)
  client.on('error', () => {})
  client.on('close', () => clients.delete(client))
  client.on('authentication', (context) => context.accept())
  client.on('ready', () => client.on('session', (accept) => {
    const session = accept()
    session.on('sftp', () => { /* no reply: tests an SFTP deadline */ })
    session.on('exec', (accept, _reject, info) => {
      executions += 1
      const stream = accept()
      stream.on('error', () => {})
      if (info.command === 'long') {
        setTimeout(() => { stream.exit(0); stream.end('completed') }, 300)
      } else if (info.command === 'noise') {
        stream.write('x'.repeat(250_000))
        stream.stderr.write('e'.repeat(250_000))
        stream.exit(0)
        stream.end()
      } else if (info.command === 'disconnect') {
        stream.write('before disconnect')
        setTimeout(() => client.end(), 50)
      } else if (info.command === 'exit124') {
        stream.exit(124)
        stream.end()
      } else {
        stream.write('checkpoint')
        stream.stderr.write('diagnostic')
      }
    })
  }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const input = { host: '127.0.0.1', port: server.address().port, username: 'test', authType: '密码', password: 'test', os: 'Linux', connectTimeoutMs: 200, timeoutMs: 1500 }
try {
  const long = await runSshCommand(input, 'long')
  assert.equal(long.success, true, 'execution must outlive the connection timeout')
  const noise = await runSshCommand(input, 'noise')
  assert.equal(noise.success, true)
  assert.ok(noise.stdout.length < 4100 && noise.stderr.length < 4100)
  assert.match(noise.stdout, /截断/)
  const timeout = await runSshCommand({ ...input, timeoutMs: 250 }, 'timeout')
  assert.equal(timeout.timedOut, true)
  assert.equal(timeout.outcomeUnknown, true)
  assert.match(timeout.stdout, /checkpoint/)
  assert.match(timeout.stderr, /diagnostic/)
  const disconnected = await runSshCommand(input, 'disconnect')
  assert.equal(disconnected.outcomeUnknown, true)
  assert.match(disconnected.stdout, /before disconnect/)
  const exit = await runSshCommand(input, 'exit124')
  assert.equal(exit.failureKind, 'execution_error', 'an ordinary exit code is not a transport timeout')
  const before = executions
  const upload = await uploadSshFile({ ...input, timeoutMs: 100 }, '/unused', Buffer.from('test'))
  assert.equal(upload.timedOut, true)
  assert.equal(executions, before, 'SFTP timeout must not automatically replay a write via Shell')
} finally {
  for (const client of clients) client.end()
  await new Promise((resolve) => server.close(resolve))
}
console.log('batch-timeout-behavior-ok')
