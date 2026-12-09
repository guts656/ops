import { Alert, Button, Card, Col, Input, Row, Select, Space, Statistic, Switch, Table, Tag, Typography } from 'antd'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { http, getErrorMessage } from '../api/http'
import { useAuthStore } from '../stores/authStore'
import { PERMISSIONS } from '../config/permissions'
import { formatShanghaiTime } from '../utils/time'
import type { CoverageState, MonitoringCoverage as Coverage } from '../types/monitoringCoverage'

const labels: Record<CoverageState, string> = { healthy: '正常', missing: '未上报', stale: '数据过期 / 时间异常', error: '异常', unconfigured: '未配置', partial: '部分覆盖', maintenance: '维护中' }
const metricLabels: Record<string, string> = { cpu: 'CPU', memory: '内存', disk: '磁盘' }
function State({ value }: { value: CoverageState }) { return <Tag color={value === 'healthy' ? 'green' : value === 'maintenance' ? 'default' : value === 'error' ? 'red' : 'orange'}>{labels[value]}</Tag> }
const time = (value: string | null) => value ? formatShanghaiTime(value) : '从未上报'

export function MonitoringCoverage() {
  const allowed = useAuthStore((state) => state.hasPermission(PERMISSIONS.HOSTS_VIEW) && state.hasPermission(PERMISSIONS.LOGS_VIEW))
  const [data, setData] = useState<Coverage>()
  const [loading, setLoading] = useState(false)
  const [refreshIndex, setRefreshIndex] = useState(0)
  const [error, setError] = useState<string>()
  const [keyword, setKeyword] = useState('')
  const [group, setGroup] = useState<string>()
  const [kind, setKind] = useState<string>()
  const [onlyAttention, setOnlyAttention] = useState(false)
  useEffect(() => {
    if (!allowed) return
    let active = true
    let busy = false
    const load = async () => {
      if (busy) return
      busy = true
      setLoading(true)
      try { const response = await http.get<{ data: Coverage }>('/platform-operations/monitoring-coverage'); if (active) { setData(response.data.data); setError(undefined) } }
      catch (e) { if (active) setError(getErrorMessage(e, '加载监控覆盖失败')) }
      finally { busy = false; if (active) setLoading(false) }
    }
    void load()
    const timer = window.setInterval(() => void load(), 30_000)
    return () => { active = false; clearInterval(timer) }
  }, [allowed, refreshIndex])
  if (!allowed) return <Alert type="info" message="需要主机查看及日志查看权限才能查看监控覆盖。" />
  const rows = (data?.hosts || []).filter((host) => (group === undefined || host.group === group) && (!onlyAttention || host.needsAttention)
    && (!keyword.trim() || [host.ip, host.hostname, host.owner, host.group].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
    && (!kind || (kind === 'maintenance' ? host.maintenance : !host.maintenance && (kind === 'metrics' ? host.metrics !== 'healthy' : kind === 'logs' ? host.logs !== 'healthy' : host.rules !== 'healthy'))))
  const summary = data?.summary
  const ratio = (count?: number) => summary?.active ? `${count} / ${summary.active}` : '无检查对象'
  return <Space direction="vertical" size="large" style={{ width: '100%' }}>
    <Alert showIcon type="info" message="监控配置与数据覆盖" description="以全部非维护纳管主机为统计范围；资源指标有效期 5 分钟，日志状态有效期 10 分钟。未配置日志采集表示需求待确认，不直接判断主机故障。资源规则检查 CPU、内存、磁盘的启用规则配置，不代表规则当前正在执行或资源使用率正常。" />
    {error && <Alert type="error" showIcon message={error} description={data ? '下方保留上次成功获取的数据，请注意更新时间。' : undefined} />}
    <Space wrap><Button loading={loading} onClick={() => setRefreshIndex((value) => value + 1)}>刷新覆盖</Button><Typography.Text type="secondary">{data ? `更新于 ${formatShanghaiTime(data.generatedAt)} · 共 ${summary!.total} 台，维护中 ${summary!.maintenance} 台 · 每 30 秒刷新` : '正在加载覆盖数据'}</Typography.Text></Space>
    <Row gutter={[16, 16]}>
      <Col xs={24} md={6}><Card><Statistic title="资源指标有效" value={data ? ratio(summary?.freshMetrics) : '—'} /></Card></Col>
      <Col xs={24} md={6}><Card><Statistic title="日志路径规则已配置" value={data ? ratio(summary?.logConfigured) : '—'} /><Typography.Text type="secondary">配置且正常上报 {summary?.healthyLogs ?? '—'} 台；未配置待确认 {summary?.unconfiguredLogs ?? '—'} 台</Typography.Text></Card></Col>
      <Col xs={24} md={6}><Card><Statistic title="三项资源告警规则已覆盖" value={data ? ratio(summary?.fullRules) : '—'} /></Card></Col>
      <Col xs={24} md={6}><Card><Statistic title="需检查 / 确认的主机" value={summary?.attention ?? '—'} /><Typography.Text type="secondary">按主机去重，含未配置待确认</Typography.Text></Card></Col>
    </Row>
    <Card title="主机覆盖明细">
      <Space wrap style={{ marginBottom: 16 }}>
        <Input aria-label="搜索覆盖主机" placeholder="IP / 主机 / 负责人 / 主机组" allowClear value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 250 }} />
        <Select aria-label="主机组筛选" placeholder="全部主机组" allowClear value={group} onChange={setGroup} style={{ width: 160 }} options={[...new Set(data?.hosts.map((host) => host.group) || [])].map((value) => ({ value, label: value || '未分组' }))} />
        <Select placeholder="全部检查项" allowClear value={kind} onChange={setKind} style={{ width: 180 }} options={[{ value: 'metrics', label: '资源指标缺口' }, { value: 'logs', label: '日志缺口 / 待确认' }, { value: 'rules', label: '资源规则缺口' }, { value: 'maintenance', label: '维护中' }]} />
        <Switch checked={onlyAttention} onChange={setOnlyAttention} />只看需检查 / 确认
        <Typography.Text type="secondary">筛选 {rows.length} 台；上方汇总始终为全部主机</Typography.Text>
      </Space>
      <Table rowKey="id" loading={loading} dataSource={rows} pagination={{ pageSize: 20, showSizeChanger: true }} scroll={{ x: 1150 }} columns={[
        { title: '主机', render: (_, row) => <Space direction="vertical" size={0}><Link to={`/hosts/${encodeURIComponent(row.id)}`}>{row.hostname || row.ip}</Link><span>{row.ip}</span></Space> },
        { title: '主机组 / 负责人', render: (_, row) => `${row.group || '未分组'} / ${row.owner || '未指定'}` },
        { title: '资源指标', render: (_, row) => <Space direction="vertical" size={0}><State value={row.metrics} /><Typography.Text type="secondary">{time(row.lastMetricAt)}</Typography.Text></Space> },
        { title: '日志采集', render: (_, row) => <Space direction="vertical" size={0}><State value={row.logs} /><span>{row.logs === 'unconfigured' ? '未匹配启用路径规则，需求待确认' : time(row.lastLogAt)}</span>{row.logError && <Typography.Text type="danger">{row.logError}</Typography.Text>}</Space> },
        { title: '资源告警规则', render: (_, row) => <Space direction="vertical" size={0}><State value={row.rules} /><span>{row.missingMetrics.length ? `未覆盖：${row.missingMetrics.map((key) => metricLabels[key]).join('、')}` : 'CPU、内存、磁盘均已配置'}</span><Typography.Text type="secondary">{row.ruleNames.join('、')}</Typography.Text></Space> },
        { title: '操作', render: (_, row) => <Space direction="vertical"><Link to={`/hosts/${encodeURIComponent(row.id)}`}>主机与采集详情</Link><Link to="/log-monitoring">查看监控规则</Link></Space> },
      ]} />
    </Card>
  </Space>
}
