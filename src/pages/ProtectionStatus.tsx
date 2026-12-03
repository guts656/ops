import { ArrowRightOutlined, CloudServerOutlined, ReloadOutlined, SearchOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { Alert, Button, Drawer, Empty, Input, message, Select, Space, Switch, Table, Tag, Typography } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { getProtectionStatuses, saveProtectionConfig } from '../api/protectionStatus'
import { getErrorMessage } from '../api/http'
import { useAuthStore } from '../stores/authStore'
import { PERMISSIONS } from '../config/permissions'
import type { ProtectionConfig, ProtectionHost, ProtectionHostState, ProtectionSignal, ProtectionSignalKey, ProtectionSignalState } from '../types/protectionStatus'
import { formatShanghaiTime } from '../utils/time'
import './ProtectionStatus.css'

const hostStates: Record<ProtectionHostState, { label: string; color: string }> = {
  attention: { label: '需处理', color: 'red' },
  partial: { label: '部分覆盖', color: 'orange' },
  covered: { label: '防护已覆盖', color: 'green' },
  unconfigured: { label: '未接入', color: 'default' },
  offline: { label: '主机离线', color: 'default' },
}

const signalStates: Record<ProtectionSignalState, { label: string; color: string }> = {
  unconfigured: { label: '未配置', color: 'default' },
  pending: { label: '待上报', color: 'processing' },
  healthy: { label: '检查正常', color: 'green' },
  warning: { label: '需关注', color: 'orange' },
  error: { label: '异常', color: 'red' },
  stale: { label: '数据过期', color: 'gold' },
}

const signalKeys: ProtectionSignalKey[] = ['firewall', 'antivirus', 'backup', 'baseline']
const summaryKeys: ProtectionHostState[] = ['attention', 'partial', 'covered', 'unconfigured', 'offline']
const checkKeys = ['firewall', 'antivirus', 'backup'] as const
const checkSources = {
  Linux: { firewall: 'UFW', antivirus: 'ClamAV', backup: 'Proxmox vzdump' },
  Windows: { firewall: 'Windows 防火墙', antivirus: 'Microsoft Defender', backup: 'Windows Backup' },
}

function SignalCell({ signal }: { signal: ProtectionSignal }) {
  const meta = signalStates[signal.state]
  return <Space direction="vertical" size={2} className="protection-signal-cell"><Tag color={meta.color}>{meta.label}</Tag><span>{signal.summary}</span></Space>
}

export default function ProtectionStatus() {
  const navigate = useNavigate()
  const hasPermission = useAuthStore((state) => state.hasPermission)
  const [hosts, setHosts] = useState<ProtectionHost[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [updatedAt, setUpdatedAt] = useState<Date>()
  const [keyword, setKeyword] = useState('')
  const [group, setGroup] = useState<string>()
  const [state, setState] = useState<ProtectionHostState>()
  const [selectedId, setSelectedId] = useState<string>()
  const [savingConfig, setSavingConfig] = useState(false)

  const load = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true)
    try {
      const result = await getProtectionStatuses()
      setHosts(result)
      setUpdatedAt(new Date())
      setError('')
    } catch (cause) {
      setError(getErrorMessage(cause, '加载防护状态失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(false), 60_000)
    return () => window.clearInterval(timer)
  }, [load])

  const groups = useMemo(() => Array.from(new Set(hosts.map((host) => host.group))).sort(), [hosts])
  const counts = useMemo(() => Object.fromEntries(summaryKeys.map((key) => [key, hosts.filter((host) => host.state === key).length])) as Record<ProtectionHostState, number>, [hosts])
  const filtered = useMemo(() => hosts.filter((host) => {
    const needle = keyword.trim().toLowerCase()
    return (!needle || `${host.hostname} ${host.ip} ${host.group}`.toLowerCase().includes(needle))
      && (!group || host.group === group) && (!state || host.state === state)
  }), [hosts, keyword, group, state])
  const selected = hosts.find((host) => host.hostId === selectedId)

  async function updateCheck(key: keyof ProtectionConfig, enabled: boolean) {
    if (!selected) return
    setSavingConfig(true)
    try {
      await saveProtectionConfig(selected.hostId, { ...selected.config, [key]: enabled })
      await load(false)
      message.success('检查配置已保存')
    } catch (cause) {
      message.error(getErrorMessage(cause, '保存检查配置失败'))
    } finally {
      setSavingConfig(false)
    }
  }

  const columns: ColumnsType<ProtectionHost> = [
    {
      title: '主机', key: 'host', width: 215, fixed: 'left',
      render: (_, host) => <Space direction="vertical" size={1}><Typography.Text strong>{host.hostname}</Typography.Text><Typography.Text type="secondary">{host.ip} · {host.os}</Typography.Text></Space>,
    },
    { title: '状态', dataIndex: 'state', width: 120, render: (value: ProtectionHostState, host) => <Space direction="vertical" size={2}><Tag color={hostStates[value].color}>{hostStates[value].label}</Tag>{host.maintenanceActive && <Tag color="blue">维护中</Tag>}</Space> },
    ...signalKeys.map((key): ColumnsType<ProtectionHost>[number] => ({
      title: key === 'firewall' ? '防火墙' : key === 'antivirus' ? '防病毒' : key === 'backup' ? '备份' : '配置基线',
      key, width: 190,
      render: (_, host) => <SignalCell signal={host.signals.find((signal) => signal.key === key)!} />,
    })),
    { title: '分组', dataIndex: 'group', width: 140, ellipsis: true },
    { title: '', key: 'action', width: 52, fixed: 'right', render: (_, host) => <Button type="text" icon={<ArrowRightOutlined />} title={`查看 ${host.hostname} 防护详情`} aria-label={`查看 ${host.hostname} 防护详情`} onClick={() => setSelectedId(host.hostId)} /> },
  ]

  return <div className="protection-page">
    <div className="protection-heading">
      <div><Typography.Title level={3}>主机防护状态</Typography.Title><Typography.Text type="secondary">{hosts.length} 台主机 · 最近刷新 {updatedAt ? formatShanghaiTime(updatedAt) : '-'}</Typography.Text><Typography.Text type="secondary" className="protection-data-note">状态来自 Agent 的防火墙、扫描与备份检查。</Typography.Text></div>
      <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新</Button>
    </div>

    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => void load()}>重试</Button>} />}

    <div className="protection-summary" aria-label="防护状态汇总">
      <div className="protection-summary-total"><CloudServerOutlined /><span>纳管主机</span><strong>{hosts.length}</strong></div>
      {summaryKeys.map((key) => <button type="button" key={key} className={`protection-summary-item protection-summary-${key}${state === key ? ' is-active' : ''}`} onClick={() => setState(state === key ? undefined : key)} aria-pressed={state === key}>
        <span>{hostStates[key].label}</span><strong>{counts[key]}</strong>
      </button>)}
    </div>

    <div className="protection-toolbar">
      <Input allowClear prefix={<SearchOutlined />} placeholder="搜索主机名、IP、分组" value={keyword} onChange={(event) => setKeyword(event.target.value)} className="protection-search" />
      <Select allowClear placeholder="全部分组" value={group} onChange={setGroup} options={groups.map((value) => ({ value, label: value }))} className="protection-filter" />
      <Select allowClear placeholder="全部状态" value={state} onChange={setState} options={summaryKeys.map((value) => ({ value, label: hostStates[value].label }))} className="protection-filter" />
      <Typography.Text type="secondary">显示 {filtered.length} 台</Typography.Text>
    </div>

    <Table className="protection-table" rowKey="hostId" size="middle" loading={loading} columns={columns} dataSource={filtered} scroll={{ x: 1250 }} pagination={{ pageSize: 20, showSizeChanger: true, pageSizeOptions: [20, 50, 100] }} locale={{ emptyText: <Empty description={error ? '加载失败' : '没有匹配的主机'} /> }} onRow={(host) => ({ onClick: (event) => { if (!(event.target as HTMLElement).closest('button')) setSelectedId(host.hostId) }, style: { cursor: 'pointer' } })} />

    <Drawer title={<Space><SafetyCertificateOutlined />{selected?.hostname || '主机防护详情'}</Space>} open={Boolean(selected)} onClose={() => setSelectedId(undefined)} width="min(620px, 100vw)" className="protection-drawer">
      {selected && <>
        <div className="protection-drawer-header"><div><Typography.Text type="secondary">{selected.ip} · {selected.os} · {selected.group}</Typography.Text><div><Tag color={hostStates[selected.state].color}>{hostStates[selected.state].label}</Tag><Tag>{selected.hostStatus}</Tag><Tag>Agent {selected.agentStatus}</Tag></div></div></div>
        <section className="protection-detail-item">
          <Typography.Text strong>Agent 检查配置</Typography.Text>
          {checkKeys.map((key) => <div className="protection-detail-title" key={key}>
            <Typography.Text>{checkSources[selected.os === 'Windows' ? 'Windows' : 'Linux'][key]}</Typography.Text>
            <Switch checked={selected.config[key]} disabled={savingConfig || !hasPermission(PERMISSIONS.HOSTS_MANAGE)} onChange={(enabled) => void updateCheck(key, enabled)} checkedChildren="启用检查" unCheckedChildren="停用检查" />
          </div>)}
        </section>
        <div className="protection-detail-list">{selected.signals.map((signal) => <section key={signal.key} className="protection-detail-item">
          <div className="protection-detail-title"><Typography.Text strong>{signal.label}</Typography.Text><Tag color={signalStates[signal.state].color}>{signalStates[signal.state].label}</Tag></div>
          <Typography.Text>{signal.summary}</Typography.Text>
          {signal.lastObservedAt && <Typography.Text type="secondary">最近检查：{formatShanghaiTime(signal.lastObservedAt)}</Typography.Text>}
          {signal.source && <div className="protection-detail-paths"><Typography.Text type="secondary">检查来源</Typography.Text><code>{signal.source}</code></div>}
          {signal.details?.length ? <div className="protection-detail-paths"><Typography.Text type="secondary">异常明细</Typography.Text>{signal.details.map((detail) => <span key={detail}>{detail}</span>)}</div> : null}
        </section>)}</div>
        <div className="protection-drawer-actions">
          {hasPermission(PERMISSIONS.HOSTS_VIEW) && <Button icon={<CloudServerOutlined />} onClick={() => navigate(`/hosts/${selected.hostId}`)}>主机详情</Button>}
          {hasPermission(PERMISSIONS.LOGS_VIEW) && <Button icon={<SearchOutlined />} onClick={() => navigate(`/logs?hostId=${encodeURIComponent(selected.hostId)}`)}>查询日志</Button>}
          <Button icon={<SafetyCertificateOutlined />} onClick={() => navigate('/inspection')}>巡检与探测</Button>
        </div>
      </>}
    </Drawer>
  </div>
}
