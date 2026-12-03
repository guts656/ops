export type PlaneMatchReason = 'assignee' | 'description_mention' | 'comment_mention'

export function mentionedMemberIds(html: string | null | undefined) {
  const ids = new Set<string>()
  for (const tag of html?.match(/<mention-component\b[^>]*>/gi) || []) {
    const attributes = new Map<string, string>()
    for (const [, name, , value] of tag.matchAll(/([\w-]+)\s*=\s*(["'])(.*?)\2/g)) {
      attributes.set(name.toLowerCase(), value)
    }
    if (attributes.get('entity_name') === 'user_mention') {
      const memberId = attributes.get('entity_identifier')
      if (memberId) ids.add(memberId)
    }
  }
  return ids
}

export function matchingMembers(ids: Iterable<string>, selected: Set<string>) {
  return [...new Set([...ids].filter((id) => selected.has(id)))]
}
