import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import net from 'node:net'
import test from 'node:test'
import { probeNetwork } from '../server/remote/networkProbe.ts'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')

test('operations assurance schema and routes are wired', async () => {
  const [schema, index, baseline, inspectionPage] = await Promise.all([
    read('../prisma/schema.prisma'), read('../server/index.ts'), read('../server/data/configBaselines.ts'), read('../src/pages/Inspection.tsx'),
  ])
  for (const model of ['InspectionTemplate', 'InspectionRun', 'InspectionRunItem', 'ConfigBaseline', 'ConfigBaselineCheck', 'NetworkProbeRule', 'NetworkProbeHistory']) assert.match(schema, new RegExp(`model ${model} \\{`))
  assert.match(index, /app\.use\('\/api\/inspections'/)
  assert.match(index, /app\.use\('\/api\/config-baselines'/)
  assert.match(index, /app\.use\('\/api\/network-probes'/)
  assert.match(index, /startConfigBaselineScheduler\(\)/)
  assert.match(index, /startNetworkProbeScheduler\(\)/)
  assert.match(baseline, /type: 'compare_file'/)
  assert.doesNotMatch(baseline, /type: 'upload_file'/)
  assert.doesNotMatch(inspectionPage, /Mock|runInspection.*api\/client/)
})

test('TCP and DNS probes use real local network operations', async () => {
  const server = net.createServer((socket) => socket.end())
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  try {
    const tcp = await probeNetwork({ type: 'tcp', target: '127.0.0.1', port: address.port, timeoutMs: 1000 })
    assert.equal(tcp.ok, true)
    const dns = await probeNetwork({ type: 'dns', target: 'localhost', timeoutMs: 1000 })
    assert.equal(dns.ok, true)
    assert.ok(dns.resolvedAddress)
  } finally { server.close() }
})

test('HTTP probe validates status and keyword', async () => {
  const server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ops-ready') })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  try {
    const url = `http://127.0.0.1:${address.port}/health`
    const healthy = await probeNetwork({ type: 'http', target: '127.0.0.1', url, method: 'GET', expectedStatus: 200, keyword: 'ops-ready', timeoutMs: 1000 })
    assert.equal(healthy.ok, true)
    assert.equal(healthy.statusCode, 200)
    const mismatch = await probeNetwork({ type: 'http', target: '127.0.0.1', url, method: 'GET', keyword: 'missing', timeoutMs: 1000 })
    assert.equal(mismatch.ok, false)
    assert.match(mismatch.errorMessage || '', /关键字/)
  } finally { server.close() }
})
