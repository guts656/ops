import { z } from 'zod'

export const batchTimeoutSchema = z.object({
  connectTimeoutSeconds: z.number().int().min(1).max(120).default(15),
  executionTimeoutSeconds: z.number().int().min(1).max(3600).default(120),
  fileTimeoutSeconds: z.number().int().min(1).max(3600).default(120),
})

export type BatchTimeoutOptions = Partial<z.infer<typeof batchTimeoutSchema>>

export function batchTimeouts(options: BatchTimeoutOptions = {}) {
  return batchTimeoutSchema.parse({
    connectTimeoutSeconds: options.connectTimeoutSeconds,
    executionTimeoutSeconds: options.executionTimeoutSeconds,
    fileTimeoutSeconds: options.fileTimeoutSeconds,
  })
}

// Pending work has not started. Running work gets its execution budget plus
// time for process cleanup and delivery of the result. Legacy payloads keep 5m.
export function agentResultTimeoutMs(status: string, timeoutSeconds?: number) {
  if (status === 'pending' || !timeoutSeconds || !Number.isFinite(timeoutSeconds)) return 300_000
  return Math.max(300_000, Math.min(3600, Math.max(1, timeoutSeconds)) * 1000 + 60_000)
}
