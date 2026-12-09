import { CheckCircleOutlined, CloudSyncOutlined, DatabaseOutlined, ReloadOutlined, SendOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Col, Flex, Form, Input, Popconfirm, Row, Select, Space, Statistic, Table, Tabs, Tag, Typography, message } from 'antd'
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table'
import { useEffect, useState, type Key } from 'react'
import { getAgentFleet, getPlatformOperationsOverview, listNotificationDeliveries } from '../api/platformOperations'
import { queueAgentUpdateJobs } from '../api/hosts'
import PermissionGate from '../components/auth/PermissionGate'
import { PERMISSIONS } from '../config/permissions'
import type { AgentFleetItem, AgentGovernanceStatus, NotificationDeliveryItem, PlatformOperationsOverview, PlatformTaskSnapshot } from '../types/platformOperations'
import { formatShanghaiTime } from '../utils/time'
import { getOperationsFollowups } from '../api/platformOperations'
import type { OperationsFollowups as Followups } from '../types/platformOperations'
import { OperationsFollowups } from '../components/OperationsFollowups'
import { getErrorMessage } from '../api/http'
import { MonitoringCoverage } from '../components/MonitoringCoverage'

const taskHealthMeta = {
  healthy: { label: '正常', color: 'green' },
  running: { label: '执行中', color: 'processing' },
  failed: { label: '失败', color: 'red' },
  stale: { label: '心跳过期', color: 'volcano' },
  starting: { label: '初始化', color: 'blue' },
  disabled: { label: '已停用', color: 'default' },
} as const

const agentStatusMeta: Record<AgentGovernanceStatus, { label: string; color: string }> = {
  current: { label: '当前版本', color: 'green' },
  updateable: { label: '可在线更新', color: 'blue' },
  updating: { label: '更新中', color: 'processing' },
  offline: { label: '离线/异常', color: 'red' },
  manual: { label: '需手动升级', color: 'gold' },
  unmanaged: { label: '未安装', color: 'default' },
}

const deliveryStatusMeta = {
  success: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  skipped: { label: '跳过', color: 'default' },
} as const

const categoryLabel = { monitor: '监控', maintenance: '维护', report: '报告', collection: '采集' }
const eventTypeLabel: Record<string, string> = { alert: '告警', health_report: '健康报告', test: '通道测试', monitor: '监控事件' }

