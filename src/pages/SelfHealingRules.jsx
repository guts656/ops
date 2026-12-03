import { CheckCircleOutlined, ThunderboltOutlined, ToolOutlined, WarningOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Col, Input, Modal, Popconfirm, Row, Space, Statistic, Table, Tabs, Tag, Typography, message } from 'antd'
import { useEffect, useState } from 'react'
import { approveSelfHealing, getSelfHealingApprovals, rejectSelfHealing, rollbackSelfHealing } from '../api/selfHealing'
import PermissionGate from '../components/auth/PermissionGate'
import { PERMISSIONS } from '../config/permissions'
import ExecutionHistory from '../components/self-healing/ExecutionHistory'
import RuleFormDrawer from '../components/self-healing/RuleFormDrawer'
import RuleTable from '../components/self-healing/RuleTable'
import { useSelfHealingStore } from '../stores/selfHealingStore'
import { getErrorMessage } from '../api/http'

export default function SelfHealingRules() {
  const [approvals, setApprovals] = useState([])
  const {
    rules,
    history,
    loading,
    saving,
    drawerOpen,
    editingRule,
    historyRuleId,
    load,
    openCreate,
    openEdit,
    closeDrawer,
    saveRule,
    toggleRule,
    deleteRule,
    copyRule,
    evaluateRule,
    filterHistory,
    exportLogs,
  } = useSelfHealingStore()
  const [evaluateTarget, setEvaluateTarget] = useState(null)
  const [evaluateChangeKey, setEvaluateChangeKey] = useState('')
  const [evaluateLoading, setEvaluateLoading] = useState(false)

  useEffect(() => {
    load()
    void getSelfHealingApprovals().then(setApprovals)
  }, [load])

  const actOnApproval = async (action, id) => {
    try {
      await action(id)
      setApprovals(await getSelfHealingApprovals())
      await load()
      message.success('操作已完成')
    } catch (error) { message.error(getErrorMessage(error, '自愈审批操作失败')) }
  }

  const enabledCount = rules.filter((rule) => rule.enabled).length
  const totalTriggers = rules.reduce((sum, rule) => sum + rule.triggerCount, 0)
  const averageSuccess = rules.length
    ? Math.round(rules.reduce((sum, rule) => sum + rule.successRate, 0) / rules.length)
    : 0

  const handleEvaluate = (rule) => {
    setEvaluateTarget(rule)
    setEvaluateChangeKey('')
  }

  const submitEvaluate = async () => {
    if (!evaluateTarget) return
    setEvaluateLoading(true)
    try {
      const execution = await evaluateRule(evaluateTarget.id, { externalChangeKey: evaluateChangeKey.trim() || undefined })
      if (execution) message.success(`规则已命中：${execution.ruleName}`)
      else {
        setApprovals(await getSelfHealingApprovals())
        message.info('未产生自动执行记录；受控动作请查看待审批列表')
      }
      setEvaluateTarget(null)
    } catch (error) {
      message.error(getErrorMessage(error, '手动评估失败'))
    } finally {
      setEvaluateLoading(false)
    }
  }

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Card>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <Typography.Title level={3}>故障自愈规则引擎</Typography.Title>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
              基于真实主机指标、日志和服务事件评估自愈规则；支持安全记录、人工审批和受控自动执行。
            </Typography.Paragraph>
          </div>
          <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 px-4 py-3 text-blue-200">
            React + Ant Design + TailwindCSS
          </div>
        </div>
      </Card>

      <Alert
        showIcon
        type="info"
        message="自愈规则默认安全模式"
        description="安全记录只保存计划动作；人工审批会在命中后等待批准；自动执行会直接尝试受控动作。受控动作仅支持启动或重启服务，使用已保存的 Pull 凭据；脚本、扩缩容和任意命令不会执行。"
      />

      <Row gutter={[16, 16]}>
        <Col xs={24} md={6}>
          <Card><Statistic title="规则总数" value={rules.length} prefix={<ToolOutlined />} /></Card>
        </Col>
        <Col xs={24} md={6}>
          <Card><Statistic title="已启用" value={enabledCount} prefix={<ThunderboltOutlined />} styles={{ content: { color: '#52c41a' } }} /></Card>
        </Col>
        <Col xs={24} md={6}>
          <Card><Statistic title="累计触发" value={totalTriggers} prefix={<WarningOutlined />} /></Card>
        </Col>
        <Col xs={24} md={6}>
          <Card><Statistic title="平均成功率" value={averageSuccess} suffix="%" prefix={<CheckCircleOutlined />} styles={{ content: { color: averageSuccess >= 90 ? '#52c41a' : '#faad14' } }} /></Card>
        </Col>
      </Row>

      <Tabs
        items={[
          {
            key: 'rules',
            label: '规则列表',
            children: (
              <RuleTable
                rules={rules}
                loading={loading}
                onCreate={openCreate}
                onEdit={openEdit}
                onDelete={deleteRule}
                onCopy={copyRule}
                onToggle={toggleRule}
                onEvaluate={handleEvaluate}
              />
            ),
          },
          {
            key: 'history',
            label: '执行历史',
            children: (
              <ExecutionHistory
                rules={rules}
                history={history}
                selectedRuleId={historyRuleId}
                onFilterRule={filterHistory}
                onExport={exportLogs}
              />
            ),
          },
          {
            key: 'approvals',
            label: `自愈审批${approvals.filter((item) => item.status === 'pending').length ? ` (${approvals.filter((item) => item.status === 'pending').length})` : ''}`,
            children: <Card title="受控动作审批" extra={<Button onClick={() => void getSelfHealingApprovals().then(setApprovals)}>刷新</Button>}><Table rowKey="id" dataSource={approvals} pagination={{ pageSize: 10 }} columns={[
              { title: '规则', dataIndex: 'ruleName' },
              { title: '服务', dataIndex: 'service' },
              { title: '变更单', render: (_, row) => row.externalChange ? <a href={row.externalChange.url} target="_blank" rel="noreferrer">{row.externalChange.externalKey}</a> : '-' },
              { title: '时间', dataIndex: 'createdAt', render: (value) => new Date(value).toLocaleString() },
              { title: '状态', dataIndex: 'status', render: (value) => <Tag color={value === 'pending' ? 'orange' : value === 'completed' ? 'green' : 'default'}>{value}</Tag> },
              { title: '审批人', dataIndex: 'approvedBy', render: (value) => value || '-' },
              { title: '回滚', render: (_, row) => row.rollbackStatus ? <Space direction="vertical"><Tag color={row.rollbackStatus === 'success' ? 'green' : 'orange'}>{row.rollbackStatus}</Tag>{row.rollbackResults?.map((result, index) => <Typography.Text key={index} type="secondary">{result.action}: {result.summary}</Typography.Text>)}</Space> : '-' },
              { title: '操作', render: (_, row) => <PermissionGate permission={PERMISSIONS.SELF_HEALING_MANAGE}><Space>
                {row.status === 'pending' && <><Popconfirm title="批准受控执行？" onConfirm={() => void actOnApproval(approveSelfHealing, row.id)}><Button type="primary" size="small">批准</Button></Popconfirm><Button danger size="small" onClick={() => void actOnApproval(rejectSelfHealing, row.id)}>拒绝</Button></>}
                {row.status === 'completed' && !row.rollbackStatus && <Popconfirm title="回滚可逆动作？" onConfirm={() => void actOnApproval(rollbackSelfHealing, row.id)}><Button size="small">回滚</Button></Popconfirm>}
              </Space></PermissionGate> },
            ]} /></Card>,
          },
        ]}
      />

      <RuleFormDrawer open={drawerOpen} editingRule={editingRule} saving={saving} onClose={closeDrawer} onSubmit={saveRule} />
      <Modal title={`手动评估：${evaluateTarget?.name || ''}`} open={Boolean(evaluateTarget)} onCancel={() => setEvaluateTarget(null)} onOk={submitEvaluate} confirmLoading={evaluateLoading} okText="开始评估" cancelText="取消">
        <Typography.Paragraph type="secondary">安全模式评估可以不关联变更单。若本次评估会触发受控执行，请填写已批准的 Plane 变更单。</Typography.Paragraph>
        <Input placeholder="可选，例如 OPS-123" value={evaluateChangeKey} onChange={(event) => setEvaluateChangeKey(event.target.value)} />
      </Modal>
    </Space>
  )
}
