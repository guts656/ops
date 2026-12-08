export type PlatformTaskCategory = 'monitor' | 'maintenance' | 'report' | 'collection'
import { runDistributedJob } from './schedulerRuntime'
export type PlatformTaskHealth = 'healthy' | 'running' | 'failed' | 'stale' | 'starting' | 'disabled'

interface PlatformTaskRegistration {
  key: string
  name: string
  category: PlatformTaskCategory
  intervalMs: number
  enabled?: boolean
}

interface PlatformTaskState extends PlatformTaskRegistration {
  registeredAt: Date
  running: boolean
  runCount: number
  failureCount: number
  lastStartedAt?: Date
  lastFinishedAt?: Date
  lastSucceededAt?: Date
  lastFailedAt?: Date
  lastDurationMs?: number
  lastError?: string
}

const tasks = new Map<string, PlatformTaskState>()

function compactError(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().slice(0, 1000)
}

export function registerPlatformTask(input: PlatformTaskRegistration) {
  const current = tasks.get(input.key)
  tasks.set(input.key, {
    ...input,
    enabled: input.enabled !== false,
    registeredAt: current?.registeredAt ?? new Date(),
    running: current?.running ?? false,
    runCount: current?.runCount ?? 0,
    failureCount: current?.failureCount ?? 0,
    lastStartedAt: current?.lastStartedAt,
    lastFinishedAt: current?.lastFinishedAt,
    lastSucceededAt: current?.lastSucceededAt,
    lastFailedAt: current?.lastFailedAt,
    lastDurationMs: current?.lastDurationMs,
    lastError: current?.lastError,
  })
}

export async function trackPlatformTaskRun<T>(key: string, operation: () => Promise<T>, options: { distributed?: boolean } = {}) {
  const task = tasks.get(key)
  if (!task) throw new Error(`Platform task is not registered: ${key}`)
  const execute = async () => {
  const startedAt = new Date()
  task.running = true
  task.lastStartedAt = startedAt
  task.runCount += 1
  try {
    const result = await operation()
    task.lastSucceededAt = new Date()
    task.lastError = undefined
    return result
  } catch (error) {
    task.failureCount += 1
    task.lastFailedAt = new Date()
    task.lastError = compactError(error)
    throw error
  } finally {
    task.running = false
    task.lastFinishedAt = new Date()
    task.lastDurationMs = task.lastFinishedAt.getTime() - startedAt.getTime()
  }
  }
  return options.distributed === false ? execute() : runDistributedJob(key, execute)
}

function taskHealth(task: PlatformTaskState, now: Date): PlatformTaskHealth {
  if (task.enabled === false) return 'disabled'
  if (task.running) return 'running'
  if (!task.lastFinishedAt) {
    return now.getTime() - task.registeredAt.getTime() <= Math.max(task.intervalMs * 2, 60_000) ? 'starting' : 'stale'
  }
  if (task.lastFailedAt && (!task.lastSucceededAt || task.lastFailedAt > task.lastSucceededAt)) return 'failed'
  if (now.getTime() - task.lastFinishedAt.getTime() > Math.max(task.intervalMs * 3, 120_000)) return 'stale'
  return 'healthy'
}

export function getPlatformTaskSnapshots(now = new Date()) {
  return Array.from(tasks.values()).map((task) => ({
    key: task.key,
    name: task.name,
    category: task.category,
    intervalSeconds: Math.round(task.intervalMs / 1000),
    health: taskHealth(task, now),
    running: task.running,
    runCount: task.runCount,
    failureCount: task.failureCount,
    lastStartedAt: task.lastStartedAt?.toISOString(),
    lastFinishedAt: task.lastFinishedAt?.toISOString(),
    lastSucceededAt: task.lastSucceededAt?.toISOString(),
    lastFailedAt: task.lastFailedAt?.toISOString(),
    lastDurationMs: task.lastDurationMs,
    lastError: task.lastError,
  })).sort((left, right) => left.category.localeCompare(right.category) || left.name.localeCompare(right.name, 'zh-CN'))
}
