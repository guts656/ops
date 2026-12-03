import { LineChartOutlined, ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Descriptions, Drawer, Empty, Flex, Input, Pagination, Progress, Select, Space, Table, Tag, Typography, message } from 'antd'
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table'
import * as echarts from 'echarts'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { queryCapacityPlanning } from '../api/capacity'
import { getErrorMessage } from '../api/http'
import type { CapacityHostForecast, CapacityMetric, CapacityMetricForecast, CapacityQuery, CapacityQueryResult, CapacityRisk } from '../types/capacity'
import { formatShanghaiTime } from '../utils/time'

const metricMeta: Record<CapacityMetric, { label: string; color: string }> = {
  cpu: { label: 'CPU', color: '#1677ff' },
  memory: { label: '内存', color: '#20a875' },
  disk: { label: '磁盘', color: '#dba433' },
}
const riskMeta: Record<CapacityRisk, { label: string; color: string }> = {
  critical: { label: '紧急', color: 'red' },
  warning: { label: '需规划', color: 'gold' },
  normal: { label: '正常', color: 'green' },
  unknown: { label: '待采样', color: 'default' },
}
const qualityText = {
  ready: '趋势稳定，可估算高水位时间',
  insufficient: '完整采样日不足 7 天，暂不预测',
  volatile: '历史波动较大，暂不预测',
  flat: '未见持续增长趋势',
  stale: '最近 48 小时无新指标，暂不预测',
}

function CapacityTrend({ host, metric }: { host: CapacityHostForecast; metric: CapacityMetric }) {
  const chartRef = useRef<HTMLDivElement>(null)
  const forecast = host.metrics[metric]
  useEffect(() => {
    if (!chartRef.current || !host.history.length) return undefined
    const chart = echarts.init(chartRef.current)
    const history = host.history.filter((point) => point.samples >= 4)
    const dates = history.map((point) => point.date.slice(0, 10))
    const values: Array<number | null> = history.map((point) => Number(point[metric].toFixed(1)))
    const prediction = Array<number | null>(values.length).fill(null)
    if (forecast.quality === 'ready' && forecast.daysTo90 && forecast.reaches90At && values.length) {
      prediction[values.length - 1] = values[values.length - 1]
      dates.push(forecast.reaches90At.slice(0, 10))
      values.push(null)
      prediction.push(90)
    }
    chart.setOption({
      grid: { left: 42, right: 22, top: 28, bottom: 42 },
      tooltip: { trigger: 'axis' },
      xAxis: { type: 'category', data: dates, axisLabel: { color: '#9daabc', hideOverlap: true } },
      yAxis: { type: 'value', min: 0, max: 100, axisLabel: { formatter: '{value}%', color: '#9daabc' }, splitLine: { lineStyle: { color: '#344252' } } },
      series: [
        { type: 'line', name: '日峰值', data: values, symbol: 'circle', symbolSize: 5, lineStyle: { color: metricMeta[metric].color, width: 2 }, itemStyle: { color: metricMeta[metric].color }, markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: '#e05f60', type: 'dashed' }, data: [{ yAxis: 90 }] } },
        { type: 'line', name: '趋势估算', data: prediction, connectNulls: false, lineStyle: { color: '#e05f60', type: 'dashed', width: 2 }, itemStyle: { color: '#e05f60' } },
      ],
    })
    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(chartRef.current)
    return () => { observer.disconnect(); chart.dispose() }
  }, [forecast, host.history, metric])
  if (!host.history.length) return <Empty description="暂无资源采样" />
  return <div ref={chartRef} style={{ width: '100%', height: 290 }} />
}

