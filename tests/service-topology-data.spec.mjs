import assert from 'node:assert/strict'
import { prisma } from '../server/db/prisma.ts'
import {
  createTopology,
  createTopologyEdge,
  createTopologyNode,
  deleteTopology,
  listTopologies,
  listTopology,
  syncDynamicTopology,
  updateTopologyCanvas,
  updateTopologyNodePositions,
} from '../server/data/topology.ts'

let topologyId

try {
  const initialTopologies = await listTopologies()
  assert.ok(initialTopologies.some((topology) => topology.id === 'default-service-topology'), 'default topology should exist')

  const topology = await createTopology({
    name: `topology-smoke-${Date.now()}`,
    type: 'test',
    mode: 'structured',
    remark: 'temporary integration test',
  })
  topologyId = topology.id

  const source = await createTopologyNode(topologyId, { name: 'smoke-source', type: 'service', x: 80, y: 80 })
  const target = await createTopologyNode(topologyId, { name: 'smoke-target', type: 'database', x: 320, y: 80 })
  await createTopologyEdge(topologyId, { sourceId: source.id, targetId: target.id, label: 'test dependency' })

  const positioned = await updateTopologyNodePositions(topologyId, [{ id: source.id, x: 120, y: 140 }])
  assert.equal(positioned.nodes.find((node) => node.id === source.id)?.x, 120, 'node position should persist')

  const canvas = await updateTopologyCanvas(topologyId, {
    version: 1,
    items: [{ id: 'rect-1', type: 'rect', x: 40, y: 40, width: 160, height: 70, text: 'smoke' }],
  })
  assert.equal(canvas.canvasData.items.length, 1, 'canvas data should persist')

  const synced = await syncDynamicTopology(topologyId)
  assert.ok(synced.nodes.some((node) => node.id === source.id), 'dynamic sync should preserve manual nodes')
  assert.ok(synced.nodes.some((node) => node.type === 'host'), 'dynamic sync should include managed hosts')

  const graph = await listTopology(topologyId)
  assert.ok(graph.edges.some((edge) => edge.sourceId === source.id && edge.targetId === target.id), 'manual edge should persist after sync')
  console.log(`service-topology-data-ok nodes=${graph.nodes.length} edges=${graph.edges.length}`)
} finally {
  if (topologyId) await deleteTopology(topologyId)
  await prisma.$disconnect()
}
