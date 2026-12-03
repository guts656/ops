import assert from 'node:assert/strict'
import test from 'node:test'
import { matchingMembers, mentionedMemberIds } from './planeCollectionMatch.ts'

test('reads Plane user mentions regardless of attribute order', () => {
  const html = '<p><mention-component id="a" entity_identifier="user-1" entity_name="user_mention"></mention-component><mention-component entity_name="user_mention" entity_identifier="user-2"></mention-component><mention-component entity_name="project_mention" entity_identifier="project-1"></mention-component></p>'
  assert.deepEqual([...mentionedMemberIds(html)], ['user-1', 'user-2'])
  assert.deepEqual(matchingMembers(mentionedMemberIds(html), new Set(['user-2'])), ['user-2'])
})

test('does not treat plain text or other entities as selected users', () => {
  assert.deepEqual([...mentionedMemberIds('<p>@someone <mention-component entity_name="project_mention" entity_identifier="user-1"></mention-component></p>')], [])
})
