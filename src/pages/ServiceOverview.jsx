import { ArrowLeftOutlined, ArrowRightOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Empty, Input, Select, Space, Spin, Table, Tabs, Tag, Typography } from 'antd'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getErrorMessage, http } from '../api/http'
import { formatShanghaiTime } from '../utils/time'
import './ServiceOverview.css'

const kindLabels = { service: '主机服务', container: '容器服务' }
const stateColors = { running: 'green', attention: 'orange', stale: 'default', unknown: 'default' }
const query = (path, values) => `${path}?${new URLSearchParams(values)}`
const detailPath = (kind, id) => `/services/${kind}/${encodeURIComponent(id)}`

function useServiceData(path) {
  const [result, setResult] = useState({ loading: true })
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setResult({ loading: true })
    http.get(path, { signal: controller.signal })
      .then(response => { if (!controller.signal.aborted) setResult({ data: response.data.data, loading: false }) })
      .catch(error => {
        if (!controller.signal.aborted) setResult({ error: getErrorMessage(error, '服务数据加载失败'), loading: false })
      })
    return () => controller.abort()
  }, [path, revision])
  return { ...result, reload: () => setRevision(previous => previous + 1) }
}

function InstanceCounts({ running, attention, unknown }) {
  return <Space size={6} wrap>
    <Tag color="green">运行 {running}</Tag>
    {attention > 0 && <Tag color="orange">需关注 {attention}</Tag>}
    {unknown > 0 && <Tag>状态未确认 {unknown}</Tag>}
  </Space>
}

export function ServiceDirectory() {
  const { data, loading, error, reload } = useServiceData('/services')
  const [search, setSearch] = useState('')
  const [systemId, setSystemId] = useState()
  const rows = (data ?? []).filter(row => (!systemId || row.system.id === systemId) && row.name.toLowerCase().includes(search.trim().toLowerCase()))
  const systems = [...new Map((data ?? []).map(row => [row.system.id, { label: row.system.name, value: row.system.id }])).values()]
  const columns = [
    { title: '服务', dataIndex: 'name', render: (value, row) => <Link to={detailPath(row.kind, row.id)}>{value}</Link> },
    { title: '来源', dataIndex: 'kind', render: value => kindLabels[value], width: 120 },
    { title: '系统标签', dataIndex: ['system', 'name'], width: 190, render: value => <Tag>{value}</Tag> },
    { title: '实例状态', render: (_, row) => <InstanceCounts {...row} />, width: 240 },
    { title: '', width: 60, render: (_, row) => <Link to={detailPath(row.kind, row.id)} aria-label={`打开 ${row.name} 服务详情`}><ArrowRightOutlined /></Link> },
  ]
  return <div className="service-overview">
    <div className="service-overview-header">
      <div><Typography.Title level={3}>服务目录</Typography.Title><Typography.Text type="secondary">{data?.length ?? '—'} 个服务</Typography.Text></div>
      <Button icon={<ReloadOutlined />} onClick={reload} loading={loading}>刷新</Button>
    </div>
    {error && <Alert type="error" showIcon message={error} />}
    <Card>
      <div className="service-overview-toolbar">
        <Input prefix={<SearchOutlined />} placeholder="搜索服务名称" value={search} onChange={event => setSearch(event.target.value)} allowClear />
        <Select aria-label="按系统标签筛选" placeholder="全部系统标签" value={systemId} onChange={setSystemId} options={systems} allowClear showSearch optionFilterProp="label" />
      </div>
      <Table size="middle" rowKey={row => `${row.kind}:${row.id}`} loading={loading} columns={columns} dataSource={rows} scroll={{ x: 720 }} pagination={{ pageSize: 20, hideOnSinglePage: true }} />
    </Card>
  </div>
}

function Logs({ rows, instances }) {
  const names = new Map(instances.map(row => [row.host.id, row.host.hostname]))
  return <Table size="small" rowKey="id" dataSource={rows} pagination={false} locale={{ emptyText: '最近 1 小时暂无匹配日志' }} scroll={{ x: 670 }} columns={[
    { title: '时间', dataIndex: 'timestamp', width: 165, render: formatShanghaiTime },
    { title: '主机', dataIndex: 'hostId', width: 105, render: value => names.get(value) ?? '—' },
    { title: '级别', dataIndex: 'level', width: 85, render: value => <Tag color={value === 'ERROR' ? 'red' : value === 'WARN' ? 'orange' : undefined}>{value}</Tag> },
    { title: '消息', dataIndex: 'message', render: value => <span className="service-overview-log">{value}</span> },
  ]} />
}

function safeExternalLink(value) {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}

