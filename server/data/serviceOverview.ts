import { prisma } from '../db/prisma'
import { isTopologyVisibleHostService } from './hostServices'
import { alertMetadataHostIds } from '../services/alertHostContext'

const host = { select: { id: true, hostname: true, ip: true, group: true, os: true, status: true, tags: true } } as const
type Kind = 'service' | 'container'
const freshMs = 10 * 60_000

function label(labels: unknown, key: string) {
  if (!labels || typeof labels !== 'object' || Array.isArray(labels)) return ''
  const value = (labels as Record<string, unknown>)[key]
  return typeof value === 'string' ? value.trim() : ''
}

function instanceState(status: string, hostStatus: string, reported: Date) {
  if (hostStatus !== '在线' || Date.now() - reported.getTime() > freshMs) return 'stale' as const
  if (['running', 'active', 'healthy', 'online', 'up', 'ok', '正常', '运行中'].includes(status.toLowerCase())) return 'running' as const
  if (['unknown', '未知', ''].includes(status.toLowerCase())) return 'unknown' as const
  return 'attention' as const
}

async function loadInstances() {
  const [services, containers] = await Promise.all([
    prisma.hostService.findMany({ select: { id: true, name: true, status: true, port: true, protocol: true, version: true, source: true, metadata: true, lastReportedAt: true, host } }),
    prisma.hostContainer.findMany({ where: { isCurrent: true }, select: { id: true, name: true, state: true, image: true, labels: true, restartCount: true, lastReportedAt: true, host } }),
  ])
  return [
    ...services.filter(row => isTopologyVisibleHostService(row, row.host.os)).map(row => ({
      id: row.id, kind: 'service' as Kind, name: row.name, legacyIdentity: row.name.toLowerCase(),
      instanceName: row.name, status: row.status, state: instanceState(row.status, row.host.status, row.lastReportedAt),
      host: row.host, port: row.port, protocol: row.protocol, version: row.version, source: row.source,
      lastReportedAt: row.lastReportedAt,
    })),
    ...containers.map(row => {
      const swarmName = label(row.labels, 'com.docker.swarm.service.name')
      const swarmId = label(row.labels, 'com.docker.swarm.service.id')
      const name = swarmName || row.name
      return {
        id: row.id, kind: 'container' as Kind, name,
        legacyIdentity: swarmName && swarmId ? `swarm:${swarmId}` : `name:${name}`,
        instanceName: row.name, status: row.state, state: instanceState(row.state, row.host.status, row.lastReportedAt),
        host: row.host, image: row.image, restartCount: row.restartCount, source: swarmName ? 'Docker Swarm' : 'Docker',
        lastReportedAt: row.lastReportedAt,
      }
    }),
  ]
}

type Instance = Awaited<ReturnType<typeof loadInstances>>[number]

function systemMemberships(host: Instance['host']) {
  const os = host.os.trim().toLowerCase()
  const hostname = host.hostname.trim().toLowerCase()
  const labels = new Set<string>()
  for (const tag of host.tags) {
    let name = tag.trim().toLowerCase()
    if (!name) continue
    if (os.includes('linux') && /^dcf\d+$/.test(hostname)) {
      const suffix = name.match(/^(.+)[-_](dcf\d+)$/)
      if (suffix?.[2] === hostname) name = suffix[1].replaceAll('_', '-')
    }
    labels.add(name)
  }
  if (!labels.size) {
    return [{ id: JSON.stringify(['host', host.id]), name: `未标记 · ${host.hostname || host.ip}` }]
  }
  return [...labels].sort().map(name => ({ id: JSON.stringify([os, name]), name }))
}

type System = ReturnType<typeof systemMemberships>[number]

function catalogId(instance: Instance, system: System) {
  const serviceName = instance.kind === 'service' ? instance.name.toLowerCase() : instance.name
  const key = JSON.stringify([instance.kind, system.id, serviceName])
  return `system_${Buffer.from(key).toString('base64url')}`
}

async function loadSystemServices() {
  const services = new Map<string, { system: System; instances: Instance[] }>()
  for (const instance of await loadInstances()) {
    for (const system of systemMemberships(instance.host)) {
      const id = catalogId(instance, system)
      const service = services.get(id) ?? { system, instances: [] }
      service.instances.push(instance)
      services.set(id, service)
    }
  }
  return services
}

