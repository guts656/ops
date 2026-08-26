import assert from 'node:assert/strict'
import { prisma } from '../server/db/prisma.ts'
import { getHostOptions, queryHosts } from '../server/data/hosts.ts'

try {
  const options = await getHostOptions()
  assert.ok(Array.isArray(options.agentVersions), 'host options should include Agent versions')

  const version = options.agentVersions[0]
  const hosts = version ? await queryHosts({ agentVersion: version }) : []
  assert.ok(hosts.every((host) => host.agentVersion === version), 'Agent version filter should only return matching hosts')

  console.log(JSON.stringify({ versions: options.agentVersions.length, checkedVersion: version || null, matchedHosts: hosts.length }))
} finally {
  await prisma.$disconnect()
}
