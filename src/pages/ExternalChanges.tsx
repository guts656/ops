import { ClearOutlined, LinkOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import { Alert, Button, Descriptions, Drawer, Input, Progress, Segmented, Select, Space, Switch, Table, Tag, Tooltip, Typography, message } from 'antd'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getPlaneCollectionRule, getPlaneCollectionStatus, getPlaneIntegrationStatus, listPlaneCollectionItems, listPlaneMembers, savePlaneCollectionRule, syncPlaneCollection } from '../api/externalChanges'
import { getErrorMessage } from '../api/http'
import { PERMISSIONS } from '../config/permissions'
import { useAuthStore } from '../stores/authStore'
import type { PlaneCollectionItem, PlaneCollectionRule, PlaneCollectionStatus, PlaneIntegrationStatus, PlaneMember } from '../types/externalChange'
import './ExternalChanges.css'

const defaultRule: PlaneCollectionRule = { memberIds: [], matchAssignee: true, matchMentions: true }
const reasonLabels = { assignee: '负责人', description_mention: '正文 @', comment_mention: '评论 @' }
const phaseLabels: Record<string, string> = { starting: '准备同步', listing: '读取工作项', comments: '检查评论', saving: '保存结果', notifying: '发送紫卡提醒' }
const priorityLabels: Record<string, string> = { urgent: '紧急', high: '高', medium: '中', low: '低', none: '无' }
const purpleCardLabels = new Set(['紫卡', '紫卡问题'])

function isPurpleCard(item: PlaneCollectionItem) {
  return item.labels?.some((label) => purpleCardLabels.has(label.name.trim()))
}

