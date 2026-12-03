import { Badge, Menu } from 'antd'
import { useLocation, useNavigate } from 'react-router-dom'
import { navigationItems, navigationSections } from '../config/navigation'
import { PERMISSIONS } from '../config/permissions'
import { useAuthStore } from '../stores/authStore'
import { useApprovalStore } from '../stores/approvalStore'

export default function Sidebar({ onNavigate }) {
  const navigate = useNavigate()
  const location = useLocation()
  const hasPermission = useAuthStore((state) => state.hasPermission)
  const hasAnyPermission = useAuthStore((state) => state.hasAnyPermission)
  const userId = useAuthStore((state) => state.user?.id)
  const canApproveBatch = useAuthStore((state) => state.hasPermission(PERMISSIONS.BATCH_EXECUTE))
  const canApproveSelfHealing = useAuthStore((state) => state.hasPermission(PERMISSIONS.SELF_HEALING_MANAGE))
  const batchJobs = useApprovalStore((state) => state.batchJobs)
  const selfHealingApprovals = useApprovalStore((state) => state.selfHealingApprovals)
  const approvalCount = (canApproveBatch ? batchJobs.filter((job) => job.status === 'pending_approval' && Boolean(job.requestedById) && job.requestedById !== userId).length : 0) + (canApproveSelfHealing ? selfHealingApprovals.filter((item) => item.status === 'pending').length : 0)
  const selectedKey = location.pathname.startsWith('/hosts') ? '/hosts' : location.pathname
  const accessibleItems = navigationItems
    .filter((item) => item.permission ? hasPermission(item.permission) : hasAnyPermission(item.permissions || []))
  const items = navigationSections.map((section) => ({
    key: `section-${section.key}`,
    type: 'group',
    label: section.label,
    children: accessibleItems
      .filter((item) => item.section === section.key)
      .map(({ key, icon, label }) => ({ key, icon, label: key === '/approvals' ? <Badge count={approvalCount || 0} size="small" offset={[10, 0]}>{label}</Badge> : label })),
  })).filter((section) => section.children.length)

  return (
    <Menu
      theme="dark"
      mode="inline"
      selectedKeys={[selectedKey]}
      items={items}
      onClick={({ key }) => { navigate(key); onNavigate?.() }}
    />
  )
}
