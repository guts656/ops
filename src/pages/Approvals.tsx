import { CheckOutlined, ClockCircleOutlined, CloseOutlined, FileTextOutlined, FilterOutlined, ReloadOutlined, ThunderboltOutlined, UserOutlined } from '@ant-design/icons'
import { Alert, Badge, Button, Card, Col, Empty, Flex, Popconfirm, Row, Segmented, Space, Statistic, Table, Tag, Typography, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { approveBatchJob, rejectBatchJob } from '../api/batchJobs'
import { approveSelfHealing, rejectSelfHealing } from '../api/selfHealing'
import { getErrorMessage } from '../api/http'
import { PERMISSIONS } from '../config/permissions'
import type { BatchJob } from '../types/batchJob'
import type { SelfHealingApproval } from '../types/selfHealing'
import { useAuthStore } from '../stores/authStore'
import { useApprovalStore } from '../stores/approvalStore'

type QueueView = 'review' | 'submitted'
type ApprovalKind = 'all' | 'batch' | 'selfHealing'

function formatDate(value?: string) {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

function requestSummary(job: BatchJob) {
  const target = job.targetMode === 'group' ? `主机组：${job.hostGroup || '-'}` : `${job.totalTargets} 台主机`
  const object = job.type === 'run_script' ? '脚本执行' : `${job.fileName || '文件'}${job.targetDirectory ? ` → ${job.targetDirectory}` : ''}`
  return `${object} · ${target}`
}

function ApprovalActions({ approve, reject, id, canApprove }: { approve: (id: string) => Promise<unknown>; reject: (id: string) => Promise<unknown>; id: string; canApprove: boolean }) {
  if (!canApprove) return <Tag>无审批权限</Tag>
  return <Space><Popconfirm title="确认批准这项操作？" onConfirm={() => void approve(id)}><Button size="small" type="primary" icon={<CheckOutlined />}>批准</Button></Popconfirm><Popconfirm title="确认拒绝这项操作？" onConfirm={() => void reject(id)}><Button size="small" danger icon={<CloseOutlined />}>拒绝</Button></Popconfirm></Space>
}

export default function Approvals() {
  const userId = useAuthStore((state) => state.user?.id)
  const canApproveBatch = useAuthStore((state) => state.hasPermission(PERMISSIONS.BATCH_EXECUTE))
  const canApproveSelfHealing = useAuthStore((state) => state.hasPermission(PERMISSIONS.SELF_HEALING_MANAGE))
  const batchJobs = useApprovalStore((state) => state.batchJobs)
  const selfHealingApprovals = useApprovalStore((state) => state.selfHealingApprovals)
  const loading = useApprovalStore((state) => state.loading)
  const loadStore = useApprovalStore((state) => state.load)
  const [queueView, setQueueView] = useState<QueueView>('review')
  const [kind, setKind] = useState<ApprovalKind>('all')
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date>()
  const load = useCallback(async () => {
    await loadStore()
    setLastUpdatedAt(new Date())
  }, [loadStore])
  useEffect(() => { void load() }, [load])

  const reviewableBatch = useMemo(() => batchJobs.filter((job) => job.status === 'pending_approval' && Boolean(job.requestedById) && job.requestedById !== userId), [batchJobs, userId])
  const submittedBatch = useMemo(() => batchJobs.filter((job) => job.status === 'pending_approval' && job.requestedById === userId), [batchJobs, userId])
  const pendingSelfHealing = useMemo(() => selfHealingApprovals.filter((item) => item.status === 'pending'), [selfHealingApprovals])
  const reviewCount = reviewableBatch.length + pendingSelfHealing.length
  const submittedCount = submittedBatch.length
  const visibleBatch = kind === 'selfHealing' ? [] : queueView === 'review' ? reviewableBatch : submittedBatch
  const visibleSelfHealing = kind === 'batch' || queueView === 'submitted' ? [] : pendingSelfHealing
  const runAction = async (action: (id: string) => Promise<unknown>, id: string, success: string) => {
    try { await action(id); message.success(success); await load() } catch (error) { message.error(getErrorMessage(error, '审批操作失败')) }
  }
  const batchColumns: ColumnsType<BatchJob> = [
    { title: '申请内容', dataIndex: 'name', render: (value, record) => <Space direction="vertical" size={2}><Typography.Text strong>{value}</Typography.Text><Typography.Text type="secondary">{requestSummary(record)}</Typography.Text></Space> },
    { title: '申请人', dataIndex: 'operator', width: 130, render: (value) => <Space size={6}><UserOutlined /><span>{value || '-'}</span></Space> },
    { title: '提交时间', dataIndex: 'startedAt', width: 180, render: (value) => <Space size={6}><ClockCircleOutlined /><span>{formatDate(value)}</span></Space> },
    { title: '状态', width: 100, render: () => <Tag color={queueView === 'review' ? 'orange' : 'blue'}>{queueView === 'review' ? '待我处理' : '等待审批'}</Tag> },
    { title: '操作', width: 210, render: (_, record) => queueView === 'review' ? <ApprovalActions id={record.id} canApprove={canApproveBatch} approve={(id) => runAction(approveBatchJob, id, '批处理已批准')} reject={(id) => runAction(rejectBatchJob, id, '批处理已拒绝')} /> : <Typography.Text type="secondary">等待其他审批人处理</Typography.Text> },
  ]
  const selfHealingColumns: ColumnsType<SelfHealingApproval> = [
    { title: '受控动作', dataIndex: 'ruleName', render: (value, record) => <Space direction="vertical" size={2}><Typography.Text strong>{value}</Typography.Text><Typography.Text type="secondary">服务：{record.service || '-'}{record.executionId ? ` · 执行 ${record.executionId.slice(0, 8)}` : ''}</Typography.Text></Space> },
    { title: '提交时间', dataIndex: 'createdAt', width: 180, render: (value) => <Space size={6}><ClockCircleOutlined /><span>{formatDate(value)}</span></Space> },
    { title: '状态', width: 100, render: () => <Tag color="orange">待我处理</Tag> },
    { title: '操作', width: 210, render: (_, record) => <ApprovalActions id={record.id} canApprove={canApproveSelfHealing} approve={(id) => runAction(approveSelfHealing, id, '自愈动作已批准')} reject={(id) => runAction(rejectSelfHealing, id, '自愈动作已拒绝')} /> },
  ]

  const queueOptions = [
    { value: 'review', label: <Space size={6}>待我处理 <Badge count={reviewCount} showZero overflowCount={99} /></Space> },
    { value: 'submitted', label: <Space size={6}>我提交的 <Badge count={submittedCount} showZero overflowCount={99} /></Space> },
  ]

  return <Space direction="vertical" size="large" style={{ width: '100%' }}>
    <Card className="approval-center-hero">
      <Flex justify="space-between" align="flex-start" gap={24} wrap="wrap">
        <Space direction="vertical" size={6}>
          <Typography.Text className="approval-eyebrow">CONTROL DESK / 审批控制台</Typography.Text>
          <Typography.Title level={2} style={{ margin: 0 }}>审批中心</Typography.Title>
          <Typography.Text type="secondary">把批处理和自愈审批集中到一个待办队列，进入页面即可知道谁提交、影响什么、需要谁处理。</Typography.Text>
        </Space>
        <Space direction="vertical" align="end" size={8}>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新队列</Button>
          <Typography.Text type="secondary" className="approval-updated">{lastUpdatedAt ? `更新于 ${lastUpdatedAt.toLocaleTimeString('zh-CN', { hour12: false })}` : '正在读取队列'}</Typography.Text>
        </Space>
      </Flex>
    </Card>
    <Row gutter={[16, 16]}>
      <Col xs={24} sm={8}><Card className="approval-metric-card"><Statistic title="待我处理" value={reviewCount} prefix={<Badge status={reviewCount ? 'warning' : 'success'} />} suffix="项" /></Card></Col>
      <Col xs={24} sm={8}><Card className="approval-metric-card"><Statistic title="批处理" value={reviewableBatch.length} prefix={<FileTextOutlined />} suffix="项" /></Card></Col>
      <Col xs={24} sm={8}><Card className="approval-metric-card"><Statistic title="自愈动作" value={pendingSelfHealing.length} prefix={<ThunderboltOutlined />} suffix="项" /></Card></Col>
    </Row>
    <Alert showIcon type={reviewCount ? 'warning' : 'success'} message={reviewCount ? `当前有 ${reviewCount} 项审批等待处理` : '当前没有等待你处理的审批'} description="批处理申请人不能审批自己提交的任务；每次批准或拒绝都会记录到审计日志。" />
    {!canApproveBatch && !canApproveSelfHealing && <Alert showIcon type="info" message="当前账号只有查看权限" description="你可以查看审批状态，但没有批准或拒绝权限。请联系管理员分配批处理执行或自愈管理权限。" />}
    <Card className="approval-queue-card">
      <Flex className="approval-queue-toolbar" justify="space-between" align="center" gap={12} wrap="wrap">
        <Segmented value={queueView} onChange={(value) => setQueueView(value as QueueView)} options={queueOptions} />
        <Segmented size="small" value={kind} onChange={(value) => setKind(value as ApprovalKind)} options={[{ label: '全部类型', value: 'all', icon: <FilterOutlined /> }, { label: '批处理', value: 'batch', icon: <FileTextOutlined /> }, { label: '自愈', value: 'selfHealing', icon: <ThunderboltOutlined /> }]} />
      </Flex>
      {queueView === 'submitted' && <Alert type="info" showIcon style={{ marginBottom: 16 }} message="这些任务由你提交，等待拥有审批权限的其他账号处理。" />}
      {queueView === 'review' && visibleBatch.length > 0 && <Table rowKey="id" columns={batchColumns} dataSource={visibleBatch} loading={loading} pagination={{ pageSize: 10 }} />}
      {queueView === 'review' && visibleSelfHealing.length > 0 && <Table className={visibleBatch.length ? 'approval-table-spaced' : undefined} rowKey="id" columns={selfHealingColumns} dataSource={visibleSelfHealing} loading={loading} pagination={{ pageSize: 10 }} />}
      {queueView === 'submitted' && visibleBatch.length > 0 && <Table rowKey="id" columns={batchColumns} dataSource={visibleBatch} loading={loading} pagination={{ pageSize: 10 }} />}
      {!visibleBatch.length && !visibleSelfHealing.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={queueView === 'review' ? '当前筛选下没有待处理审批' : '你暂时没有提交中的审批任务'} />}
    </Card>
  </Space>
}