function LabelTags({ labels }: { labels: PlaneCollectionItem['labels'] }) {
  if (!labels?.length) return '-'
  return <Space size={[4, 4]} wrap>{labels.map((label) => <Tag key={label.id} className="change-center-label"><span className="change-center-label-dot" style={{ backgroundColor: /^#[0-9a-f]{3,8}$/i.test(label.color || '') ? label.color || undefined : '#8c8c8c' }} />{label.name}</Tag>)}</Space>
}

function formatTime(value?: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN') : '-'
}

export default function ExternalChanges() {
  const [searchParams, setSearchParams] = useSearchParams()
  const purpleOnly = searchParams.get('view') === 'purple'
  const notificationItemId = searchParams.get('item')
  const canManage = useAuthStore((state) => state.hasPermission(PERMISSIONS.BATCH_EXECUTE))
  const [integration, setIntegration] = useState<PlaneIntegrationStatus | null>(null)
  const [members, setMembers] = useState<PlaneMember[]>([])
  const [rule, setRule] = useState<PlaneCollectionRule>(defaultRule)
  const [status, setStatus] = useState<PlaneCollectionStatus | null>(null)
  const [items, setItems] = useState<PlaneCollectionItem[]>([])
  const [selected, setSelected] = useState<PlaneCollectionItem | null>(null)
  const [search, setSearch] = useState('')
  const [reason, setReason] = useState<string>('all')
  const [labelIds, setLabelIds] = useState<string[]>([])
  const [projectKey, setProjectKey] = useState<string>('all')
  const [stateGroup, setStateGroup] = useState<string>('all')
  const [priority, setPriority] = useState<string>('all')
  const [personId, setPersonId] = useState<string>('all')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const refresh = async () => {
    const [nextStatus, nextItems] = await Promise.all([getPlaneCollectionStatus(), listPlaneCollectionItems()])
    setStatus(nextStatus)
    setItems(nextItems)
  }

  useEffect(() => {
    let active = true
    Promise.all([getPlaneIntegrationStatus(), listPlaneMembers(), getPlaneCollectionRule(), getPlaneCollectionStatus(), listPlaneCollectionItems()])
      .then(([nextIntegration, nextMembers, nextRule, nextStatus, nextItems]) => {
        if (!active) return
        setIntegration(nextIntegration)
        setMembers(nextMembers)
        setRule(nextRule)
        setStatus(nextStatus)
        setItems(nextItems)
      })
      .catch((error) => { if (active) message.error(getErrorMessage(error, '加载变更单中心失败')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!status?.running) return
    const timer = window.setInterval(() => { void refresh().catch(() => {}) }, 3000)
    return () => window.clearInterval(timer)
  }, [status?.running])

  useEffect(() => {
    if (!notificationItemId) return
    const item = items.find((value) => value.id === notificationItemId)
    if (item) setSelected(item)
  }, [items, notificationItemId])

  const memberMap = useMemo(() => new Map(members.map((member) => [member.id, member.display_name || member.email || member.id])), [members])
  const purpleCount = useMemo(() => items.filter(isPurpleCard).length, [items])
  const labelOptions = useMemo(() => [...new Map(items.flatMap((item) => (item.labels || []).map((label) => [label.id, label] as const))).values()].sort((a, b) => a.name.localeCompare(b.name)), [items])
  const projectOptions = useMemo(() => [...new Set(items.map((item) => item.projectKey).filter(Boolean))].sort(), [items])
  const stateOptions = useMemo(() => [...new Set(items.map((item) => item.stateGroup).filter((value): value is string => Boolean(value)))].sort(), [items])
  const priorityOptions = useMemo(() => [...new Set(items.map((item) => item.priority || 'none'))].sort(), [items])
  const personOptions = useMemo(() => [...new Set(items.flatMap((item) => item.memberIds))].sort((a, b) => (memberMap.get(a) || a).localeCompare(memberMap.get(b) || b)), [items, memberMap])
  const filteredItems = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return items.filter((item) => {
      if (purpleOnly && !isPurpleCard(item)) return false
      if (reason !== 'all' && !item.reasons.includes(reason as PlaneCollectionItem['reasons'][number])) return false
      if (labelIds.length && !item.labels?.some((label) => labelIds.includes(label.id))) return false
      if (projectKey !== 'all' && item.projectKey !== projectKey) return false
      if (stateGroup !== 'all' && item.stateGroup !== stateGroup) return false
      if (priority !== 'all' && (item.priority || 'none') !== priority) return false
      if (personId !== 'all' && !item.memberIds.includes(personId)) return false
      return !keyword || item.externalKey.toLowerCase().includes(keyword) || item.title.toLowerCase().includes(keyword)
    })
  }, [items, purpleOnly, reason, labelIds, projectKey, stateGroup, priority, personId, search])

  const changeView = (view: string) => {
    const next = new URLSearchParams(searchParams)
    if (view === 'purple') next.set('view', 'purple')
    else next.delete('view')
    next.delete('item')
    setSearchParams(next)
    setSelected(null)
  }

  const closeDetails = () => {
    setSelected(null)
    if (notificationItemId) {
      const next = new URLSearchParams(searchParams)
      next.delete('item')
      setSearchParams(next, { replace: true })
    }
  }

  const clearFilters = () => {
    setSearch('')
    setReason('all')
    setLabelIds([])
    setProjectKey('all')
    setStateGroup('all')
    setPriority('all')
    setPersonId('all')
  }

  const save = async () => {
    if (rule.memberIds.length && !rule.matchAssignee && !rule.matchMentions) {
      message.warning('请选择至少一种匹配方式')
      return
    }
    setSaving(true)
    try {
      setRule(await savePlaneCollectionRule(rule))
      message.success(rule.memberIds.length ? '规则已保存，正在同步 Plane 工作项' : '收集规则已清空')
      await refresh()
    } catch (error) {
      message.error(getErrorMessage(error, '保存收集规则失败'))
    } finally {
      setSaving(false)
    }
  }

  const sync = async () => {
    try {
      const result = await syncPlaneCollection()
      message.info(result.started ? '已开始同步' : '同步正在进行')
      await refresh()
    } catch (error) {
      message.error(getErrorMessage(error, '启动同步失败'))
    }
  }

  const columns = [
    { title: '变更单', key: 'change', width: 275, render: (_: unknown, item: PlaneCollectionItem) => <button type="button" className="change-center-title" onClick={() => setSelected(item)}><strong>{item.externalKey}</strong><span>{item.title}</span></button> },
    { title: '标签', key: 'labels', width: 200, render: (_: unknown, item: PlaneCollectionItem) => <LabelTags labels={item.labels} /> },
    { title: '命中规则', key: 'reason', width: 175, render: (_: unknown, item: PlaneCollectionItem) => <Space size={[4, 4]} wrap>{item.reasons.map((value) => <Tag key={value} color={value === 'assignee' ? 'blue' : 'cyan'}>{reasonLabels[value]}</Tag>)}</Space> },
    { title: '相关人员', key: 'members', width: 145, render: (_: unknown, item: PlaneCollectionItem) => item.memberIds.map((id) => memberMap.get(id) || id).join('、') || '-' },
    { title: '状态', dataIndex: 'stateGroup', width: 100, render: (value: string | null) => value || '-' },
    { title: '优先级', dataIndex: 'priority', width: 95, render: (value: string | null) => priorityLabels[value || 'none'] || value || '无' },
    { title: '关联执行', dataIndex: 'linkedCount', width: 80 },
    { title: '', key: 'link', width: 45, render: (_: unknown, item: PlaneCollectionItem) => <Tooltip title="在 Plane 中打开"><Button type="text" icon={<LinkOutlined />} href={item.url} target="_blank" rel="noreferrer" aria-label={`在 Plane 中打开 ${item.externalKey}`} /></Tooltip> },
  ]

  return (
    <div className="change-center">
      {!loading && !integration?.enabled && <Alert type="warning" showIcon message="Plane 集成未配置" />}

      <section className="change-center-section" aria-labelledby="collection-rule-heading">
        <div className="change-center-section-header">
          <div><Typography.Title id="collection-rule-heading" level={4}>收集规则</Typography.Title><Typography.Text type="secondary">{integration?.workspaceSlug || 'Plane'} 工作区</Typography.Text></div>
          <Space>
            <Tooltip title="从 Plane 重新同步"><Button icon={<ReloadOutlined />} onClick={() => void sync()} disabled={!canManage || !rule.memberIds.length || status?.running || loading} aria-label="立即同步" /></Tooltip>
            <Button type="primary" onClick={() => void save()} loading={saving} disabled={!canManage || status?.running || loading}>保存规则</Button>
          </Space>
        </div>
        <div className="change-center-rule">
          <label className="change-center-field"><span>相关人员</span><Select mode="multiple" showSearch optionFilterProp="label" value={rule.memberIds} onChange={(memberIds) => setRule({ ...rule, memberIds })} options={members.map((member) => ({ value: member.id, label: `${member.display_name || member.email || member.id}${member.email ? ` · ${member.email}` : ''}${member.is_active === false ? '（停用）' : ''}` }))} placeholder="选择 Plane 成员" maxTagCount="responsive" disabled={!canManage || status?.running || loading} /></label>
          <label className="change-center-switch"><Switch checked={rule.matchAssignee} onChange={(matchAssignee) => setRule({ ...rule, matchAssignee })} disabled={!canManage || status?.running || loading} /><span>负责人</span></label>
          <label className="change-center-switch"><Switch checked={rule.matchMentions} onChange={(matchMentions) => setRule({ ...rule, matchMentions })} disabled={!canManage || status?.running || loading} /><span>正文 / 评论 @</span></label>
        </div>
        {status?.running && <div className="change-center-progress"><Typography.Text>{phaseLabels[status.phase] || status.phase} · {status.scanned} / {status.total || '-'}</Typography.Text><Progress percent={status.total ? Math.min(100, Math.round(status.scanned / status.total * 100)) : 0} size="small" showInfo={false} /></div>}
        {status?.lastError && <Alert type="error" showIcon message="上次同步失败" description={status.lastError} />}
      </section>

      <section className="change-center-section" aria-labelledby="collection-results-heading">
        <div className="change-center-section-header">
          <div><Typography.Title id="collection-results-heading" level={4}>{purpleOnly ? '紫卡工作项' : '已收集变更单'} <Typography.Text type="secondary">{filteredItems.length}{filteredItems.length !== (purpleOnly ? purpleCount : items.length) ? ` / ${purpleOnly ? purpleCount : items.length}` : ''}</Typography.Text></Typography.Title><Typography.Text type="secondary">最近同步：{formatTime(status?.lastSuccessAt)}</Typography.Text></div>
          <Segmented value={purpleOnly ? 'purple' : 'all'} onChange={changeView} options={[{ label: '全部', value: 'all' }, { label: `紫卡 ${purpleCount}`, value: 'purple' }]} />
        </div>
        <div className="change-center-filters">
          <Input prefix={<SearchOutlined />} placeholder="编号或标题" value={search} onChange={(event) => setSearch(event.target.value)} allowClear className="change-center-search" />
          <Select mode="multiple" value={labelIds} onChange={setLabelIds} placeholder="全部标签" allowClear maxTagCount="responsive" optionFilterProp="label" options={labelOptions.map((label) => ({ value: label.id, label: label.name }))} optionRender={(option) => <span className="change-center-label-option"><span className="change-center-label-dot" style={{ backgroundColor: /^#[0-9a-f]{3,8}$/i.test(labelOptions.find((label) => label.id === option.value)?.color || '') ? labelOptions.find((label) => label.id === option.value)?.color || undefined : '#8c8c8c' }} />{option.label}</span>} />
          <Select value={projectKey} onChange={setProjectKey} options={[{ value: 'all', label: '全部项目' }, ...projectOptions.map((value) => ({ value, label: value }))]} />
          <Select value={stateGroup} onChange={setStateGroup} options={[{ value: 'all', label: '全部状态' }, ...stateOptions.map((value) => ({ value, label: value }))]} />
          <Select value={priority} onChange={setPriority} options={[{ value: 'all', label: '全部优先级' }, ...priorityOptions.map((value) => ({ value, label: priorityLabels[value] || value }))]} />
          <Select value={personId} onChange={setPersonId} options={[{ value: 'all', label: '全部人员' }, ...personOptions.map((value) => ({ value, label: memberMap.get(value) || value }))]} />
          <Select value={reason} onChange={setReason} options={[{ value: 'all', label: '全部命中' }, { value: 'assignee', label: '负责人' }, { value: 'description_mention', label: '正文 @' }, { value: 'comment_mention', label: '评论 @' }]} />
          <Tooltip title="清除筛选"><Button icon={<ClearOutlined />} onClick={clearFilters} aria-label="清除筛选" /></Tooltip>
        </div>
        <Table rowKey="id" columns={columns} dataSource={filteredItems} loading={loading} scroll={{ x: 1115 }} pagination={{ pageSize: 20, showSizeChanger: true, pageSizeOptions: ['20', '50', '100'] }} locale={{ emptyText: rule.memberIds.length ? '暂无匹配的变更单' : '选择相关人员并保存规则后开始收集' }} />
      </section>

      <Drawer title={selected?.externalKey} open={Boolean(selected)} onClose={closeDetails} width={460} extra={selected && <Button icon={<LinkOutlined />} href={selected.url} target="_blank" rel="noreferrer">打开 Plane</Button>}>
        {selected && <Space direction="vertical" size="large" style={{ width: '100%' }}><Typography.Title level={5}>{selected.title}</Typography.Title><Descriptions column={1} size="small" bordered items={[
          { key: 'state', label: '状态', children: selected.stateGroup || '-' },
          { key: 'project', label: '项目', children: selected.projectKey || '-' },
          { key: 'priority', label: '优先级', children: priorityLabels[selected.priority || 'none'] || selected.priority || '无' },
          { key: 'labels', label: '标签', children: <LabelTags labels={selected.labels} /> },
          { key: 'approval', label: '审批', children: selected.approvalStatus || '-' },
          { key: 'people', label: '相关人员', children: selected.memberIds.map((id) => memberMap.get(id) || id).join('、') || '-' },
          { key: 'reasons', label: '命中原因', children: selected.reasons.map((value) => reasonLabels[value]).join('、') },
          { key: 'start', label: '计划开始', children: formatTime(selected.plannedStart) },
          { key: 'end', label: '计划结束', children: formatTime(selected.plannedEnd) },
          { key: 'linked', label: '平台关联执行', children: selected.linkedCount },
          { key: 'sync', label: '同步时间', children: formatTime(selected.lastSyncedAt) },
        ]} /></Space>}
      </Drawer>
    </div>
  )
}
