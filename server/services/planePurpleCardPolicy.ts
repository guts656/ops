export const PURPLE_CARD_CHANNELS = ['企业微信', '钉钉'] as const
const PURPLE_CARD_LABELS = new Set(['紫卡', '紫卡问题'])

export function hasPurpleCardLabel(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false
  const labels = (metadata as { labels?: unknown }).labels
  return Array.isArray(labels) && labels.some((label) =>
    label && typeof label === 'object' && !Array.isArray(label)
      && typeof label.name === 'string' && PURPLE_CARD_LABELS.has(label.name.trim()),
  )
}

export function isDonePlaneChange(stateGroup: string | null | undefined, snapshot: unknown): boolean {
  const state = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
    ? (snapshot as { state?: unknown }).state : undefined
  const values = [stateGroup]
  if (state && typeof state === 'object' && !Array.isArray(state)) {
    const details = state as { name?: unknown; group?: unknown; group_name?: unknown }
    values.push(details.name as string, details.group as string, details.group_name as string)
  }
  return values.some((value) => typeof value === 'string' && ['done', 'completed', '已完成'].includes(value.trim().toLowerCase()))
}

export function pendingPurpleCardChannels(delivered: ReadonlySet<string>) {
  return PURPLE_CARD_CHANNELS.filter((channel) => !delivered.has(channel))
}