function MetricDetail({ host, metric }: { host: CapacityHostForecast; metric: CapacityMetric }) {
  const forecast = host.metrics[metric]
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Descriptions bordered size="small" column={{ xs: 1, sm: 2 }}>
        <Descriptions.Item label="当前">{forecast.current}%</Descriptions.Item>
        <Descriptions.Item label="最近完整日峰值">{forecast.recentPeak?.toFixed(1) ?? '-'}%</Descriptions.Item>
        <Descriptions.Item label="日增长">{forecast.dailyGrowth === undefined ? '-' : `${forecast.dailyGrowth > 0 ? '+' : ''}${forecast.dailyGrowth}%`}</Descriptions.Item>
        <Descriptions.Item label="趋势拟合度">{forecast.confidence === undefined ? '-' : `${Math.round(forecast.confidence * 100)}%`}</Descriptions.Item>
        <Descriptions.Item label="到达 90%">{forecast.daysTo90 === undefined ? '-' : forecast.daysTo90 === 0 ? '已达到' : `约 ${forecast.daysTo90} 天`}</Descriptions.Item>
        <Descriptions.Item label="预计日期">{forecast.reaches90At ? formatShanghaiTime(forecast.reaches90At).slice(0, 10) : '-'}</Descriptions.Item>
      </Descriptions>
      <Alert showIcon type={forecast.quality === 'ready' || forecast.quality === 'flat' ? 'info' : 'warning'} message={forecast.quality === 'ready' && forecast.daysTo90 === undefined ? '趋势稳定，预计一年内不会到达 90%' : qualityText[forecast.quality]} />
      <CapacityTrend host={host} metric={metric} />
    </Space>
  )
}

function MetricCell({ forecast, metric }: { forecast: CapacityMetricForecast; metric: CapacityMetric }) {
  const displayed = forecast.recentPeak ?? forecast.current
  return <div style={{ width: 130 }}>
    <Flex justify="space-between"><Typography.Text strong>{forecast.current}%</Typography.Text><Typography.Text type="secondary">峰值 {forecast.recentPeak?.toFixed(0) ?? '-'}%</Typography.Text></Flex>
    <Progress percent={displayed} showInfo={false} size="small" strokeColor={forecast.risk === 'critical' ? '#df5a5a' : forecast.risk === 'warning' ? '#dba433' : metricMeta[metric].color} />
  </div>
}