export default function ServiceDetail() {
  const { kind, id } = useParams()
  const { data, loading, error, reload } = useServiceData(`/services/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`)
  const instanceColumns = [
    { title: '实例', dataIndex: 'instanceName', render: (value, row) => <div><Typography.Text strong>{value}</Typography.Text><div><Typography.Text type="secondary">{row.image || (row.port ? `${row.protocol || '端口'} ${row.port}` : row.source)}</Typography.Text></div></div> },
    { title: '主机', width: 165, render: (_, row) => <div><Link to={`/hosts/${encodeURIComponent(row.host.id)}`}>{row.host.hostname}</Link><div>{row.host.ip}</div></div> },
    { title: '采集状态', width: 125, render: (_, row) => <Tag color={stateColors[row.state]}>{row.state === 'stale' ? '状态未确认' : row.status || '未知'}</Tag> },
    { title: '版本 / 重启', width: 135, render: (_, row) => row.version || (row.restartCount == null ? '—' : `重启 ${row.restartCount} 次`) },
    { title: '最近上报', dataIndex: 'lastReportedAt', width: 170, render: formatShanghaiTime },
    ...(data?.logs != null ? [{ title: '', width: 85, render: (_, row) => <Link to={query('/logs', { hostId: row.host.id, service: row.kind === 'container' ? `container:${row.instanceName}` : row.instanceName })}>查日志</Link> }] : []),
  ]
  const tabs = []
  if (data?.logs) tabs.push({ key: 'logs', label: '最近日志 · 1 小时', children: <Logs rows={data.logs} instances={data.instances} /> })
  if (data?.alerts) tabs.push({
    key: 'alerts', label: `相关告警 · ${data.alerts.length}`,
    children: <Table size="small" rowKey="id" dataSource={data.alerts} pagination={false} locale={{ emptyText: '暂无已关联告警' }} scroll={{ x: 540 }} columns={[
      { title: '最近发生', dataIndex: 'lastOccurrenceAt', width: 165, render: (value, row) => formatShanghaiTime(value || row.createdAt) },
      { title: '告警', render: (_, row) => <div><Link to={query('/alerts', { service: row.service, keyword: row.title || row.content.slice(0, 80) })}>{row.title || row.service}</Link><div className="service-overview-log">{row.content}</div></div> },
      { title: '级别与状态', width: 160, render: (_, row) => <Space wrap><Tag color="orange">{row.level}</Tag><Tag>{row.status}</Tag></Space> },
    ]} />,
  })
  if (data?.nodes) tabs.push({
    key: 'topology', label: '拓扑与 BO 配置',
    children: data.nodes.length ? <div className="service-overview-links">{data.nodes.map(node => (
      <div key={node.id}>
        <Link to={query('/topology', { topologyId: node.topologyId, nodeId: node.id })}>{node.topology.name} / {node.name}</Link>
        <Typography.Text type="secondary">{node.boSetting ? `BO ${node.boSetting.environment} · ${node.boSetting.service} · ${node.boSetting.version}` : '未绑定 BO 配置'}</Typography.Text>
      </div>
    ))}</div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无关联拓扑节点。可在结构化拓扑中同步服务实例。" />,
  })
  if (data?.changes) tabs.push({
    key: 'changes', label: '实例所在主机的变更 · 30 天',
    children: <Table size="small" rowKey="id" dataSource={data.changes} pagination={false} locale={{ emptyText: '暂无关联 Plane 的主机批处理记录' }} scroll={{ x: 540 }} columns={[
      { title: '执行时间', dataIndex: 'startedAt', width: 165, render: formatShanghaiTime },
      { title: 'Plane 变更', render: (_, row) => {
        const change = row.externalChange
        const href = safeExternalLink(change?.url)
        const title = change ? `${change.externalKey} · ${change.title}` : '—'
        return href ? <a href={href} target="_blank" rel="noreferrer">{title}</a> : title
      } },
      { title: '批处理', dataIndex: 'name' },
      { title: '执行状态', dataIndex: 'status', width: 110, render: value => <Tag>{value}</Tag> },
    ]} />,
  })
  const counts = data?.instances.reduce((result, row) => {
    if (row.state === 'running') result.running += 1
    else if (row.state === 'attention') result.attention += 1
    else result.unknown += 1
    return result
  }, { running: 0, attention: 0, unknown: 0 })

  return <Spin spinning={loading}><div className="service-overview">
    <Link to="/services"><ArrowLeftOutlined /> 返回服务目录</Link>
    {error && <Alert type="error" showIcon message={error} action={<Button onClick={reload}>重试</Button>} />}
    {data && <>
      <div className="service-overview-header">
        <div><Typography.Title level={3}>{data.name}</Typography.Title><Typography.Text type="secondary">{data.system.name} · {kindLabels[data.kind]} · {data.instances.length} 个实例</Typography.Text></div>
        <Button icon={<ReloadOutlined />} onClick={reload}>刷新</Button>
      </div>
      <Card title="运行实例" extra={<InstanceCounts {...counts} />}>
        <Table size="small" rowKey="id" dataSource={data.instances} columns={instanceColumns} pagination={{ pageSize: 10, hideOnSinglePage: true }} scroll={{ x: 780 }} />
      </Card>
      {tabs.length > 0 && <Card><Tabs items={tabs} /></Card>}
    </>}
  </div></Spin>
}
