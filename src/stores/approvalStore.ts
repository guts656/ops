import { create } from 'zustand'
import { listBatchJobs } from '../api/batchJobs'
import { getSelfHealingApprovals } from '../api/selfHealing'
import type { BatchJob } from '../types/batchJob'
import type { SelfHealingApproval } from '../types/selfHealing'
import { PERMISSIONS } from '../config/permissions'
import { useAuthStore } from './authStore'

interface ApprovalStore {
  batchJobs: BatchJob[]
  selfHealingApprovals: SelfHealingApproval[]
  loading: boolean
  load: () => Promise<void>
}

export const useApprovalStore = create<ApprovalStore>((set) => ({
  batchJobs: [],
  selfHealingApprovals: [],
  loading: false,
  async load() {
    const auth = useAuthStore.getState()
    const canViewBatch = auth.hasPermission(PERMISSIONS.BATCH_VIEW)
    const canViewSelfHealing = auth.hasPermission(PERMISSIONS.SELF_HEALING_VIEW)
    if (!canViewBatch && !canViewSelfHealing) return
    set({ loading: true })
    const [batchResult, selfHealingResult] = await Promise.allSettled([
      canViewBatch ? listBatchJobs() : Promise.resolve([]),
      canViewSelfHealing ? getSelfHealingApprovals() : Promise.resolve([]),
    ])
    set({
      batchJobs: batchResult.status === 'fulfilled' ? batchResult.value : [],
      selfHealingApprovals: selfHealingResult.status === 'fulfilled' ? selfHealingResult.value : [],
      loading: false,
    })
  },
}))
