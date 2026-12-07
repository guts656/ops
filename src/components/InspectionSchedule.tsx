import { Button, Card, Form, Input, message, Space, Switch, Typography } from 'antd'
import { useState } from 'react'
import { updateInspectionSchedule } from '../api/operationsAssurance'
import { getErrorMessage } from '../api/http'
import { PERMISSIONS } from '../config/permissions'
import { useAuthStore } from '../stores/authStore'
import type { InspectionScheduleInput, InspectionTemplate } from '../types/operationsAssurance'

export function InspectionSchedule({ template, onSaved }: { template: InspectionTemplate; onSaved: () => Promise<void> }) {
  const [saving, setSaving] = useState(false)
  const canManage = useAuthStore((state) => state.hasPermission(PERMISSIONS.SETTINGS_MANAGE))
  const save = async (values: InspectionScheduleInput) => {
    setSaving(true)
    try {
      await updateInspectionSchedule(template.id, values)
      message.success('定时巡检设置已保存')
      await onSaved()
    } catch (error) { message.error(getErrorMessage(error, '保存定时巡检失败')) }
    finally { setSaving(false) }
  }
  return <Card title={`定时巡检 · ${template.name}`}>
    <Form layout="inline" disabled={!canManage || saving} initialValues={{ scheduleEnabled: template.scheduleEnabled, dailyTime: template.dailyTime, notifyOnAbnormal: template.notifyOnAbnormal }} onFinish={save} style={{ gap: 16 }}>
      <Form.Item name="scheduleEnabled" label="每日定时" valuePropName="checked"><Switch /></Form.Item>
      <Form.Item name="dailyTime" label="执行时间（北京时间）" rules={[{ required: true, pattern: /^([01]\d|2[0-3]):[0-5]\d$/, message: '请选择有效时间' }]}><Input type="time" step={60} aria-label="每日巡检时间" /></Form.Item>
      <Form.Item name="notifyOnAbnormal" label="异常通知" valuePropName="checked"><Switch /></Form.Item>
      <Form.Item><Button type="primary" htmlType="submit" loading={saving}>保存设置</Button></Form.Item>
    </Form>
    <Space direction="vertical" size={4} style={{ marginTop: 16 }}>
      <Typography.Text>下次执行：{template.scheduleEnabled ? template.nextRunAt || '待调度' : '定时已关闭'}　上次定时执行：{template.lastScheduledAt || '暂无'}</Typography.Text>
      <Typography.Text type="secondary">仅定时巡检的异常、需关注或数据不足结果发送通知。使用站内通知和系统已启用的企业微信、钉钉渠道；手动巡检不发送。</Typography.Text>
      <Typography.Text type="secondary">后台服务需保持运行；重启后补执行一次已到期任务。同一模板正在执行时不会重复启动。</Typography.Text>
      {!canManage && <Typography.Text type="secondary">需要系统设置管理权限才能修改定时设置。</Typography.Text>}
    </Space>
  </Card>
}
