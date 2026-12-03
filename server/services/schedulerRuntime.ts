import pg from 'pg'

interface JobState {
  running: boolean
  lastStartedAt?: string
  lastSuccessAt?: string
  lastError?: string
  skippedLocks: number
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 })
const states = new Map<string, JobState>()

export function schedulerStates() {
  return Object.fromEntries(states)
}

export async function runDistributedJob<T>(name: string, task: () => Promise<T>): Promise<T | undefined> {
  const state = states.get(name) ?? { running: false, skippedLocks: 0 }
  states.set(name, state)
  if (state.running) return undefined
  let client: pg.PoolClient | undefined
  let acquired = false
  let releaseError: Error | undefined
  try {
    client = await pool.connect()
    const result = await client.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock(178845, hashtext($1)) AS acquired', [name])
    acquired = result.rows[0]?.acquired === true
    if (!acquired) {
      state.skippedLocks += 1
      return undefined
    }
    state.running = true
    state.lastStartedAt = new Date().toISOString()
    const value = await task()
    state.lastSuccessAt = new Date().toISOString()
    state.lastError = undefined
    return value
  } catch (error) {
    state.lastError = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    state.running = false
    if (acquired) {
      try { await client?.query('SELECT pg_advisory_unlock(178845, hashtext($1))', [name]) }
      catch (error) {
        releaseError = error instanceof Error ? error : new Error(String(error))
        console.error('Scheduler lock release failed', name, releaseError)
      }
    }
    client?.release(releaseError)
  }
}
