import { z } from 'zod'

const byteSize = z.string().regex(/^[1-9][0-9]*$/).max(24)
export const hardwareSchema = z.object({
  cpuCores: z.number().int().positive().optional(),
  cpuThreads: z.number().int().positive().optional(),
  memoryTotalBytes: byteSize.optional(),
  disks: z.array(z.object({ name: z.string().min(1).max(256), sizeBytes: byteSize })).max(256).optional(),
  volumes: z.array(z.object({ name: z.string().min(1).max(1024), sizeBytes: byteSize })).max(256).optional(),
  sampledAt: z.string().datetime(),
})
export type HostHardware = z.infer<typeof hardwareSchema>
