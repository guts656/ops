import {
  ApiOutlined,
  AlertOutlined,
  AuditOutlined,
  BellOutlined,
  CloudServerOutlined,
  ClusterOutlined,
  DashboardOutlined,
  DeploymentUnitOutlined,
  FileDoneOutlined,
  FileSearchOutlined,
  FundProjectionScreenOutlined,
  LineChartOutlined,
  FileProtectOutlined,
  SwapOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  MonitorOutlined,
  TeamOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons'
import { PERMISSIONS } from './permissions'

export const navigationItems = [
  { key: '/', path: '/', section: 'overview', icon: <DashboardOutlined />, label: '仪表盘', title: '仪表盘', subtitle: '生产环境实时态势、资源水位和服务健康概览', permission: PERMISSIONS.DASHBOARD_VIEW },
  { key: '/alerts', path: '/alerts', section: 'overview', icon: <AlertOutlined />, label: '告警中心', title: '告警中心', subtitle: '集中处理告警并辅助定位故障根因', permission: PERMISSIONS.ALERTS_VIEW },
  { key: '/hosts', path: '/hosts', section: 'hosts', icon: <CloudServerOutlined />, label: '主机管理', title: '主机管理', subtitle: '统一管理主机纳管、Agent 生命周期、资源趋势和审计日志', permission: PERMISSIONS.HOSTS_VIEW },
  { key: '/services', path: '/services', section: 'hosts', icon: <ApiOutlined />, label: '服务目录', title: '服务目录', subtitle: '按服务查看实例、告警、日志、拓扑和变更', permission: PERMISSIONS.HOSTS_VIEW },
  { key: '/capacity-planning', path: '/capacity-planning', section: 'hosts', icon: <LineChartOutlined />, label: '容量规划', title: '容量规划', subtitle: '主机资源峰值、增长趋势和高水位预测', permission: PERMISSIONS.HOSTS_VIEW },
  { key: '/inspection', path: '/inspection', section: 'hosts', icon: <SafetyCertificateOutlined />, label: '巡检与探测', title: '巡检与探测', subtitle: '真实巡检、配置基线与通用网络探测', permission: PERMISSIONS.INSPECTION_VIEW },
  { key: '/protection-status', path: '/protection-status', section: 'hosts', icon: <FileProtectOutlined />, label: '防护状态', title: '防护状态', subtitle: '按主机查看防火墙、防病毒、备份与配置基线', permission: PERMISSIONS.INSPECTION_VIEW },
  { key: '/logs', path: '/logs', section: 'observability', icon: <FileSearchOutlined />, label: '日志查询', title: '日志查询', subtitle: '按关键字、服务和级别检索日志数据', permission: PERMISSIONS.LOGS_VIEW },
  { key: '/log-monitoring', path: '/log-monitoring', section: 'observability', icon: <FundProjectionScreenOutlined />, label: '日志监控', title: '日志监控', subtitle: '按关键字次数、周期、节假日和时间段触发告警', permission: PERMISSIONS.LOGS_VIEW },
  { key: '/ssl-certificates', path: '/ssl-certificates', section: 'observability', icon: <SafetyCertificateOutlined />, label: 'SSL证书监控', title: 'SSL证书监控', subtitle: '监控域名证书有效期、域名匹配和到期告警', permission: PERMISSIONS.SSL_CERTIFICATES_VIEW },
  { key: '/topology', path: '/topology', section: 'observability', icon: <ClusterOutlined />, label: '服务拓扑', title: '服务拓扑', subtitle: '维护业务拓扑、自由画板，并同步主机、Agent、服务、容器和告警状态', permission: PERMISSIONS.TOPOLOGY_VIEW },
  { key: '/dq2-health', path: '/dq2-health', section: 'observability', icon: <ApiOutlined />, label: 'DQ2 行情健检', title: 'DQ2 行情健检', subtitle: '检查 DQ2 连接、行情、历史数据与商品查询链路', permission: PERMISSIONS.INTERNAL_VIEW },
  { key: '/batch-jobs', path: '/batch-jobs', section: 'execution', icon: <DeploymentUnitOutlined />, label: '批处理', title: '批处理', subtitle: '批量上传文件、执行脚本并查看执行记录和日志', permission: PERMISSIONS.BATCH_VIEW },
  { key: '/external-changes', path: '/external-changes', section: 'execution', icon: <FileDoneOutlined />, label: '变更单', title: '变更单', subtitle: '按负责人和 @ 人员收集 Plane 工作项', permission: PERMISSIONS.BATCH_VIEW },
  { key: '/approvals', path: '/approvals', section: 'execution', icon: <AuditOutlined />, label: '审批中心', title: '审批中心', subtitle: '集中查看和处理批处理、自愈动作审批', permissions: [PERMISSIONS.BATCH_VIEW, PERMISSIONS.SELF_HEALING_VIEW] },
  { key: '/self-healing', path: '/self-healing', section: 'execution', icon: <ThunderboltOutlined />, label: '自愈规则', title: '自愈规则', subtitle: '配置故障自愈条件、动作和执行历史', permission: PERMISSIONS.SELF_HEALING_VIEW },
  { key: '/alert-handling', path: '/alert-handling', section: 'execution', icon: <BellOutlined />, label: '告警自动处理', title: '告警自动处理', subtitle: '将外部告警映射到安全模式自愈规则', permission: PERMISSIONS.ALERT_HANDLING_VIEW },
  { key: '/platform-operations', path: '/platform-operations', section: 'governance', icon: <MonitorOutlined />, label: '平台运行中心', title: '平台运行中心', subtitle: '平台任务、告警投递和 Agent 版本治理', permission: PERMISSIONS.SETTINGS_VIEW },
  { key: '/audit-logs', path: '/audit-logs', section: 'governance', icon: <FileProtectOutlined />, label: '审计日志中心', title: '审计日志中心', subtitle: '集中查询、校验和导出平台审计日志', permission: PERMISSIONS.AUDIT_LOG_VIEW },
  { key: '/accounts', path: '/accounts', section: 'governance', icon: <TeamOutlined />, label: '账号权限', title: '账号权限', subtitle: '管理平台账号、角色和权限分配', permission: PERMISSIONS.ACCOUNTS_MANAGE },
  { key: '/settings', path: '/settings', section: 'governance', icon: <SettingOutlined />, label: '设置', title: '设置', subtitle: '平台偏好、主题和数据源信息', permission: PERMISSIONS.SETTINGS_VIEW },
  { key: '/ai', path: '/ai', section: 'tools', icon: <RobotOutlined />, label: 'AI 助手', title: 'AI 助手', subtitle: '面向运维场景的对话式分析助手', permission: PERMISSIONS.AI_VIEW },
  { key: '/xm2-convert', path: '/xm2-convert', section: 'tools', icon: <SwapOutlined />, label: 'xm2 转换', title: 'xm2 转换', subtitle: '将旧 monitor.json 中的日志内容监控转换为平台日志监控规则', permission: PERMISSIONS.LOGS_MANAGE },
]

export const navigationSections = [
  { key: 'overview', label: '总览' },
  { key: 'hosts', label: '资源与主机' },
  { key: 'observability', label: '监控与诊断' },
  { key: 'execution', label: '执行与治理' },
  { key: 'governance', label: '平台管理' },
  { key: 'tools', label: '工具' },
]

const hostDetailMeta = {
  title: '主机详情',
  subtitle: '查看主机完整信息、Agent 状态、资源趋势和操作记录',
  permission: PERMISSIONS.HOSTS_VIEW,
}

const forbiddenMeta = {
  title: '权限不足',
  subtitle: '当前账号没有访问该页面或操作的权限',
}

export function getPageMeta(pathname) {
  if (pathname.startsWith('/hosts/')) return hostDetailMeta
  if (pathname.startsWith('/services/')) return { key: '/services', title: '服务详情', permission: PERMISSIONS.HOSTS_VIEW }
  if (pathname === '/403') return forbiddenMeta
  return navigationItems.find((item) => item.path === pathname) ?? navigationItems[0]
}
