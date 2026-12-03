import assert from 'node:assert/strict'
import test from 'node:test'
import { planeWorkItemUrl } from './planeClient.ts'

test('Plane work item links use the browse route', () => {
  assert.equal(
    planeWorkItemUrl({ identifier: 'ICEMC-176' }, 'ice-ws'),
    'https://app.plane.so/ice-ws/browse/ICEMC-176/',
  )
})
