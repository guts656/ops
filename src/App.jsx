import { LogoutOutlined, MenuFoldOutlined, MenuUnfoldOutlined, UserSwitchOutlined } from '@ant-design/icons'
import { Button, Drawer, Dropdown, Layout, Space, Tag, Typography } from 'antd'
import { useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import RequireAuth from './components/auth/RequireAuth'
import RequirePermission from './components/auth/RequirePermission'
import Sidebar from './components/Sidebar'
import NotificationCenter from './components/NotificationCenter'
import { getPageMeta } from './config/navigation'
import { PERMISSIONS, ROLE_LABELS } from './config/permissions'
import Accounts from './pages/Accounts'
import ApprovalShortcut from './components/ApprovalShortcut'
import Approvals from './pages/Approvals'
import AuditLogs from './pages/AuditLogs'
import BatchJobs from './pages/BatchJobs'
import ExternalChanges from './pages/ExternalChanges'
import AIAssistant from './pages/AIAssistant'
import Alerts from './pages/Alerts'
import AlertHandlingRules from './pages/AlertHandlingRules'
import Dashboard from './pages/Dashboard'
import ErrorBoundary from './components/ErrorBoundary'
import Forbidden from './pages/Forbidden'
import HostDetail from './pages/HostDetail'
import Hosts from './pages/Hosts'
import Inspection from './pages/Inspection.tsx'
import InternalSystem from './pages/InternalSystem'
import Login from './pages/Login'
import LogMonitoring from './pages/LogMonitoring'
import LogQuery from './pages/LogQuery'
import Xm2Converter from './pages/Xm2Converter'
import SslCertificateMonitor from './pages/SslCertificateMonitor'
import SelfHealingRules from './pages/SelfHealingRules'
import ServiceTopology from './pages/ServiceTopology'
import ServiceDetail, { ServiceDirectory } from './pages/ServiceOverview'
import Settings from './pages/Settings'
import PlatformOperations from './pages/PlatformOperations'
import CapacityPlanning from './pages/CapacityPlanning'
import ProtectionStatus from './pages/ProtectionStatus'
import { useAppStore } from './stores/appStore'
import { useAuthStore } from './stores/authStore'
import { useApprovalStore } from './stores/approvalStore'

const { Header, Sider, Content } = Layout

function ProtectedRoute({ permission, permissions, children }) {
  return <RequirePermission permission={permission} permissions={permissions}>{children}</RequirePermission>
}

function MainLayout() {
  const { collapsed, toggleCollapsed } = useAppStore()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const { user, logout, getDefaultPath } = useAuthStore()
  const loadApprovals = useApprovalStore((state) => state.load)
  const location = useLocation()
  const navigate = useNavigate()
  const current = getPageMeta(location.pathname)
  const initials = user?.displayName?.slice(0, 2) ?? 'OP'

  useEffect(() => {
    void loadApprovals()
    const timer = window.setInterval(() => void loadApprovals(), 30000)
    return () => window.clearInterval(timer)
  }, [loadApprovals])

  const userMenuItems = [
    { key: 'profile', label: `${user?.displayName ?? '-'} · ${user ? ROLE_LABELS[user.role] : '-'}`, disabled: true, icon: <UserSwitchOutlined /> },
    { type: 'divider' },
    { key: 'logout', label: '退出登录', icon: <LogoutOutlined />, danger: true },
  ]

  const handleUserMenu = ({ key }) => {
    if (key === 'logout') {
      logout()
      navigate('/login', { replace: true })
    }
  }

  return (
    <Layout className="app-layout">
      <Sider width={248} collapsed={collapsed} className="app-sider">
        <div className="brand">
          <div className="brand-logo">OP</div>
          {!collapsed && (
            <div>
              <Typography.Title level={4} style={{ margin: 0 }}>
                Ops Platform
              </Typography.Title>
              <Typography.Text type="secondary">统一运维平台</Typography.Text>
            </div>
          )}
        </div>
        <Sidebar />
      </Sider>
      <Drawer className="mobile-nav-drawer" title="Ops Platform" placement="left" width={248} open={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)}>
        <Sidebar onNavigate={() => setMobileMenuOpen(false)} />
      </Drawer>
      <Layout>
        <Header className="app-header">
          <Space>
            <Button
              className="desktop-nav-toggle"
              type="text"
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={toggleCollapsed}
            />
            <Button className="mobile-nav-toggle" type="text" icon={<MenuUnfoldOutlined />} aria-label="打开菜单" onClick={() => setMobileMenuOpen(true)} />
            <div>
              <Typography.Title level={3} style={{ margin: 0 }}>
                {current.title}
              </Typography.Title>
              <Typography.Text className="header-subtitle" type="secondary">{current.subtitle}</Typography.Text>
            </div>
          </Space>
          <Space>
            <ApprovalShortcut />
            <NotificationCenter />
            <Typography.Text className="header-data-source" type="secondary">后端数据源</Typography.Text>
            {user && <Tag color="blue">{ROLE_LABELS[user.role]}</Tag>}
            <Dropdown menu={{ items: userMenuItems, onClick: handleUserMenu }} placement="bottomRight">
              <button type="button" className="user-chip">
                <span className="user-avatar">{initials}</span>
                <span className="user-chip-name">{user?.displayName}</span>
              </button>
            </Dropdown>
          </Space>
        </Header>
        <Content className="app-content">
          <Routes>
            <Route path="/" element={<ProtectedRoute permission={PERMISSIONS.DASHBOARD_VIEW}><Dashboard /></ProtectedRoute>} />
            <Route path="/alerts" element={<ProtectedRoute permission={PERMISSIONS.ALERTS_VIEW}><Alerts /></ProtectedRoute>} />
            <Route path="/alert-handling" element={<ProtectedRoute permission={PERMISSIONS.ALERT_HANDLING_VIEW}><AlertHandlingRules /></ProtectedRoute>} />
            <Route path="/logs" element={<ProtectedRoute permission={PERMISSIONS.LOGS_VIEW}><LogQuery /></ProtectedRoute>} />
            <Route path="/log-monitoring" element={<ProtectedRoute permission={PERMISSIONS.LOGS_VIEW}><LogMonitoring /></ProtectedRoute>} />
            <Route path="/ssl-certificates" element={<ProtectedRoute permission={PERMISSIONS.SSL_CERTIFICATES_VIEW}><SslCertificateMonitor /></ProtectedRoute>} />
            <Route path="/xm2-convert" element={<ProtectedRoute permission={PERMISSIONS.LOGS_MANAGE}><Xm2Converter /></ProtectedRoute>} />
            <Route path="/topology" element={<ProtectedRoute permission={PERMISSIONS.TOPOLOGY_VIEW}><ServiceTopology /></ProtectedRoute>} />
            <Route path="/services" element={<ProtectedRoute permission={PERMISSIONS.HOSTS_VIEW}><ServiceDirectory /></ProtectedRoute>} />
            <Route path="/services/:kind/:id" element={<ProtectedRoute permission={PERMISSIONS.HOSTS_VIEW}><ServiceDetail /></ProtectedRoute>} />
            <Route path="/hosts" element={<ProtectedRoute permission={PERMISSIONS.HOSTS_VIEW}><Hosts /></ProtectedRoute>} />
            <Route path="/capacity-planning" element={<ProtectedRoute permission={PERMISSIONS.HOSTS_VIEW}><CapacityPlanning /></ProtectedRoute>} />
            <Route path="/hosts/:id" element={<ProtectedRoute permission={PERMISSIONS.HOSTS_VIEW}><HostDetail /></ProtectedRoute>} />
            <Route path="/accounts" element={<ProtectedRoute permission={PERMISSIONS.ACCOUNTS_MANAGE}><Accounts /></ProtectedRoute>} />
            <Route path="/audit-logs" element={<ProtectedRoute permission={PERMISSIONS.AUDIT_LOG_VIEW}><AuditLogs /></ProtectedRoute>} />
            <Route path="/self-healing" element={<ProtectedRoute permission={PERMISSIONS.SELF_HEALING_VIEW}><SelfHealingRules /></ProtectedRoute>} />
            <Route path="/batch-jobs" element={<ProtectedRoute permission={PERMISSIONS.BATCH_VIEW}><BatchJobs /></ProtectedRoute>} />
            <Route path="/external-changes" element={<ProtectedRoute permission={PERMISSIONS.BATCH_VIEW}><ExternalChanges /></ProtectedRoute>} />
            <Route path="/approvals" element={<ProtectedRoute permissions={[PERMISSIONS.BATCH_VIEW, PERMISSIONS.SELF_HEALING_VIEW]}><Approvals /></ProtectedRoute>} />
            <Route path="/ai" element={<ProtectedRoute permission={PERMISSIONS.AI_VIEW}><AIAssistant /></ProtectedRoute>} />
            <Route path="/inspection" element={<ProtectedRoute permission={PERMISSIONS.INSPECTION_VIEW}><Inspection /></ProtectedRoute>} />
            <Route path="/protection-status" element={<ProtectedRoute permission={PERMISSIONS.INSPECTION_VIEW}><ProtectionStatus /></ProtectedRoute>} />
            <Route path="/dq2-health" element={<ProtectedRoute permission={PERMISSIONS.INTERNAL_VIEW}><InternalSystem /></ProtectedRoute>} />
            <Route path="/settings" element={<ProtectedRoute permission={PERMISSIONS.SETTINGS_VIEW}><Settings /></ProtectedRoute>} />
            <Route path="/platform-operations" element={<ProtectedRoute permission={PERMISSIONS.SETTINGS_VIEW}><PlatformOperations /></ProtectedRoute>} />
            <Route path="/403" element={<Forbidden />} />
            <Route path="*" element={<Navigate to={getDefaultPath()} replace />} />
          </Routes>
        </Content>
      </Layout>
    </Layout>
  )
}

export default function App() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/*" element={<RequireAuth><MainLayout /></RequireAuth>} />
      </Routes>
    </ErrorBoundary>
  )
}