function bytes(value: number) {
  if (!value) return '0 MB'
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function duration(seconds: number) {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return [days ? `${days}天` : '', hours ? `${hours}小时` : '', `${minutes}分钟`].filter(Boolean).join(' ')
}

export default function PlatformOperations() {
  const [followups, setFollowups] = useState<Followups>()
  const [followupsError, setFollowupsError] = useState<string>()
  const loadFollowups = async () => {
    try { setFollowups(await getOperationsFollowups()); setFollowupsError(undefined) }
    catch (error) { setFollowupsError(getErrorMessage(error, '加载运行跟踪失败')) }
  }
  const [overview, setOverview] = useState<PlatformOperationsOverview>()
  const [overviewLoading, setOverviewLoading] = useState(false)
  const [deliveries, setDeliveries] = useState<NotificationDeliveryItem[]>([])
  const [deliveryLoading, setDeliveryLoading] = useState(false)
  const [deliveryPage, setDeliveryPage] = useState({ page: 1, pageSize: 20, total: 0 })
  const [deliveryFilters, setDeliveryFilters] = useState<Record<string, string | number | undefined>>({ hours: 24 })
  const [fleet, setFleet] = useState<AgentFleetItem[]>([])
  const [fleetLoading, setFleetLoading] = useState(false)
  const [fleetPage, setFleetPage] = useState({ page: 1, pageSize: 20, total: 0 })
  const [fleetFilters, setFleetFilters] = useState<Record<string, string | undefined>>({})
  const [selectedHostIds, setSelectedHostIds] = useState<Key[]>([])
  const [updating, setUpdating] = useState(false)

  const loadOverview = async () => {
    setOverviewLoading(true)
    try {
      setOverview(await getPlatformOperationsOverview())
    } finally {
      setOverviewLoading(false)
    }
  }

  const loadDeliveries = async (page = deliveryPage.page, pageSize = deliveryPage.pageSize, filters = deliveryFilters) => {
    setDeliveryLoading(true)
    try {
      const result = await listNotificationDeliveries({ ...filters, page, pageSize })
      setDeliveries(result.data)
      setDeliveryPage(result.pagination)
    } finally {
      setDeliveryLoading(false)
    }
  }

  const loadFleet = async (page = fleetPage.page, pageSize = fleetPage.pageSize, filters = fleetFilters) => {
    setFleetLoading(true)
    try {
      const result = await getAgentFleet({ ...filters, page, pageSize })
      setFleet(result.data)
      setFleetPage(result.pagination)
      setOverview((current) => current ? { ...current, agents: result.summary } : current)
    } finally {
      setFleetLoading(false)
    }
  }

  useEffect(() => {
    void Promise.all([loadOverview(), loadDeliveries(), loadFleet(), loadFollowups()]).catch((error) => message.error(getErrorMessage(error, '加载运行中心失败')))
    const timer = window.setInterval(() => void Promise.all([loadOverview(), loadFollowups()]).catch((error) => message.error(getErrorMessage(error, '刷新运行中心失败'))), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const refreshAll = async () => Promise.all([loadOverview(), loadDeliveries(), loadFleet(), loadFollowups()]).catch((error) => message.error(getErrorMessage(error, '刷新运行中心失败')))

  const submitAgentUpdates = async (hostIds: string[]) => {
    setUpdating(true)
    try {
      const result = await queueAgentUpdateJobs({ hostIds, onlyOutdated: true })
      if (result.queued.length) message.success(`已下发 ${result.queued.length} 台更新任务，目标版本 ${result.targetVersion}`)
      else message.info(result.skipped[0]?.reason || '没有符合条件的 Agent')
      setSelectedHostIds([])
      await Promise.all([loadOverview(), loadFleet()])
    } finally {
      setUpdating(false)
    }
  }

  const taskColumns: ColumnsType<PlatformTaskSnapshot> = [
    { title: '后台任务', dataIndex: 'name', render: (_, item) => <Space direction="vertical" size={0}><Typography.Text strong>{item.name}</Typography.Text><Typography.Text type="secondary">{item.key}</Typography.Text></Space> },
    { title: '类型', dataIndex: 'category', width: 90, render: (value) => <Tag>{categoryLabel[value as keyof typeof categoryLabel]}</Tag> },
    { title: '状态', dataIndex: 'health', width: 110, render: (value) => <Tag color={taskHealthMeta[value as keyof typeof taskHealthMeta].color}>{taskHealthMeta[value as keyof typeof taskHealthMeta].label}</Tag> },
    { title: '周期', dataIndex: 'intervalSeconds', width: 100, render: (value) => value >= 3600 ? `${value / 3600} 小时` : `${value} 秒` },
    { title: '最近成功', dataIndex: 'lastSucceededAt', width: 180, render: (value) => value ? formatShanghaiTime(value) : '-' },
    { title: '耗时', dataIndex: 'lastDurationMs', width: 90, render: (value) => value === undefined ? '-' : `${value}ms` },
    { title: '执行/失败', width: 100, render: (_, item) => `${item.runCount}/${item.failureCount}` },
    { title: '最近错误', dataIndex: 'lastError', ellipsis: true, render: (value) => value || '-' },
  ]

  const deliveryColumns: ColumnsType<NotificationDeliveryItem> = [
    { title: '时间', dataIndex: 'createdAt', width: 175, render: formatShanghaiTime },
    { title: '渠道', dataIndex: 'channel', width: 100, render: (value) => <Tag color={value === '钉钉' ? 'blue' : 'green'}>{value}</Tag> },
    { title: '状态', dataIndex: 'status', width: 90, render: (value) => <Tag color={deliveryStatusMeta[value as keyof typeof deliveryStatusMeta].color}>{deliveryStatusMeta[value as keyof typeof deliveryStatusMeta].label}</Tag> },
    { title: '事件', dataIndex: 'eventType', width: 105, render: (value) => eventTypeLabel[value] || value },
    { title: '关联对象', width: 185, ellipsis: true, render: (_, item) => item.entityId ? `${item.entityType || '-'} / ${item.entityId}` : '-' },
    { title: '响应', width: 190, ellipsis: true, render: (_, item) => item.errorMessage || item.providerMessage || (item.httpStatus ? `HTTP ${item.httpStatus}` : '-') },
    { title: '尝试/耗时', width: 120, render: (_, item) => <Space size={4}><span>{item.attempt} / {item.durationMs ?? '-'}ms</span>{item.finalAttempt ? null : <Tag>重试前</Tag>}</Space> },
    { title: '内容摘要', dataIndex: 'contentPreview', ellipsis: true },
  ]

  const fleetColumns: ColumnsType<AgentFleetItem> = [
    { title: '主机', width: 190, render: (_, item) => <Space direction="vertical" size={0}><Typography.Text strong>{item.ip}</Typography.Text><Typography.Text type="secondary">{item.hostname}</Typography.Text></Space> },
    { title: '系统', dataIndex: 'os', width: 105, render: (value) => <Tag>{value}</Tag> },
    { title: '主机组', dataIndex: 'group', width: 140, ellipsis: true },
    { title: '当前版本', dataIndex: 'agentVersion', width: 110, render: (value, item) => <Typography.Text strong={item.governanceStatus !== 'current'}>{value || '-'}</Typography.Text> },
    { title: '治理状态', dataIndex: 'governanceStatus', width: 125, render: (value) => <Tag color={agentStatusMeta[value as AgentGovernanceStatus].color}>{agentStatusMeta[value as AgentGovernanceStatus].label}</Tag> },
    { title: '最近指标', dataIndex: 'lastMetricAt', width: 175, render: (value) => value ? formatShanghaiTime(value) : '-' },
    { title: '最近更新任务', minWidth: 260, ellipsis: true, render: (_, item) => item.latestUpdateJob ? `${item.latestUpdateJob.status} · ${item.latestUpdateJob.summary}` : '-' },
  ]

  const deliveryFilter = (
    <Form layout="inline" onFinish={(values) => { const next = { ...values, hours: values.hours ?? 24 }; setDeliveryFilters(next); void loadDeliveries(1, deliveryPage.pageSize, next) }} initialValues={{ hours: 24 }}>
      <Form.Item name="keyword"><Input.Search allowClear placeholder="告警内容 / 关联 ID / 错误" /></Form.Item>
      <Form.Item name="channel"><Select allowClear placeholder="全部渠道" style={{ width: 130 }} options={['站内告警', '企业微信', '钉钉'].map((value) => ({ label: value, value }))} /></Form.Item>
      <Form.Item name="status"><Select allowClear placeholder="全部状态" style={{ width: 120 }} options={Object.entries(deliveryStatusMeta).map(([value, meta]) => ({ value, label: meta.label }))} /></Form.Item>
      <Form.Item name="hours"><Select style={{ width: 130 }} options={[{ value: 24, label: '最近 24 小时' }, { value: 168, label: '最近 7 天' }, { value: 720, label: '最近 30 天' }]} /></Form.Item>
      <Form.Item><Button type="primary" htmlType="submit">查询</Button></Form.Item>
    </Form>
  )

  const fleetFilter = (
    <Form layout="inline" onFinish={(values) => { setFleetFilters(values); void loadFleet(1, fleetPage.pageSize, values) }}>
      <Form.Item name="keyword"><Input.Search allowClear placeholder="IP / 主机名 / 标签 / 主机组" /></Form.Item>
      <Form.Item name="os"><Select allowClear placeholder="全部系统" style={{ width: 120 }} options={['Linux', 'Windows'].map((value) => ({ value, label: value }))} /></Form.Item>
      <Form.Item name="status"><Select allowClear placeholder="全部状态" style={{ width: 145 }} options={Object.entries(agentStatusMeta).map(([value, meta]) => ({ value, label: meta.label }))} /></Form.Item>
      <Form.Item><Button type="primary" htmlType="submit">查询</Button></Form.Item>
    </Form>
  )

  const followupsWarning = Boolean(followupsError || followups?.batch?.unknownCount || followups?.batch?.pendingCount
    || (followups?.plane && ['failed', 'stopped'].includes(followups.plane.state))
    || followups?.inspection?.templates.some((item) => ['overdue', 'unscheduled'].includes(item.state))
    || (followups?.inspection && !followups.inspection.scheduler))
  const overviewContent = overview ? (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {overview.status === 'warning' || followupsWarning ? <Alert showIcon type="warning" message="平台存在需要关注的运行项" description="请查看失败投递、调度与同步状态、批处理异常待办。" /> : <Alert showIcon type={followups ? 'success' : 'info'} message={followups ? '当前可见运行项未发现异常' : '运行跟踪加载中'} description={`状态生成于 ${formatShanghaiTime(overview.generatedAt)}`} />}
      <Row gutter={[16, 16]}>
        <Col xs={24} md={6}><Card><Statistic title="API 运行时间" value={duration(overview.api.uptimeSeconds)} prefix={<CheckCircleOutlined />} /><Typography.Text type="secondary">内存 {bytes(overview.api.rssBytes)} · {overview.api.nodeVersion}</Typography.Text></Card></Col>
        <Col xs={24} md={6}><Card><Statistic title="数据库延迟" value={overview.database.latencyMs} suffix="ms" prefix={<DatabaseOutlined />} valueStyle={{ color: overview.database.latencyMs > 300 ? '#fa8c16' : '#3f8600' }} /></Card></Col>
        <Col xs={24} md={6}><Card><Statistic title="后台任务" value={overview.schedulers.healthy} suffix={`/ ${overview.schedulers.tasks.length}`} prefix={<CloudSyncOutlined />} /><Typography.Text type={overview.schedulers.warning ? 'danger' : 'secondary'}>异常或过期 {overview.schedulers.warning}</Typography.Text></Card></Col>
        <Col xs={24} md={6}><Card><Statistic title="通知成功率" value={overview.notifications.success + overview.notifications.failed ? Math.round(overview.notifications.success / (overview.notifications.success + overview.notifications.failed) * 100) : 100} suffix="%" prefix={<SendOutlined />} /><Typography.Text type={overview.notifications.failed ? 'danger' : 'secondary'}>24 小时失败 {overview.notifications.failed}</Typography.Text></Card></Col>
      </Row>
      <Card title="后台任务运行状态" extra={<Typography.Text type="secondary">每 30 秒刷新页面概览</Typography.Text>}><Table rowKey="key" columns={taskColumns} dataSource={overview.schedulers.tasks} pagination={false} scroll={{ x: 1100 }} size="middle" /></Card>
      <OperationsFollowups data={followups} error={followupsError} onRetry={() => void loadFollowups()} />
    </Space>
  ) : null

  const deliveryContent = (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {overview ? <Row gutter={[16, 16]}><Col xs={8}><Card><Statistic title="成功" value={overview.notifications.success} valueStyle={{ color: '#3f8600' }} /></Card></Col><Col xs={8}><Card><Statistic title="失败" value={overview.notifications.failed} valueStyle={{ color: overview.notifications.failed ? '#cf1322' : undefined }} /></Card></Col><Col xs={8}><Card><Statistic title="跳过" value={overview.notifications.skipped} /></Card></Col></Row> : null}
      <Card title="投递流水" extra={deliveryFilter}><Table rowKey="id" loading={deliveryLoading} columns={deliveryColumns} dataSource={deliveries} pagination={{ ...deliveryPage, showSizeChanger: true }} onChange={(pagination: TablePaginationConfig) => void loadDeliveries(pagination.current, pagination.pageSize)} scroll={{ x: 1250 }} /></Card>
    </Space>
  )

  const updateableSelected = selectedHostIds.map(String)
  const agentContent = (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {overview ? <><Row gutter={[16, 16]}><Col xs={12} md={4}><Card><Statistic title="目标版本" value={overview.agents.targetVersion} /></Card></Col><Col xs={12} md={4}><Card><Statistic title="已是当前版" value={overview.agents.current} valueStyle={{ color: '#3f8600' }} /></Card></Col><Col xs={12} md={4}><Card><Statistic title="可在线更新" value={overview.agents.updateable} valueStyle={{ color: '#1677ff' }} /></Card></Col><Col xs={12} md={4}><Card><Statistic title="更新中" value={overview.agents.updating} /></Card></Col><Col xs={12} md={4}><Card><Statistic title="需手动升级" value={overview.agents.manual} valueStyle={{ color: '#d48806' }} /></Card></Col><Col xs={12} md={4}><Card><Statistic title="离线/异常" value={overview.agents.offline} valueStyle={{ color: overview.agents.offline ? '#cf1322' : undefined }} /></Card></Col></Row><Card title="版本分布"><Flex gap="small" wrap>{overview.agents.versions.map((item) => <Tag key={`${item.os}-${item.version}`} color={item.version === overview.agents.targetVersion ? 'green' : 'default'}>{item.os} · {item.version} · {item.count} 台</Tag>)}</Flex></Card></> : null}
      <Card title="Agent 清单" extra={fleetFilter}>
        <Flex justify="space-between" align="center" gap="middle" wrap style={{ marginBottom: 16 }}>
          <Typography.Text type="secondary">只允许在线且满足自更新最低版本的 Agent 下发任务。</Typography.Text>
          <PermissionGate permission={PERMISSIONS.HOSTS_AGENT}>
            <Space>
              <Popconfirm title={`更新选中的 ${updateableSelected.length} 台 Agent？`} description="建议先选择少量主机灰度更新，验证后再扩大范围。" disabled={!updateableSelected.length} onConfirm={() => submitAgentUpdates(updateableSelected)}><Button icon={<CloudSyncOutlined />} disabled={!updateableSelected.length} loading={updating}>灰度更新所选</Button></Popconfirm>
              <Popconfirm title={`更新全部 ${overview?.agents.updateable ?? 0} 台可在线更新 Agent？`} description="任务将异步下发，不影响已是当前版本或不满足条件的主机。" onConfirm={() => submitAgentUpdates([])}><Button type="primary" icon={<ReloadOutlined />} loading={updating} disabled={!overview?.agents.updateable}>更新全部旧版本</Button></Popconfirm>
            </Space>
          </PermissionGate>
        </Flex>
        <Table rowKey="id" loading={fleetLoading} columns={fleetColumns} dataSource={fleet} rowSelection={{ selectedRowKeys: selectedHostIds, onChange: setSelectedHostIds, getCheckboxProps: (item) => ({ disabled: item.governanceStatus !== 'updateable' }) }} pagination={{ ...fleetPage, showSizeChanger: true }} onChange={(pagination: TablePaginationConfig) => void loadFleet(pagination.current, pagination.pageSize)} scroll={{ x: 1200 }} />
      </Card>
    </Space>
  )

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card className="platform-operations-header">
        <Flex justify="space-between" align="center" gap="middle" wrap>
          <div><Typography.Title level={3}>平台运行中心</Typography.Title><Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>集中检查平台任务、告警投递和 Agent 版本状态。</Typography.Paragraph></div>
          <Button icon={<ReloadOutlined />} loading={overviewLoading} onClick={() => void refreshAll()}>刷新</Button>
        </Flex>
      </Card>
      <Tabs destroyOnHidden items={[{ key: 'runtime', label: '平台运行状态', children: overviewContent }, { key: 'deliveries', label: '告警投递明细', children: deliveryContent }, { key: 'agents', label: 'Agent 版本治理', children: agentContent }, { key: 'coverage', label: '监控覆盖', children: <MonitoringCoverage /> }]} />
    </Space>
  )
}
