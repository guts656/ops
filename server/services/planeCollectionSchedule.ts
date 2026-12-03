const DAY_MS = 24 * 60 * 60 * 1000
// Beijing 08:00-18:00 slots are UTC 00:00-10:00 year-round.
const SLOT_HOURS_UTC = [0, 2, 4, 6, 8, 10]

export function nextPlaneCollectionSyncAt(after: Date): Date {
  const timestamp = after.getTime()
  const utcDayStart = Math.floor(timestamp / DAY_MS) * DAY_MS
  for (const hour of SLOT_HOURS_UTC) {
    const slot = utcDayStart + hour * 60 * 60 * 1000
    if (slot > timestamp) return new Date(slot)
  }
  return new Date(utcDayStart + DAY_MS)
}
