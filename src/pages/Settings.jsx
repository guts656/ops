import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { Alert, AutoComplete, Button, Card, Col, Descriptions, Form, Input, InputNumber, Modal, Popconfirm, Row, Select, Space, Switch, Table, Tooltip, Typography, message } from 'antd'
import { useCallback, useEffect, useState } from 'react'
import { getDashboardData } from '../api/dashboard'
import { getErrorMessage } from '../api/http'
import { getPlaneIntegrationStatus } from '../api/externalChanges'
import { createWebhookCredential, getDashboardTradingSessionSettings, getOutboundNotificationSettings, getPlatformStatus, getRetentionSettings, getServiceHealthSettings, listWebhookCredentials, revokeWebhookCredential, saveDashboardTradingSessionSettings, saveOutboundNotificationSettings, saveRetentionSettings, saveServiceHealthSettings, testOutboundNotification } from '../api/settings'
import PermissionGate from '../components/auth/PermissionGate'
import { PERMISSIONS } from '../config/permissions'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'

const defaultSettings = {
  inApp: { enabled: true },
  dingTalk: { enabled: false, webhookUrl: '', receivers: '', keyword: '' },
  weCom: { enabled: false, webhookUrl: '', receivers: '', keyword: '' },
}

const defaultServiceHealthSettings = {
  scope: 'auto',
  defaultStaleAfterMinutes: 5,
  policies: [],
}

const weekdayOptions = [
  { label: '周一', value: 1 },
  { label: '周二', value: 2 },
  { label: '周三', value: 3 },
  { label: '周四', value: 4 },
  { label: '周五', value: 5 },
  { label: '周六', value: 6 },
  { label: '周日', value: 7 },
]

const defaultTradingSettings = {
  timezone: 'Asia/Shanghai',
  windowDays: 7,
  markets: [
    { key: 'CN_INTERNAL', label: '内盘', weekdays: [1, 2, 3, 4, 5], sessions: [{ start: '09:30', end: '11:30' }, { start: '13:00', end: '15:00' }] },
    { key: 'GLOBAL_EXTERNAL', label: '外盘', weekdays: [1, 2, 3, 4, 5], sessions: [{ start: '21:00', end: '02:30' }] },
  ],
}

function editableTradingSettings(settings) {
  return { ...settings, markets: settings.markets.filter((market) => market.key !== 'ALWAYS_ON') }
}