export default function CapacityPlanning() {
  const [result, setResult] = useState<CapacityQueryResult>()
  const [loading, setLoading] = useState(false)
  const [filters, setFilters] = useState<CapacityQuery>({ page: 1, pageSize: 20 })
  const [selected, setSelected] = useState<CapacityHostForecast>()
  const [detailMetric, setDetailMetric] = useState<CapacityMetric>('disk')

  useEffect(() => {
    let active = true
    setLoading(true)
    queryCapacityPlanning(filters)
      .then((data) => { if (active) setResult(data) })
      .catch((error) => { if (active) message.error(getErrorMessage(error, '加载容量规划失败')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [filters])

  const updateFilters = (values: Partial<CapacityQuery>) => setFilters((current) => ({ ...current, ...values, page: 1 }))
  const openDetails = (host: CapacityHostForecast) => { setSelected(host); setDetailMetric(host.leadMetric ?? 'disk') }
  const columns: ColumnsType<CapacityHostForecast> = [
    { title: '主机', width: 195, render: (_, host) => <Space direction="vertical" size={0}><Link to={`/hosts/${host.id}`}>{host.hostname}</Link><Typography.Text type="secondary">{host.ip} · {host.group}</Typography.Text></Space> },
    ...(['cpu', 'memory', 'disk'] as CapacityMetric[]).map((metric) => ({ title: metricMeta[metric].label, width: 155, render: (_: unknown, host: CapacityHostForecast) => <MetricCell forecast={host.metrics[metric]} metric={metric} /> })),
    { title: '风险', width: 95, render: (_, host) => <Tag color={riskMeta[host.risk].color}>{riskMeta[host.risk].label}</Tag> },
    { title: '建议', dataIndex: 'recommendation', width: 330, ellipsis: true },
    { title: '最近采样', width: 170, render: (_, host) => host.lastMetricAt ? formatShanghaiTime(host.lastMetricAt) : '-' },
    { title: '', width: 70, fixed: 'right', render: (_, host) => <Button type="text" icon={<LineChartOutlined />} title="查看容量趋势" aria-label={`查看 ${host.hostname} 容量趋势`} onClick={() => openDetails(host)} /> },
  ]

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Flex justify="space-between" align="center" gap="middle" wrap>
        <div><Typography.Title level={3} style={{ marginBottom: 4 }}>容量规划</Typography.Title><Typography.Text type="secondary">最近 30 个完整日的 CPU/内存 95 分位与磁盘峰值 · 预计到达 90% 高水位</Typography.Text></div>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => setFilters((current) => ({ ...current }))}>刷新</Button>
      </Flex>
      <Alert type="info" showIcon message="预测仅用于规划" description="至少 7 个有效采样日、最近 48 小时有上报且增长趋势稳定时才给出日期；CPU 和内存的瞬时峰值可能随业务负载变化。" />
      <Flex gap={0} wrap style={{ borderBlock: '1px solid #344252', paddingBlock: 14 }}>
        {(['critical', 'warning', 'normal', 'unknown'] as CapacityRisk[]).map((risk) => <div key={risk} style={{ minWidth: 130, flex: '1 1 130px', paddingInline: 16, borderLeft: `3px solid ${risk === 'critical' ? '#df5a5a' : risk === 'warning' ? '#dba433' : risk === 'normal' ? '#20a875' : '#8994a5'}` }}><Typography.Text type="secondary">{riskMeta[risk].label}</Typography.Text><Typography.Title level={4} style={{ margin: 0 }}>{result?.summary[risk] ?? '-'}</Typography.Title></div>)}
      </Flex>
      <Flex gap="small" wrap>
        <Input.Search allowClear placeholder="主机名或 IP" style={{ width: 240 }} onSearch={(value) => updateFilters({ keyword: value.trim() || undefined })} />
        <Select allowClear placeholder="全部主机组" style={{ width: 180 }} value={filters.group} options={result?.groups.map((group) => ({ label: group, value: group }))} onChange={(group) => updateFilters({ group })} />
        <Select allowClear placeholder="全部风险" style={{ width: 145 }} value={filters.risk} options={(Object.entries(riskMeta) as [CapacityRisk, { label: string; color: string }][]).map(([value, meta]) => ({ value, label: meta.label }))} onChange={(risk) => updateFilters({ risk })} />
      </Flex>
      <div className="capacity-desktop-table"><Table rowKey="id" loading={loading} dataSource={result?.data ?? []} columns={columns} scroll={{ x: 1250 }} pagination={{ current: result?.page ?? 1, pageSize: result?.pageSize ?? 20, total: result?.total ?? 0, showSizeChanger: true, pageSizeOptions: [20, 50, 100], showTotal: (total) => `共 ${total} 台主机` }} onChange={(pagination: TablePaginationConfig) => setFilters((current) => ({ ...current, page: pagination.current ?? 1, pageSize: pagination.pageSize ?? 20 }))} /></div>
      <div className="capacity-mobile-list">
        {(result?.data ?? []).map((host) => <div className="capacity-mobile-item" key={host.id}>
          <Flex align="center" justify="space-between" gap="small">
            <div><Link to={`/hosts/${host.id}`}>{host.hostname}</Link><div><Typography.Text type="secondary">{host.ip} · {host.group}</Typography.Text></div></div>
            <Button type="text" icon={<LineChartOutlined />} title="查看容量趋势" aria-label={`查看 ${host.hostname} 容量趋势`} onClick={() => openDetails(host)} />
          </Flex>
          <Flex gap="small" wrap style={{ marginTop: 12 }}>
            {(['cpu', 'memory', 'disk'] as CapacityMetric[]).map((metric) => <div className="capacity-mobile-metric" key={metric}><Typography.Text type="secondary">{metricMeta[metric].label}</Typography.Text><Typography.Text strong>{host.metrics[metric].current}%</Typography.Text></div>)}
          </Flex>
          <Flex align="start" gap="small" style={{ marginTop: 12 }}><Tag color={riskMeta[host.risk].color}>{riskMeta[host.risk].label}</Tag><Typography.Text>{host.recommendation}</Typography.Text></Flex>
        </div>)}
        {!loading && !result?.data.length && <Empty description="暂无匹配主机" />}
        <Pagination size="small" current={result?.page ?? 1} pageSize={result?.pageSize ?? 20} total={result?.total ?? 0} onChange={(page) => setFilters((current) => ({ ...current, page }))} />
      </div>
      <Drawer title={selected ? `${selected.hostname} · 容量趋势` : '容量趋势'} open={Boolean(selected)} width="min(720px, 100vw)" onClose={() => setSelected(undefined)}>
        {selected && <Space direction="vertical" size="large" style={{ width: '100%' }}>
          <Alert showIcon type={selected.risk === 'critical' ? 'error' : selected.risk === 'warning' ? 'warning' : 'info'} message={selected.recommendation} />
          <Flex gap="small" wrap>{(['cpu', 'memory', 'disk'] as CapacityMetric[]).map((metric) => <Button key={metric} type={detailMetric === metric ? 'primary' : 'default'} onClick={() => setDetailMetric(metric)}>{metricMeta[metric].label}</Button>)}</Flex>
          <MetricDetail host={selected} metric={detailMetric} />
        </Space>}
      </Drawer>
    </Space>
  )
}
