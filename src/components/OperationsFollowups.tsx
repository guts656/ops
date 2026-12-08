import { Alert, Button, Card, Descriptions, Space, Table, Tag, Typography } from 'antd'
import { Link } from 'react-router-dom'
import type { OperationsFollowups as Followups } from '../types/platformOperations'
import { formatShanghaiTime } from '../utils/time'

const labels: Record<string, string> = { disabled: '未启用', running: '执行中', unscheduled: '未安排时间', overdue: '超期未执行', scheduled: '已安排', failed: '异常', stopped: '调度未启动', pending: '待首次同步', healthy: '正常', stale: '调度心跳过期', starting: '启动中', passed: '通过', warning: '需关注', no_data: '数据不足', skipped: '无检查对象' }
function State({ value }: { value: string }) {
  return <Tag color={['failed', 'stopped', 'overdue', 'unscheduled', 'stale'].includes(value) ? 'red' : ['warning', 'no_data', 'pending', 'starting'].includes(value) ? 'orange' : value === 'running' ? 'processing' : ['healthy', 'passed'].includes(value) ? 'green' : 'default'}>{labels[value] || value}</Tag>
}
const time = (value?: string | null) => value ? formatShanghaiTime(value) : '暂无'
const batchLink = (id: string) => <Link to={`/batch-jobs?jobId=${encodeURIComponent(id)}`}>查看任务</Link>

export function OperationsFollowups({ data, error, onRetry }: { data?: Followups; error?: string; onRetry: () => void }) {
  return <Space direction="vertical" size="large" style={{ width: '100%' }}>
    {error && <Alert type="error" showIcon message="运行跟踪数据刷新失败" description={`${error}${data ? '；下方保留上次成功加载的数据。' : ''}`} action={<Button onClick={onRetry}>重试</Button>} />}
    {data && <Typography.Text type="secondary">运行跟踪更新于 {time(data.generatedAt)}；每 30 秒自动刷新。</Typography.Text>}
    {data?.inspection && <Card title="每日巡检调度" extra={<Link to="/inspection">巡检设置与历史</Link>}>
      <Space wrap style={{ marginBottom: 12 }}>
        <span>调度程序：<State value={data.inspection.scheduler?.health || 'stopped'} /></span>
        <span>最近成功扫描：{time(data.inspection.scheduler?.lastSucceededAt)}</span>
      </Space>
      {data.inspection.scheduler?.lastError && <Alert type="error" message={data.inspection.scheduler.lastError} />}
      <Typography.Paragraph type="secondary">调度状态与巡检结果分别展示。超过计划时间 {data.inspection.overdueMinutes} 分钟尚未启动显示超期；执行中不代表检查通过。全部定时关闭时无需执行。</Typography.Paragraph>
      <Table size="small" rowKey="id" dataSource={data.inspection.templates} pagination={{ pageSize: 5 }} scroll={{ x: 850 }} columns={[
        { title: '模板', dataIndex: 'name' },
        { title: '每日时间（北京）', dataIndex: 'dailyTime', width: 150 },
        { title: '调度状态', dataIndex: 'state', render: (value) => <State value={value} /> },
        { title: '下次执行', dataIndex: 'nextRunAt', render: time },
        { title: '最近定时执行', dataIndex: 'lastScheduledAt', render: time },
        { title: '最近检查结果', render: (_, row) => row.latestRun ? <Space direction="vertical" size={0}><State value={row.latestRun.status} /><Typography.Text type="secondary">{row.latestRun.summary}</Typography.Text></Space> : '暂无' },
      ]} />
    </Card>}
    {data?.plane && <Card title="Plane 变更同步" extra={<Link to="/external-changes">查看变更单</Link>}>
      <Descriptions size="small" column={{ xs: 1, md: 2 }}>
        <Descriptions.Item label="同步状态"><State value={data.plane.state} /></Descriptions.Item>
        <Descriptions.Item label="同步计划">{data.plane.schedule}</Descriptions.Item>
        <Descriptions.Item label="最近同步数据时间">{time(data.plane.lastSuccessAt)}</Descriptions.Item>
        <Descriptions.Item label="下次计划同步">{time(data.plane.nextScheduledAt)}</Descriptions.Item>
        <Descriptions.Item label="最近开始">{time(data.plane.lastStartedAt)}</Descriptions.Item>
        <Descriptions.Item label="最近结束">{time(data.plane.lastFinishedAt)}</Descriptions.Item>
        <Descriptions.Item label="当前进度">{data.plane.running ? `${data.plane.phase} · ${data.plane.scanned}/${data.plane.total}，匹配 ${data.plane.matched} 项` : '当前没有同步任务执行中'}</Descriptions.Item>
        <Descriptions.Item label="收集成员">{data.plane.memberCount} 人</Descriptions.Item>
      </Descriptions>
      {(data.plane.schedulerError || data.plane.lastError) && <Alert showIcon type="warning" message="最近同步存在问题" description={[data.plane.schedulerError, data.plane.lastError].filter(Boolean).join('；')} />}
      <Typography.Text type="secondary">部分同步可能更新数据时间，同时仍有错误，请结合错误说明判断完整性。重启后保留最近结果；实时进度属于当前服务实例。</Typography.Text>
    </Card>}
    {data?.batch && <Card title="批处理异常待办" extra={<Link to="/batch-jobs">批处理中心</Link>}>
      <Alert showIcon type={data.batch.unknownCount || data.batch.pendingCount ? 'warning' : 'success'} message={`结果待确认 ${data.batch.unknownCount} 个目标 · 长期待审批 ${data.batch.pendingCount} 个任务`} description={`待审批超过 ${data.batch.approvalOverdueHours} 小时纳入提醒。结果未知需要人工核对，不代表远端已停止；不自动重试或执行。每类展示最早 ${data.batch.previewLimit} 条。`} />
      <Typography.Title level={5}>结果待确认</Typography.Title>
      <Table size="small" rowKey="id" dataSource={data.batch.unknown} pagination={{ pageSize: 5 }} scroll={{ x: 850 }} columns={[
        { title: '任务', dataIndex: 'name' }, { title: '主机', render: (_, row) => `${row.hostname} · ${row.hostIp}` },
        { title: '执行人', dataIndex: 'operator' }, { title: '最近更新', dataIndex: 'updatedAt', render: time },
        { title: '待确认原因', render: (_, row) => row.rollbackStatus === 'unknown' ? '回滚结果未知，请核对远端状态' : row.summary },
        { title: '操作', render: (_, row) => batchLink(row.jobId) },
      ]} />
      <Typography.Title level={5}>长期待审批</Typography.Title>
      <Table size="small" rowKey="id" dataSource={data.batch.pending} pagination={{ pageSize: 5 }} scroll={{ x: 650 }} columns={[
        { title: '任务', dataIndex: 'name' }, { title: '申请人', dataIndex: 'operator' },
        { title: '申请时间', dataIndex: 'createdAt', render: time }, { title: '说明', dataIndex: 'summary' },
        { title: '操作', render: (_, row) => batchLink(row.id) },
      ]} />
      <Typography.Text type="secondary">这里只展示既有任务状态。审批完成后待审批记录自动退出；结果未知记录需原任务状态被核实更新后才退出。</Typography.Text>
    </Card>}
    {data && !data.inspection && !data.batch && <Alert type="info" message="需要巡检查看或批处理查看权限才能查看运行跟踪明细。" />}
  </Space>
}