export default function Settings() {
  const { autoRefresh, setAutoRefresh, collapsed } = useAppStore()
  const hasPermission = useAuthStore((state) => state.hasPermission)
  const canManage = hasPermission(PERMISSIONS.SETTINGS_MANAGE)
  const [form] = Form.useForm()
  const [tradingForm] = Form.useForm()
  const [healthForm] = Form.useForm()
  const [retentionForm] = Form.useForm()
  const [webhookForm] = Form.useForm()
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testingChannel, setTestingChannel] = useState('')
  const [testResults, setTestResults] = useState([])
  const [tradingLoading, setTradingLoading] = useState(false)
  const [tradingSaving, setTradingSaving] = useState(false)
  const [healthLoading, setHealthLoading] = useState(false)
  const [healthSaving, setHealthSaving] = useState(false)
  const [serviceOptions, setServiceOptions] = useState([])
  const [retentionSaving, setRetentionSaving] = useState(false)
  const [platformStatus, setPlatformStatus] = useState(null)
  const [webhookCredentials, setWebhookCredentials] = useState([])
  const [createdWebhookToken, setCreatedWebhookToken] = useState('')
  const [planeStatus, setPlaneStatus] = useState(null)

  useEffect(() => {
    void getRetentionSettings().then((values) => retentionForm.setFieldsValue(values)).catch((error) => message.error(getErrorMessage(error, '加载数据保留策略失败')))
    if (hasPermission(PERMISSIONS.SETTINGS_VIEW)) {
      void getPlatformStatus().then(setPlatformStatus).catch((error) => message.error(getErrorMessage(error, '加载平台状态失败')))
      void listWebhookCredentials().then(setWebhookCredentials).catch((error) => message.error(getErrorMessage(error, '加载 Webhook 凭据失败')))
    }
  }, [retentionForm, hasPermission])

  const loadSettings = async () => {
    setLoading(true)
    try {
      const settings = await getOutboundNotificationSettings()
      form.setFieldsValue(settings)
    } catch (error) {
      message.error(getErrorMessage(error, '加载全局告警通知设置失败'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let mounted = true
    void getOutboundNotificationSettings()
      .then((settings) => {
        if (mounted) form.setFieldsValue(settings)
      })
      .catch((error) => message.error(getErrorMessage(error, '加载全局告警通知设置失败')))
    void getPlaneIntegrationStatus().then(setPlaneStatus).catch(() => setPlaneStatus(null))
    return () => { mounted = false }
  }, [form])

  const loadTradingSettings = useCallback(async () => {
    setTradingLoading(true)
    try {
      const settings = await getDashboardTradingSessionSettings()
      tradingForm.setFieldsValue(editableTradingSettings(settings))
    } catch (error) {
      message.error(getErrorMessage(error, '加载资源统计时段失败'))
    } finally {
      setTradingLoading(false)
    }
  }, [tradingForm])

  useEffect(() => {
    void Promise.resolve().then(loadTradingSettings)
  }, [loadTradingSettings])

  const loadHealthSettings = useCallback(async () => {
    setHealthLoading(true)
    try {
      const [settings, dashboard] = await Promise.all([getServiceHealthSettings(), getDashboardData()])
      healthForm.setFieldsValue(settings)
      setServiceOptions((dashboard.services || []).map((service) => ({ label: service.name, value: service.name })))
    } catch (error) {
      message.error(getErrorMessage(error, '加载服务健康策略失败'))
    } finally {
      setHealthLoading(false)
    }
  }, [healthForm])

  useEffect(() => {
    void Promise.resolve().then(loadHealthSettings)
  }, [loadHealthSettings])

  const saveSettings = async (values) => {
    setSaving(true)
    try {
      const settings = await saveOutboundNotificationSettings(values)
      form.setFieldsValue(settings)
      message.success('全局告警通知设置已保存')
    } catch (error) {
      message.error(getErrorMessage(error, '保存全局告警通知设置失败'))
    } finally {
      setSaving(false)
    }
  }

  const runTest = async (channel) => {
    const values = form.getFieldsValue(true)
    const channelValues = channel === '钉钉' ? values.dingTalk : values.weCom
    setTestingChannel(channel)
    try {
      const result = await testOutboundNotification({ channel, webhookUrl: channelValues?.webhookUrl, keyword: channelValues?.keyword })
      setTestResults(result.results)
      const failed = result.results.some((item) => item.includes('发送失败') || item.includes('未配置'))
      if (failed) message.warning(result.results.join('；'))
      else message.success(result.results.join('；'))
    } catch (error) {
      message.error(getErrorMessage(error, `${channel}测试发送失败`))
    } finally {
      setTestingChannel('')
    }
  }

  const saveHealthSettings = async (values) => {
    setHealthSaving(true)
    try {
      const settings = await saveServiceHealthSettings(values)
      healthForm.setFieldsValue(settings)
      message.success('服务健康策略已保存')
    } catch (error) {
      message.error(getErrorMessage(error, '保存服务健康策略失败'))
    } finally {
      setHealthSaving(false)
    }
  }

  const saveTradingSettings = async (values) => {
    setTradingSaving(true)
    try {
      const settings = await saveDashboardTradingSessionSettings(values)
      tradingForm.setFieldsValue(editableTradingSettings(settings))
      message.success('资源统计时段已保存')
    } catch (error) {
      message.error(getErrorMessage(error, '保存资源统计时段失败'))
    } finally {
      setTradingSaving(false)
    }
  }

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card>
        <Typography.Title level={3}>设置</Typography.Title>
        <Typography.Paragraph type="secondary">平台基础偏好、全局告警通知和运行信息。</Typography.Paragraph>
      </Card>

      <Card title="数据保留策略">
        <Form form={retentionForm} layout="inline" initialValues={{ logsDays: 7, metricsDays: 30, resolvedAlertsDays: 90 }} disabled={!canManage} onFinish={async (values) => {
          setRetentionSaving(true)
          try {
            retentionForm.setFieldsValue(await saveRetentionSettings(values))
            message.success('数据保留策略已保存')
          } catch (error) { message.error(getErrorMessage(error, '保存数据保留策略失败')) }
          finally { setRetentionSaving(false) }
        }}>
          <Form.Item name="logsDays" label="日志（天）" rules={[{ required: true }]}><InputNumber min={1} max={3650} /></Form.Item>
          <Form.Item name="metricsDays" label="时序数据（天）" rules={[{ required: true }]}><InputNumber min={1} max={3650} /></Form.Item>
          <Form.Item name="resolvedAlertsDays" label="已解决告警（天）" rules={[{ required: true }]}><InputNumber min={1} max={3650} /></Form.Item>
          <PermissionGate permission={PERMISSIONS.SETTINGS_MANAGE}><Button type="primary" htmlType="submit" loading={retentionSaving}>保存</Button></PermissionGate>
        </Form>
      </Card>

      <PermissionGate permission={PERMISSIONS.SETTINGS_VIEW}>
        <Card title="入站 Webhook 凭据">
          <PermissionGate permission={PERMISSIONS.SETTINGS_MANAGE}>
            <Form form={webhookForm} layout="inline" onFinish={async (values) => {
              try {
                const created = await createWebhookCredential(values)
                setCreatedWebhookToken(created.token)
                setWebhookCredentials(await listWebhookCredentials())
                webhookForm.resetFields()
              } catch (error) { message.error(getErrorMessage(error, '创建 Webhook 凭据失败')) }
            }}>
              <Form.Item name="source" label="来源" rules={[{ required: true }]}><Select style={{ width: 150 }} options={['prometheus', 'zabbix', 'grafana', 'auto', 'generic'].map((value) => ({ value, label: value }))} /></Form.Item>
              <Form.Item name="label" label="名称" rules={[{ required: true }]}><Input maxLength={80} placeholder="接入系统或用途" /></Form.Item>
              <Button type="primary" htmlType="submit">创建 Token</Button>
            </Form>
          </PermissionGate>
          <Table style={{ marginTop: 16 }} size="small" rowKey="id" dataSource={webhookCredentials} pagination={{ pageSize: 10 }} columns={[
            { title: '来源', dataIndex: 'source' }, { title: '名称', dataIndex: 'label' },
            { title: '创建时间', dataIndex: 'createdAt', render: (value) => new Date(value).toLocaleString() },
            { title: '最近使用', dataIndex: 'lastUsedAt', render: (value) => value ? new Date(value).toLocaleString() : '-' },
            { title: '状态', dataIndex: 'revokedAt', render: (value) => value ? '已撤销' : '有效' },
            { title: '操作', render: (_, row) => row.revokedAt ? null : <PermissionGate permission={PERMISSIONS.SETTINGS_MANAGE}><Popconfirm title="撤销该 Webhook Token？" onConfirm={async () => { try { await revokeWebhookCredential(row.id); setWebhookCredentials(await listWebhookCredentials()) } catch (error) { message.error(getErrorMessage(error, '撤销失败')) } }}><Button danger size="small">撤销</Button></Popconfirm></PermissionGate> },
          ]} />
        </Card>
      </PermissionGate>
      <Modal title="新 Webhook Token" open={Boolean(createdWebhookToken)} onOk={() => setCreatedWebhookToken('')} onCancel={() => setCreatedWebhookToken('')} okText="已保存" cancelButtonProps={{ style: { display: 'none' } }}>
        <Typography.Text copyable code>{createdWebhookToken}</Typography.Text>
        <Typography.Paragraph type="secondary">Token 仅显示一次。调用入站 Webhook 时放入 X-Webhook-Token 请求头。</Typography.Paragraph>
      </Modal>

      <Card title="全局告警通知" loading={loading} extra={<Button onClick={loadSettings}>刷新</Button>}>
        <Alert
          showIcon
          type="info"
          style={{ marginBottom: 16 }}
          message="统一配置钉钉/企业微信机器人"
          description="站内告警、钉钉和企业微信只在这里统一开启或关闭；所有监控规则共用该配置。"
        />
        <Form form={form} layout="vertical" initialValues={defaultSettings} onFinish={saveSettings} disabled={!canManage}>
          <Card size="small" title="站内告警" style={{ marginBottom: 16 }}>
            <Form.Item name={['inApp', 'enabled']} label="启用站内告警" valuePropName="checked" style={{ marginBottom: 0 }}><Switch /></Form.Item>
          </Card>
          <Row gutter={16}>
            <Col xs={24} lg={12}>
              <Card size="small" title="钉钉机器人">
                <Form.Item name={['dingTalk', 'enabled']} label="启用钉钉" valuePropName="checked"><Switch /></Form.Item>
                <Form.Item
                  name={['dingTalk', 'webhookUrl']}
                  label="Webhook URL"
                  dependencies={[['dingTalk', 'enabled']]}
                  rules={[({ getFieldValue }) => ({
                    validator(_, value) {
                      return getFieldValue(['dingTalk', 'enabled']) && !value?.trim()
                        ? Promise.reject(new Error('启用钉钉时必须填写 Webhook URL'))
                        : Promise.resolve()
                    },
                  })]}
                >
                  <Input.Password placeholder="https://oapi.dingtalk.com/robot/send?access_token=..." visibilityToggle={false} />
                </Form.Item>
                <Form.Item name={['dingTalk', 'keyword']} label="安全关键词 / 消息前缀" extra="钉钉机器人启用了自定义关键词时填写；发送时会自动放在消息首行。">
                  <Input placeholder="例如：dispatcher" />
                </Form.Item>
                <Form.Item name={['dingTalk', 'receivers']} label="接收群/备注"><Input placeholder="例如：SRE 值班群" /></Form.Item>
                <PermissionGate permission={PERMISSIONS.SETTINGS_MANAGE}>
                  <Button onClick={() => runTest('钉钉')} loading={testingChannel === '钉钉'}>发送测试</Button>
                </PermissionGate>
              </Card>
            </Col>
            <Col xs={24} lg={12}>
              <Card size="small" title="企业微信机器人">
                <Form.Item name={['weCom', 'enabled']} label="启用企业微信" valuePropName="checked"><Switch /></Form.Item>
                <Form.Item
                  name={['weCom', 'webhookUrl']}
                  label="Webhook URL"
                  dependencies={[['weCom', 'enabled']]}
                  rules={[({ getFieldValue }) => ({
                    validator(_, value) {
                      return getFieldValue(['weCom', 'enabled']) && !value?.trim()
                        ? Promise.reject(new Error('启用企业微信时必须填写 Webhook URL'))
                        : Promise.resolve()
                    },
                  })]}
                >
                  <Input.Password placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." visibilityToggle={false} />
                </Form.Item>
                <Form.Item name={['weCom', 'receivers']} label="接收群/备注"><Input placeholder="例如：运维值班群" /></Form.Item>
                <PermissionGate permission={PERMISSIONS.SETTINGS_MANAGE}>
                  <Button onClick={() => runTest('企业微信')} loading={testingChannel === '企业微信'}>发送测试</Button>
                </PermissionGate>
              </Card>
            </Col>
          </Row>
          {testResults.length > 0 && <Alert style={{ marginTop: 16 }} type="warning" showIcon message="最近测试结果" description={testResults.join('；')} />}
          <Space style={{ marginTop: 16 }}>
            <PermissionGate permission={PERMISSIONS.SETTINGS_MANAGE}>
              <Button type="primary" htmlType="submit" loading={saving}>保存全局通知设置</Button>
            </PermissionGate>
            {!canManage && <Typography.Text type="secondary">当前账号只有查看权限，不能修改或发送测试。</Typography.Text>}
          </Space>
        </Form>
      </Card>

      <Card title="资源统计时段" loading={tradingLoading} extra={<Button onClick={loadTradingSettings}>刷新</Button>}>
        <Alert showIcon type="info" style={{ marginBottom: 16 }} message="仪表盘资源使用率按内盘和外盘时段统计" description="统计采用北京时间；外盘结束时间早于开始时间时，自动按跨午夜时段计算。" />
        <Form form={tradingForm} layout="vertical" initialValues={defaultTradingSettings} onFinish={saveTradingSettings} disabled={!canManage}>
          <Row gutter={16}>
            <Col xs={24} md={12} lg={8}>
              <Form.Item name="windowDays" label="统计最近天数" rules={[{ required: true }]}><InputNumber min={1} max={30} style={{ width: '100%' }} addonAfter="天" /></Form.Item>
            </Col>
            <Col xs={24} md={12} lg={8}>
              <Form.Item name="timezone" label="统计时区" rules={[{ required: true }]}><Select options={[{ label: '北京时间（Asia/Shanghai）', value: 'Asia/Shanghai' }]} /></Form.Item>
            </Col>
          </Row>
          <Form.List name="markets">
            {(marketFields) => (
              <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                {marketFields.map((marketField) => (
                  <div key={marketField.key} style={{ borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 16 }}>
                    <Form.Item name={[marketField.name, 'key']} hidden><Input /></Form.Item>
                    <Form.Item name={[marketField.name, 'label']} hidden><Input /></Form.Item>
                    <Typography.Title level={5} style={{ marginTop: 0 }}>{marketField.name === 0 ? '内盘' : '外盘'}</Typography.Title>
                    <Form.Item name={[marketField.name, 'weekdays']} label="生效星期" rules={[{ required: true, type: 'array', min: 1, message: '请选择至少一天' }]}>
                      <Select mode="multiple" options={weekdayOptions} placeholder="选择统计日" />
                    </Form.Item>
                    <Form.List name={[marketField.name, 'sessions']}>
                      {(sessionFields, { add, remove }) => (
                        <Space direction="vertical" size="small" style={{ width: '100%' }}>
                          {sessionFields.map((sessionField, sessionIndex) => (
                            <Row key={sessionField.key} gutter={12} align="middle">
                              <Col xs={10} sm={8} md={6}><Form.Item name={[sessionField.name, 'start']} label={sessionIndex === 0 ? '开始时间' : undefined} rules={[{ required: true, message: '请选择开始时间' }]}><Input type="time" /></Form.Item></Col>
                              <Col xs={2} style={{ textAlign: 'center' }}>至</Col>
                              <Col xs={10} sm={8} md={6}><Form.Item name={[sessionField.name, 'end']} label={sessionIndex === 0 ? '结束时间' : undefined} rules={[{ required: true, message: '请选择结束时间' }]}><Input type="time" /></Form.Item></Col>
                              <Col xs={2}><Tooltip title="删除时段"><Button danger type="text" icon={<DeleteOutlined />} aria-label="删除时段" disabled={sessionFields.length === 1} onClick={() => remove(sessionField.name)} /></Tooltip></Col>
                            </Row>
                          ))}
                          <Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ start: '09:00', end: '10:00' })}>添加时段</Button>
                        </Space>
                      )}
                    </Form.List>
                  </div>
                ))}
              </Space>
            )}
          </Form.List>
          <Space style={{ marginTop: 20 }}>
            <PermissionGate permission={PERMISSIONS.SETTINGS_MANAGE}><Button type="primary" htmlType="submit" loading={tradingSaving}>保存资源统计时段</Button></PermissionGate>
            {!canManage && <Typography.Text type="secondary">当前账号只有查看权限，不能修改资源统计时段。</Typography.Text>}
          </Space>
        </Form>
      </Card>

      <Card title="服务健康策略" loading={healthLoading} extra={<Button onClick={loadHealthSettings}>刷新</Button>}>
        <Form form={healthForm} layout="vertical" initialValues={defaultServiceHealthSettings} onFinish={saveHealthSettings} disabled={!canManage}>
          <Row gutter={16}>
            <Col xs={24} md={12} lg={8}>
              <Form.Item name="scope" label="评估范围" rules={[{ required: true }]}>
                <Select options={[{ label: '自动评估已发现服务', value: 'auto' }, { label: '仅评估已配置服务', value: 'configured' }]} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12} lg={8}>
              <Form.Item name="defaultStaleAfterMinutes" label="默认上报过期时间（分钟）" rules={[{ required: true }]}>
                <InputNumber min={1} max={120} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.List name="policies">
            {(fields, { add, remove }) => (
              <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                {fields.map((field) => (
                  <div key={field.key} className="grid grid-cols-1 gap-3 border-b border-white/10 pb-3 lg:grid-cols-[minmax(220px,2fr)_90px_110px_120px_120px_150px_36px] lg:items-end">
                    <Form.Item name={[field.name, 'service']} label="服务" rules={[{ required: true, message: '请输入服务名' }]} style={{ marginBottom: 0 }}>
                      <AutoComplete options={serviceOptions} placeholder="选择或输入服务名" filterOption={(input, option) => String(option?.value || '').toLowerCase().includes(input.toLowerCase())} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'enabled']} label="纳入健康度" valuePropName="checked" style={{ marginBottom: 0 }}><Switch /></Form.Item>
                    <Form.Item name={[field.name, 'importance']} label="重要级别" rules={[{ required: true }]} style={{ marginBottom: 0 }}>
                      <Select options={['核心', '重要', '普通'].map((value) => ({ label: value, value }))} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'expectedInstances']} label="期望实例" rules={[{ required: true }]} style={{ marginBottom: 0 }}>
                      <InputNumber min={1} max={1000} style={{ width: '100%' }} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'minHealthyInstances']} label="最低健康" rules={[{ required: true }]} style={{ marginBottom: 0 }}>
                      <InputNumber min={1} max={1000} style={{ width: '100%' }} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'staleAfterMinutes']} label="上报过期（分钟）" rules={[{ required: true }]} style={{ marginBottom: 0 }}>
                      <InputNumber min={1} max={120} style={{ width: '100%' }} />
                    </Form.Item>
                    <Tooltip title="删除策略"><Button danger icon={<DeleteOutlined />} aria-label="删除策略" onClick={() => remove(field.name)} /></Tooltip>
                  </div>
                ))}
                <Button icon={<PlusOutlined />} onClick={() => add({ enabled: true, importance: '普通', expectedInstances: 1, minHealthyInstances: 1, staleAfterMinutes: healthForm.getFieldValue('defaultStaleAfterMinutes') || 5 })}>添加服务策略</Button>
              </Space>
            )}
          </Form.List>
          <Space style={{ marginTop: 20 }}>
            <PermissionGate permission={PERMISSIONS.SETTINGS_MANAGE}>
              <Button type="primary" htmlType="submit" loading={healthSaving}>保存服务健康策略</Button>
            </PermissionGate>
            {!canManage && <Typography.Text type="secondary">当前账号只有查看权限，不能修改服务健康策略。</Typography.Text>}
          </Space>
        </Form>
      </Card>

      <Card title="偏好设置">
        <Descriptions column={1} bordered>
          <Descriptions.Item label="自动刷新">
            <Switch checked={autoRefresh} onChange={setAutoRefresh} />
          </Descriptions.Item>
          <Descriptions.Item label="侧边栏折叠状态">{collapsed ? '已折叠' : '已展开'}</Descriptions.Item>
          <Descriptions.Item label="主题">Ant Design 深色算法</Descriptions.Item>
          <Descriptions.Item label="数据源">后端 API + 本地 UI 偏好</Descriptions.Item>
          <Descriptions.Item label="HTTP 封装">src/api/http.ts</Descriptions.Item>
        </Descriptions>
      </Card>
      <PermissionGate permission={PERMISSIONS.SETTINGS_VIEW}>
        <Card title="平台运行状态" extra={<Button onClick={() => void getPlatformStatus().then(setPlatformStatus).catch((error) => message.error(getErrorMessage(error, '刷新平台状态失败')))}>刷新</Button>}>
          {platformStatus && <>
            <Descriptions bordered size="small" column={{ xs: 1, sm: 2, lg: 4 }}>
              <Descriptions.Item label="状态">{platformStatus.status}</Descriptions.Item>
              <Descriptions.Item label="运行时长">{Math.floor(platformStatus.uptimeSeconds / 3600)} 小时</Descriptions.Item>
              <Descriptions.Item label="进程内存">{platformStatus.memoryRssMb} MB</Descriptions.Item>
              <Descriptions.Item label="数据库">{platformStatus.databaseSizeMb} MB</Descriptions.Item>
              <Descriptions.Item label="日志">{platformStatus.counts.logs}</Descriptions.Item>
              <Descriptions.Item label="时序点">{platformStatus.counts.metrics}</Descriptions.Item>
              <Descriptions.Item label="告警">{platformStatus.counts.alerts}</Descriptions.Item>
              <Descriptions.Item label="执行中任务">{platformStatus.counts.pendingJobs}</Descriptions.Item>
            </Descriptions>
            <Typography.Title level={5} style={{ marginTop: 20 }}>定时任务</Typography.Title>
            <Table size="small" rowKey="key" pagination={false} dataSource={platformStatus.tasks ?? []} columns={[
              { title: '任务', dataIndex: 'name' }, { title: '状态', dataIndex: 'health' },
              { title: '成功 / 失败', render: (_, row) => `${row.runCount - row.failureCount} / ${row.failureCount}` },
              { title: '最近成功', dataIndex: 'lastSucceededAt', render: (value) => value ? new Date(value).toLocaleString() : '-' },
              { title: '最近错误', dataIndex: 'lastError', render: (value) => value || '-' },
            ]} />
          </>}
        </Card>
      </PermissionGate>
      <PermissionGate permission={PERMISSIONS.SETTINGS_VIEW}>
        <Card title="Plane 变更单集成">
          {planeStatus ? <Descriptions column={1} bordered>
            <Descriptions.Item label="连接状态"><Typography.Text>{planeStatus.enabled ? '已配置' : '未配置'}</Typography.Text></Descriptions.Item>
            <Descriptions.Item label="API 地址">{planeStatus.baseUrl}</Descriptions.Item>
            <Descriptions.Item label="Workspace">{planeStatus.workspaceSlug || '-'}</Descriptions.Item>
            <Descriptions.Item label="项目 ID">{planeStatus.projectId || '按变更单所属项目解析'}</Descriptions.Item>
            <Descriptions.Item label="Webhook 签名">{planeStatus.hasWebhookSecret ? '已配置' : '未配置'}</Descriptions.Item>
          </Descriptions> : <Typography.Text type="secondary">无法读取 Plane 集成状态，请检查后端配置。</Typography.Text>}
        </Card>
      </PermissionGate>
    </Space>
  )
}
