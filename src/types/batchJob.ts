import type { ExternalChangeReference } from './externalChange'

export type BatchJobType = 'upload_file' | 'run_script' | 'compare_file' | 'download_file'
export type BatchJobStatus = 'pending_approval' | 'rejected' | 'running' | 'success' | 'failed' | 'partial'
export type BatchTargetMode = 'hosts' | 'group'

export interface BatchJobArtifact {
  id: string
  jobId: string
  targetId: string
  hostId: string
  fileName: string
  remotePath: string
  size: number
  md5: string
  mimeType?: string
  createdAt: string
}

export interface BatchJobTarget {
  id: string
  jobId: string
  hostId: string
  hostIp: string
  hostname: string
  status: BatchJobStatus
  rollbackStatus?: string
  rollbackSummary?: string
  remotePath?: string
  exitCode?: number
  failureKind?: string
  outcomeUnknown?: boolean
  stdout: string
  stderr: string
  summary: string
  startedAt: string
  completedAt?: string
  artifacts?: BatchJobArtifact[]
}

export interface BatchJob {
  id: string
  name: string
  type: BatchJobType
  status: BatchJobStatus
  approvedBy?: string
  approvedAt?: string
  rollbackStatus?: string
  rollbackAt?: string
  operator: string
  requestedById?: string
  targetMode?: BatchTargetMode
  hostGroup?: string
  targetDirectory?: string
  fileName?: string
  fileSize?: number
  fileMd5?: string
  baselineMd5?: string
  retryOfJobId?: string
  maxFileSize?: number
  connectTimeoutSeconds?: number
  executionTimeoutSeconds?: number
  fileTimeoutSeconds?: number
  script?: string
  rollbackScript?: string
  startedAt: string
  completedAt?: string
  summary: string
  totalTargets: number
  successTargets: number
  failedTargets: number
  targets: BatchJobTarget[]
  artifacts?: BatchJobArtifact[]
  externalChange?: ExternalChangeReference
}

export interface CreateBatchJobValues {
  name: string
  type: BatchJobType
  targetMode?: BatchTargetMode
  targetOs?: 'Linux' | 'Windows'
  hostIds?: string[]
  hostGroup?: string
  targetDirectory?: string
  fileName?: string
  fileContentBase64?: string
  fileMd5?: string
  maxFileSize?: number
  connectTimeoutSeconds?: number
  executionTimeoutSeconds?: number
  fileTimeoutSeconds?: number
  script?: string
  rollbackScript?: string
  externalChangeKey?: string
}
