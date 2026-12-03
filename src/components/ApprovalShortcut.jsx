import { AuditOutlined } from '@ant-design/icons'
import { Badge, Button } from 'antd'
import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useApprovalStore } from '../stores/approvalStore'
import { PERMISSIONS } from '../config/permissions'

export default function ApprovalShortcut() {
  const navigate = useNavigate()
  const userId = useAuthStore((state) => state.user?.id)
  const canAccess = useAuthStore((state) => state.hasAnyPermission([PERMISSIONS.BATCH_VIEW, PERMISSIONS.SELF_HEALING_VIEW]))
  const batchJobs = useApprovalStore((state) => state.batchJobs)
  const selfHealingApprovals = useApprovalStore((state) => state.selfHealingApprovals)
  const canApproveBatch = useAuthStore((state) => state.hasPermission(PERMISSIONS.BATCH_EXECUTE))
  const canApproveSelfHealing = useAuthStore((state) => state.hasPermission(PERMISSIONS.SELF_HEALING_MANAGE))
  const count = useMemo(() => (
    (canApproveBatch ? batchJobs.filter((job) => job.status === 'pending_approval' && Boolean(job.requestedById) && job.requestedById !== userId).length : 0)
    + (canApproveSelfHealing ? selfHealingApprovals.filter((item) => item.status === 'pending').length : 0)
  ), [batchJobs, selfHealingApprovals, userId, canApproveBatch, canApproveSelfHealing])
  if (!canAccess) return null
  return <Badge count={count || 0} size="small" offset={[-2, 2]}><Button type="text" icon={<AuditOutlined />} aria-label="打开审批中心" title="审批中心" onClick={() => navigate('/approvals')}><span className="approval-shortcut-label">审批中心</span></Button></Badge>
}