export async function listObservedServices() {
  const services = await loadSystemServices()
  return [...services].map(([id, { system, instances }]) => {
    const running = instances.filter(instance => instance.state === 'running').length
    const attention = instances.filter(instance => instance.state === 'attention').length
    return {
      id, kind: instances[0].kind, name: instances[0].name, system, instances: instances.length,
      running, attention, unknown: instances.length - running - attention,
    }
  }).sort((left, right) => left.system.name.localeCompare(right.system.name) || left.name.localeCompare(right.name))
}

export async function getObservedService(kind: Kind, id: string, access: { logs: boolean; alerts: boolean; topology: boolean; changes: boolean }) {
  const services = await loadSystemServices()
  let service = services.get(id)
  if (!service && id.startsWith('catalog_')) {
    // An old host-group URL can refer to multiple systems. Only resolve it when the target is unambiguous.
    const matches = [...services.values()].filter(entry => entry.instances.some(instance => {
      if (instance.kind !== kind) return false
      const legacyKey = JSON.stringify([kind, instance.host.group, instance.legacyIdentity])
      return id === `catalog_${Buffer.from(legacyKey).toString('base64url')}`
    }))
    if (matches.length === 1) service = matches[0]
  } else if (!service) {
    service = [...services.values()].find(entry => entry.instances.some(instance => instance.kind === kind && instance.id === id))
  }
  if (!service || service.instances[0].kind !== kind) return null
  const selected = service.instances[0]
  const instances = service.instances
    .sort((left, right) => left.host.hostname.localeCompare(right.host.hostname) || left.instanceName.localeCompare(right.instanceName))
  const hostIds = [...new Set(instances.map(item => item.host.id))]
  const instanceIds = instances.map(item => item.id)
  const logSources = instances.map(item => ({ hostId: item.host.id, service: item.kind === 'container' ? `container:${item.instanceName}` : item.instanceName }))
  const logScope = [...new Map(logSources.map(item => [JSON.stringify(item), item])).values()]
  const alertNames = [...new Set([selected.name, ...instances.map(item => item.instanceName), ...logScope.map(item => item.service)])]
  const now = Date.now()
  const cutoff = new Date(now - 60 * 60_000)
  const [logs, alertCandidates, topologies, changes] = await Promise.all([
    access.logs ? prisma.appLog.findMany({
      where: { timestamp: { gte: cutoff }, OR: logScope },
      select: { id: true, timestamp: true, service: true, level: true, message: true, hostId: true },
      orderBy: { timestamp: 'desc' }, take: 20,
    }) : null,
    access.alerts ? prisma.alert.findMany({
      where: {
        isSuppressed: false,
        OR: [
          { relatedType: kind === 'service' ? 'host_service' : 'host_container', relatedId: { in: instanceIds } },
          { service: { in: alertNames }, OR: [{ status: { not: '已解决' } }, { createdAt: { gte: new Date(now - 7 * 86_400_000) } }] },
        ],
      },
      select: { id: true, title: true, content: true, level: true, service: true, status: true, createdAt: true, lastOccurrenceAt: true, relatedType: true, relatedId: true, metadata: true },
      orderBy: { updatedAt: 'desc' }, take: 200,
    }) : null,
    access.topology ? prisma.topology.findMany({
      where: { mode: { not: 'canvas' } },
      select: { id: true, name: true },
    }) : null,
    access.changes ? prisma.batchJob.findMany({
      where: { externalChangeId: { not: null }, targets: { some: { hostId: { in: hostIds } } }, startedAt: { gte: new Date(now - 30 * 86_400_000) } },
      select: { id: true, name: true, status: true, startedAt: true, externalChange: { select: { externalId: true, externalKey: true, title: true, url: true } } },
      orderBy: { startedAt: 'desc' }, take: 10,
    }) : null,
  ])
  const nodeIds = topologies?.flatMap(topo => instanceIds.map(instanceId => `dynamic-${topo.id}-${kind}-${instanceId}`)) ?? []
  const nodes = topologies === null ? null : await prisma.topologyNode.findMany({
    where: { id: { in: [...nodeIds, ...instanceIds.map(instanceId => `dynamic-${kind}-${instanceId}`)] } },
    select: { id: true, topologyId: true, name: true, boSetting: true, topology: { select: { name: true } } },
  })
  const exactType = kind === 'service' ? 'host_service' : 'host_container'
  const alerts = alertCandidates?.filter(row =>
    (row.relatedType === exactType && instanceIds.includes(row.relatedId ?? '')) ||
    alertMetadataHostIds(row.metadata).some(hostId => hostIds.includes(hostId)),
  ).slice(0, 15).map(({ metadata, relatedType, relatedId, ...row }) => row) ?? null
  return {
    name: selected.name, system: service.system, kind, instances,
    logs, alerts, nodes, changes,
  }
}
