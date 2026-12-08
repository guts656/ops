import { CodeOutlined, DownloadOutlined, FileAddOutlined, ReloadOutlined, RetweetOutlined, UploadOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Col, Flex, Form, Input, InputNumber, Modal, Popconfirm, Progress, Radio, Row, Select, Space, Statistic, Table, Tabs, Tag, Typography, Upload, message } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import type { UploadFile } from 'antd/es/upload/interface'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getBatchJob } from '../api/batchJobs'
import PermissionGate from '../components/auth/PermissionGate'
import { approveBatchJob, createBatchJob, downloadBatchArtifact, listBatchJobs, rejectBatchJob, rerunFailedBatchJob, rollbackBatchJob } from '../api/batchJobs'
import { resolvePlaneChange } from '../api/externalChanges'
import { queryHosts } from '../api/hosts'
import { PERMISSIONS } from '../config/permissions'
import type { BatchJob, BatchJobTarget, BatchJobType, CreateBatchJobValues } from '../types/batchJob'
import type { Host } from '../types/host'
import { getErrorMessage } from '../api/http'
import { useAuthStore } from '../stores/authStore'

const statusColor: Record<string, string> = { pending_approval: 'orange', rejected: 'default', running: 'blue', success: 'green', failed: 'red', partial: 'gold' }
const typeLabel: Record<BatchJobType, string> = { upload_file: '批量上传文件', run_script: '批量执行脚本', compare_file: '小文件对比', download_file: '小文件下载' }
const MAX_UPLOAD_FILE_SIZE = 5 * 1024 * 1024
const DEFAULT_FILE_READ_LIMIT = 1024 * 1024
const WINDOWS_BATCH_FILE_MIN_AGENT_VERSION = 'v2.10.18'
const targetStatusOrder: Record<string, number> = { failed: 0, running: 1, partial: 2, success: 3 }

function outputText(value: string) {
  return value?.trim() || '-'
}

function statusText(value: string) {
  if (value === 'pending_approval') return '待审批'
  if (value === 'rejected') return '已拒绝'
  if (value === 'running') return '执行中'
  if (value === 'success') return '成功'
  if (value === 'failed') return '失败'
  if (value === 'partial') return '部分成功'
  return value
}

function jobProgress(job: BatchJob) {
  if (!job.totalTargets) return 0
  return Math.round(((job.successTargets + job.failedTargets) / job.totalTargets) * 100)
}

function fileToBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function isFileJob(type: BatchJobType) {
  return type === 'upload_file' || type === 'compare_file' || type === 'download_file'
}

function isAgentVersionAtLeast(version: string, minimum: string) {
  const current = version.match(/^v?(\d+)\.(\d+)\.(\d+)$/)?.slice(1).map(Number)
  const target = minimum.match(/^v?(\d+)\.(\d+)\.(\d+)$/)?.slice(1).map(Number)
  if (!current || !target) return false
  for (let index = 0; index < target.length; index += 1) {
    if (current[index] > target[index]) return true
    if (current[index] < target[index]) return false
  }
  return true
}

function canUseBatchHost(host: Host) {
  return host.os === 'Linux' || (host.os === 'Windows' && host.status === '在线' && host.agentStatus === '正常')
}

function batchHostLabel(host: Host) {
  if (host.os === 'Linux' && !host.pullCredential?.enabled) return `${host.ip} · ${host.hostname}（平台 SSH 密钥）`
  if (host.os === 'Windows' && host.status === '在线' && host.agentStatus === '正常') return `${host.ip} · ${host.hostname}（Agent 通道）`
  if (host.pullCredential?.enabled) return `${host.ip} · ${host.hostname}`
  return `${host.ip} · ${host.hostname}（Agent 未在线/未正常）`
}

function canUseBatchHostForType(host: Host, jobType: BatchJobType) {
  if (host.os === 'Linux') return true
  const agentReady = host.status === '在线' && host.agentStatus === '正常'
  return agentReady && (!isFileJob(jobType) || isAgentVersionAtLeast(host.agentVersion, WINDOWS_BATCH_FILE_MIN_AGENT_VERSION))
}

function batchHostLabelForType(host: Host, jobType: BatchJobType) {
  if (host.os === 'Linux' && !host.pullCredential?.enabled) return `${host.ip} / ${host.hostname}（平台 SSH 密钥）`
  if (host.os === 'Windows' && jobType === 'run_script' && host.status === '在线' && host.agentStatus === '正常') return `${host.ip} / ${host.hostname}（Agent 通道）`
  if (host.os === 'Windows' && isFileJob(jobType) && host.status === '在线' && host.agentStatus === '正常') {
    return isAgentVersionAtLeast(host.agentVersion, WINDOWS_BATCH_FILE_MIN_AGENT_VERSION)
      ? `${host.ip} / ${host.hostname}（Agent 文件通道）`
      : `${host.ip} / ${host.hostname}（Agent ${host.agentVersion || '-'}，需升级到 ${WINDOWS_BATCH_FILE_MIN_AGENT_VERSION}+）`
  }
  if (host.os === 'Windows' && jobType === 'run_script') return `${host.ip} / ${host.hostname}（Agent 未在线/未正常）`
  if (host.os === 'Windows' && isFileJob(jobType)) return `${host.ip} / ${host.hostname}（Agent 未在线/未正常）`
  if (host.pullCredential?.enabled) return `${host.ip} / ${host.hostname}`
  return `${host.ip} / ${host.hostname}（不可用）`
}

function formatBytes(bytes?: number) {
  if (!bytes && bytes !== 0) return '-'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function md5Of(stdout: string) {
  return stdout.match(/MD5=([a-f0-9]{32})/i)?.[1]
}

function bytesOf(stdout: string) {
  const value = Number(stdout.match(/BYTES=(\d+)/)?.[1])
  return Number.isFinite(value) ? value : undefined
}

export default function BatchJobs() {
  const currentUserId = useAuthStore((state) => state.user?.id)
  const [jobs, setJobs] = useState<BatchJob[]>([])
  const [hosts, setHosts] = useState<Host[]>([])
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [rerunningJobId, setRerunningJobId] = useState<string>()
  const [modalOpen, setModalOpen] = useState(false)
  const [selectedJob, setSelectedJob] = useState<BatchJob>()
  const [searchParams] = useSearchParams()
  const linkedJobId = searchParams.get('jobId')
  useEffect(() => {
    if (!linkedJobId) return
    let active = true
    void getBatchJob(linkedJobId).then((job) => { if (active) setSelectedJob(job) }).catch((error) => {
      if (active) message.error(getErrorMessage(error, '无法打开关联批处理任务'))
    })
    return () => { active = false }
  }, [linkedJobId])
  const [changeLookupLoading, setChangeLookupLoading] = useState(false)
  const [changePreview, setChangePreview] = useState<BatchJob['externalChange']>()
  const [changeLookupError, setChangeLookupError] = useState('')
  const [fileList, setFileList] = useState<UploadFile[]>([])
  const [selectedFile, setSelectedFile] = useState<File>()
  const [form] = Form.useForm<CreateBatchJobValues>()
  const jobType = Form.useWatch('type', form) ?? 'upload_file'
  const targetMode = Form.useWatch('targetMode', form) ?? 'hosts'
  const targetOs = Form.useWatch('targetOs', form) ?? 'Linux'
  const targetHosts = useMemo(() => hosts.filter((host) => host.os === targetOs), [hosts, targetOs])
  const selectableHosts = useMemo(() => targetHosts.filter((host) => canUseBatchHostForType(host, jobType)), [targetHosts, jobType])
  const hostGroups = useMemo(() => Array.from(new Set(selectableHosts.map((host) => host.group).filter(Boolean))).sort(), [selectableHosts])

  const lookupChange = async (value?: string) => {
    const key = value?.trim() || form.getFieldValue('externalChangeKey')?.trim()
    if (!key) {
      setChangePreview(undefined)
      setChangeLookupError('')
      return
    }
    setChangeLookupLoading(true)
    setChangeLookupError('')
    try {
      setChangePreview(await resolvePlaneChange(key))
    } catch (error) {
      setChangePreview(undefined)
      setChangeLookupError(getErrorMessage(error, 'Plane 变更单查询失败'))
    } finally {
      setChangeLookupLoading(false)
    }
  }

  const load = async () => {
    setLoading(true)
    try {
      const [nextJobs, nextHosts] = await Promise.all([listBatchJobs(), queryHosts({})])
      setJobs(nextJobs)
      setSelectedJob((current) => current ? nextJobs.find((job) => job.id === current.id) ?? current : undefined)
      setHosts(nextHosts)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  useEffect(() => {
    if (!jobs.some((job) => job.status === 'running' || job.rollbackStatus === 'running')) return undefined
    const timer = window.setInterval(() => void load(), 5000)
    return () => window.clearInterval(timer)
  }, [jobs])

  const stats = useMemo(() => ({
    total: jobs.length,
    success: jobs.filter((job) => job.status === 'success').length,
    running: jobs.filter((job) => job.status === 'running').length,
    failed: jobs.filter((job) => job.status === 'failed' || job.status === 'partial').length,
  }), [jobs])

  const submit = async (values: CreateBatchJobValues) => {
    setSubmitting(true)
    try {
      let payload: CreateBatchJobValues = { ...values, targetMode: values.targetMode || 'hosts' }
      if (payload.targetMode === 'group') payload.hostIds = []
      if (values.type === 'upload_file') {
        const originFile = selectedFile ?? fileList[0]?.originFileObj
        if (!originFile) throw new Error('请上传文件')
        if (originFile.size > MAX_UPLOAD_FILE_SIZE) throw new Error('单个上传文件不能超过 5MB')
        payload = { ...payload, fileName: values.fileName || originFile.name, fileContentBase64: await fileToBase64(originFile) }
      }
      if (values.type === 'compare_file' || values.type === 'download_file') {
        payload = { ...payload, maxFileSize: values.maxFileSize || DEFAULT_FILE_READ_LIMIT }
      }
      const job = await createBatchJob(payload)
      message.success(`批处理已提交：${job.summary}`)
      setModalOpen(false)
      form.resetFields()
      setFileList([])
      setSelectedFile(undefined)
      setChangePreview(undefined)
      setChangeLookupError('')
      await load()
      setSelectedJob(job)
    } catch (error) {
      message.error(getErrorMessage(error, '批处理提交失败'))
    } finally {
      setSubmitting(false)
    }
  }

  const submitFailedRerun = async (job: BatchJob) => {
    setRerunningJobId(job.id)
    try {
      const rerun = await rerunFailedBatchJob(job.id)
      message.success(`已提交 ${rerun.totalTargets} 台失败主机重跑`)
      await load()
      setSelectedJob(rerun)
    } catch (error) {
      message.error(getErrorMessage(error, '失败主机重跑提交失败'))
    } finally {
      setRerunningJobId(undefined)
    }
  }

  const actOnJob = async (action: (id: string) => Promise<BatchJob>, id: string, successText: string) => {
    try {
      const updated = await action(id)
      message.success(successText)
      await load()
      setSelectedJob(updated)
    } catch (error) { message.error(getErrorMessage(error, '操作失败')) }
  }

  const approvalButtons = (job: BatchJob) => job.status === 'pending_approval' && job.requestedById !== currentUserId ? <PermissionGate permission={PERMISSIONS.BATCH_EXECUTE}>
    <Popconfirm title="批准执行该批处理任务？" onConfirm={() => void actOnJob(approveBatchJob, job.id, '已批准，任务开始执行')}><Button size="small" type="primary">批准</Button></Popconfirm>
    <Popconfirm title="拒绝该批处理任务？" onConfirm={() => void actOnJob(rejectBatchJob, job.id, '已拒绝')}><Button size="small" danger>拒绝</Button></Popconfirm>
  </PermissionGate> : null

  const rollbackButton = (job: BatchJob) => ['upload_file', 'run_script'].includes(job.type) && ['success', 'partial', 'failed'].includes(job.status) && job.successTargets > 0 && !job.rollbackStatus ? <PermissionGate permission={PERMISSIONS.BATCH_EXECUTE}>
    <Popconfirm title="执行回滚？" description="仅回滚此前执行成功的主机。" onConfirm={() => void actOnJob(rollbackBatchJob, job.id, '回滚已开始')}><Button size="small">回滚</Button></Popconfirm>
  </PermissionGate> : null

  const confirmFailedRerun = (job: BatchJob) => {
    Modal.confirm({
      title: `确认重跑 ${job.failedTargets} 台失败主机？`,
      content: (
        <Space direction="vertical">
          <Typography.Text>任务类型：{typeLabel[job.type]}</Typography.Text>
          {job.targets.some((target) => target.outcomeUnknown) && <Alert type="warning" showIcon message="存在远端结果待确认的主机，请核验文件或进程状态后再重跑。" />}
          <Typography.Text type="danger">远程超时或 API 中断不代表命令未执行，失败主机可能已经产生部分副作用。请先确认目标状态，并确保脚本或操作可以安全重复执行。</Typography.Text>
          <Typography.Text type="secondary">重复请求会返回同一重跑任务，不会再次创建执行。</Typography.Text>
        </Space>
      ),
      okText: '确认重跑',
      cancelText: '取消',
      okButtonProps: { danger: job.type === 'run_script' },
      onOk: () => submitFailedRerun(job),
    })
  }

  const rerunButton = (job: BatchJob) => job.status !== 'running' && job.failedTargets > 0 ? (
    <PermissionGate permission={PERMISSIONS.BATCH_EXECUTE}>
      <Button type="link" icon={<RetweetOutlined />} loading={rerunningJobId === job.id} disabled={Boolean(rerunningJobId && rerunningJobId !== job.id)} onClick={() => confirmFailedRerun(job)}>重跑失败主机</Button>
    </PermissionGate>
  ) : null

  const jobColumns: ColumnsType<BatchJob> = [
    { title: '任务名称', dataIndex: 'name', render: (_, record) => <Space direction="vertical" size={0}><Typography.Text strong>{record.name}</Typography.Text><Typography.Text type="secondary">{typeLabel[record.type]}</Typography.Text></Space> },
    { title: '状态', dataIndex: 'status', render: (value, record) => <Tag color={record.targets.some((target) => target.outcomeUnknown) ? 'orange' : statusColor[value]}>{record.targets.some((target) => target.outcomeUnknown) ? '结果待确认' : statusText(value)}</Tag> },
    { title: '进度', width: 150, render: (_, record) => <Progress percent={jobProgress(record)} size="small" status={record.status === 'failed' ? 'exception' : record.status === 'success' ? 'success' : 'active'} /> },
    { title: '目标', render: (_, record) => `${record.successTargets}/${record.totalTargets} 成功，${record.failedTargets} 失败` },
    {
      title: '文件/目录',
      render: (_, record) => isFileJob(record.type)
        ? <Space direction="vertical" size={0}><Typography.Text>{record.fileName} → {record.targetDirectory}</Typography.Text>{record.fileMd5 || record.baselineMd5 ? <Typography.Text type="secondary" code>MD5 {record.fileMd5 || record.baselineMd5}</Typography.Text> : null}{record.hostGroup ? <Typography.Text type="secondary">主机组：{record.hostGroup}</Typography.Text> : null}</Space>
        : '-',
    },
    { title: '操作人', dataIndex: 'operator' },
    { title: '开始时间', dataIndex: 'startedAt', width: 180 },
    { title: '摘要', dataIndex: 'summary' },
    { title: '变更单', width: 140, render: (_, record) => record.externalChange ? <a href={record.externalChange.url} target="_blank" rel="noreferrer">{record.externalChange.externalKey}</a> : '-' },
    { title: '操作', width: 290, render: (_, record) => <Space wrap><Button type="link" onClick={() => setSelectedJob(record)}>日志</Button>{approvalButtons(record)}{rollbackButton(record)}{rerunButton(record)}</Space> },
  ]

  const targetColumns: ColumnsType<BatchJobTarget> = [
    { title: '主机', render: (_, record) => <Space direction="vertical" size={0}><Typography.Text>{record.hostIp}</Typography.Text><Typography.Text type="secondary">{record.hostname}</Typography.Text></Space> },
    { title: '状态', dataIndex: 'status', render: (value, record) => <Tag color={record.outcomeUnknown ? 'orange' : statusColor[value]}>{record.outcomeUnknown ? '结果待确认' : statusText(value)}</Tag> },
    { title: '远端路径', dataIndex: 'remotePath', render: (value) => value || '-' },
    { title: '退出码', dataIndex: 'exitCode', render: (value) => value ?? '-' },
    { title: '摘要', dataIndex: 'summary' },
    { title: '完成时间', dataIndex: 'completedAt', width: 180, render: (value) => value || '-' },
  ]

  const selectedTargets = selectedJob ? [...selectedJob.targets].sort((a, b) => (targetStatusOrder[a.status] ?? 9) - (targetStatusOrder[b.status] ?? 9)) : []

  const resultColumns: ColumnsType<BatchJobTarget> = [
    {
      title: '主机',
      width: 190,
      render: (_, record) => <Space direction="vertical" size={0}><Typography.Text strong>{record.hostIp}</Typography.Text><Typography.Text type="secondary">{record.hostname}</Typography.Text></Space>,
    },
    { title: '状态', dataIndex: 'status', width: 90, render: (value, record) => <Tag color={record.outcomeUnknown ? 'orange' : statusColor[value]}>{record.outcomeUnknown ? '结果待确认' : statusText(value)}</Tag> },
    {
      title: '文件信息',
      width: 260,
      render: (_, record) => selectedJob && (selectedJob.type === 'compare_file' || selectedJob.type === 'download_file') ? (
        <Space direction="vertical" size={0}>
          <Typography.Text>大小：{formatBytes(bytesOf(record.stdout) ?? record.artifacts?.[0]?.size)}</Typography.Text>
          <Typography.Text code copyable={{ text: md5Of(record.stdout) || record.artifacts?.[0]?.md5 || '' }}>MD5 {md5Of(record.stdout) || record.artifacts?.[0]?.md5 || '-'}</Typography.Text>
          {selectedJob.type === 'download_file' && record.artifacts?.[0] ? <Button size="small" icon={<DownloadOutlined />} onClick={() => downloadBatchArtifact(selectedJob.id, record.artifacts![0])}>下载</Button> : null}
        </Space>
      ) : <Typography.Text type="secondary">退出码：{record.exitCode ?? '-'}</Typography.Text>,
    },
    {
      title: '执行结果',
      render: (_, record) => (
        <Space direction="vertical" style={{ width: '100%' }} size="small">
          <Typography.Text type={record.status === 'failed' ? 'danger' : 'secondary'}>{record.summary}</Typography.Text>
          <Row gutter={12}>
            <Col span={12}>
              <Flex justify="space-between" align="center" style={{ marginBottom: 4 }}>
                <Typography.Text strong>stdout</Typography.Text>
                <Button size="small" onClick={() => navigator.clipboard.writeText(record.stdout || '')}>复制</Button>
              </Flex>
              <pre className="self-healing-log" style={{ maxHeight: 180, overflow: 'auto' }}>{outputText(record.stdout)}</pre>
            </Col>
            <Col span={12}>
              <Flex justify="space-between" align="center" style={{ marginBottom: 4 }}>
                <Typography.Text strong>stderr</Typography.Text>
                <Button size="small" onClick={() => navigator.clipboard.writeText(record.stderr || '')}>复制</Button>
              </Flex>
              <pre className="self-healing-log" style={{ maxHeight: 180, overflow: 'auto' }}>{outputText(record.stderr)}</pre>
            </Col>
          </Row>
        </Space>
      ),
    },
  ]

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card>
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <Typography.Title level={3}>批处理</Typography.Title>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>面向已纳管主机批量上传文件、执行脚本、小文件对比和下载，并集中查看执行记录和输出日志。</Typography.Paragraph>
          </div>
          <PermissionGate permission={PERMISSIONS.BATCH_EXECUTE}>
            <Button type="primary" icon={<FileAddOutlined />} onClick={() => setModalOpen(true)}>新建批处理</Button>
          </PermissionGate>
        </div>
      </Card>

      <Alert type="warning" showIcon message="批处理不会在 API 中传主机密码：Linux 默认使用平台 SSH 密钥；Windows 脚本、上传、下载、对比都走 Agent 通道。Windows 文件类任务需要目标 Agent 已升级到支持文件批处理的版本；文件对比/下载仅支持小文件，平台会先校验大小并记录 MD5。" />

      <Row gutter={[16, 16]}>
        <Col xs={24} md={6}><Card><Statistic title="任务总数" value={stats.total} prefix={<FileAddOutlined />} /></Card></Col>
        <Col xs={24} md={6}><Card><Statistic title="执行中" value={stats.running} valueStyle={{ color: stats.running ? '#1677ff' : undefined }} /></Card></Col>
        <Col xs={24} md={6}><Card><Statistic title="成功任务" value={stats.success} valueStyle={{ color: '#52c41a' }} /></Card></Col>
        <Col xs={24} md={6}><Card><Statistic title="需关注任务" value={stats.failed} valueStyle={{ color: stats.failed ? '#faad14' : '#52c41a' }} /></Card></Col>
      </Row>

      <Card title="执行记录" extra={<Button icon={<ReloadOutlined />} onClick={load}>刷新</Button>}>
        <Table rowKey="id" loading={loading} columns={jobColumns} dataSource={jobs} pagination={{ pageSize: 8 }} />
      </Card>

      <Modal
        title="新建批处理"
        open={modalOpen}
        onCancel={() => {
          setModalOpen(false)
          setFileList([])
          setSelectedFile(undefined)
        }}
        onOk={() => form.submit()}
        okText="创建并执行"
        cancelText="取消"
        confirmLoading={submitting}
        width={820}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" initialValues={{ type: 'upload_file', targetMode: 'hosts', targetOs: 'Linux', maxFileSize: DEFAULT_FILE_READ_LIMIT, connectTimeoutSeconds: 15, executionTimeoutSeconds: 120, fileTimeoutSeconds: 120 }} onFinish={submit}>
          <Form.Item name="name" label="任务名称" rules={[{ required: true, message: '请输入任务名称' }]}><Input placeholder="例如：批量对比配置文件" /></Form.Item>
          <Form.Item name="type" label="任务类型" rules={[{ required: true }]}><Radio.Group optionType="button" buttonStyle="solid" options={[{ label: '批量上传文件', value: 'upload_file' }, { label: '批量执行脚本', value: 'run_script' }, { label: '小文件对比', value: 'compare_file' }, { label: '小文件下载', value: 'download_file' }]} /></Form.Item>
          <Form.Item name="externalChangeKey" label="外部变更单（Plane）" extra="关联后，后端会在执行前校验变更单状态；仅当全部执行成功时才向 Plane 回复结果，失败或部分失败只在平台显示。">
            <Input.Search placeholder="例如 OPS-123" enterButton="校验" loading={changeLookupLoading} onSearch={lookupChange} />
          </Form.Item>
          {changePreview && <Alert type="success" showIcon message={<Space><Typography.Text strong>{changePreview.externalKey}</Typography.Text><Typography.Text>{changePreview.title}</Typography.Text></Space>} description={<Space wrap><Tag color="blue">状态组：{changePreview.stateGroup || '未提供'}</Tag>{changePreview.approvalStatus && <Tag color="green">审批：{changePreview.approvalStatus}</Tag>}<a href={changePreview.url} target="_blank" rel="noreferrer">打开 Plane</a></Space>} style={{ marginBottom: 16 }} />}
          {changeLookupError && <Alert type="error" showIcon message="变更单校验失败" description={changeLookupError} style={{ marginBottom: 16 }} />}
          <Form.Item name="targetOs" label="目标系统" rules={[{ required: true }]}><Radio.Group optionType="button" buttonStyle="solid" onChange={() => form.setFieldsValue({ hostIds: [], hostGroup: undefined })} options={[{ label: 'Linux', value: 'Linux' }, { label: 'Windows', value: 'Windows' }]} /></Form.Item>
          <Form.Item name="targetMode" label="目标范围" rules={[{ required: true }]}><Radio.Group optionType="button" buttonStyle="solid" onChange={() => form.setFieldsValue({ hostIds: [], hostGroup: undefined })} options={[{ label: '指定主机', value: 'hosts' }, { label: '主机组', value: 'group' }]} /></Form.Item>
          {targetMode === 'hosts' ? (
            <Form.Item
              name="hostIds"
              label="目标主机"
              rules={[{ required: true, message: '请选择目标主机' }]}
              extra={targetHosts.length && !selectableHosts.length ? (targetOs === 'Windows' ? 'Windows 批处理通过 Agent 通道执行，请确认目标主机在线且 Agent 正常；文件类任务还需要先批量更新到新版 Agent。' : 'Linux 批处理默认使用平台 SSH 密钥，请确认目标机已安装平台公钥。') : undefined}
            >
              <Select
                mode="multiple"
                placeholder={`选择 ${targetOs} 主机`}
                options={targetHosts.map((host) => ({
                  label: batchHostLabelForType(host, jobType),
                  value: host.id,
                  disabled: !canUseBatchHostForType(host, jobType),
                }))}
              />
            </Form.Item>
          ) : (
            <Form.Item name="hostGroup" label="主机组" rules={[{ required: true, message: '请选择主机组' }]} extra="按主机组执行时，服务端会自动解析该组内已纳管主机。">
              <Select placeholder={`选择 ${targetOs} 主机组`} options={hostGroups.map((group) => ({ label: group, value: group }))} />
            </Form.Item>
          )}

          {isFileJob(jobType) ? (
            <>
              <Form.Item name="targetDirectory" label="目标目录" rules={[{ required: true, message: targetOs === 'Windows' ? '请输入 Windows 盘符绝对路径' : '请输入 Linux 绝对路径' }]}><Input placeholder={targetOs === 'Windows' ? 'C:\\Temp\\ops-upload' : '/tmp/ops-upload'} /></Form.Item>
              <Form.Item name="fileName" label={jobType === 'upload_file' ? '远端文件名' : '文件名'} rules={jobType === 'upload_file' ? undefined : [{ required: true, message: '请输入文件名' }]}><Input placeholder={jobType === 'upload_file' ? '默认使用上传文件名' : '例如 app.conf'} /></Form.Item>
              {jobType === 'upload_file' ? (
                <Form.Item label="上传文件" required>
                  <Upload
                    beforeUpload={(file) => {
                      if (file.size > MAX_UPLOAD_FILE_SIZE) {
                        message.error('单个上传文件不能超过 5MB')
                        return Upload.LIST_IGNORE
                      }
                      setSelectedFile(file)
                      return false
                    }}
                    maxCount={1}
                    fileList={fileList}
                    onChange={({ fileList: nextFileList }) => {
                      setFileList(nextFileList)
                      if (!nextFileList.length) setSelectedFile(undefined)
                    }}
                    onRemove={() => {
                      setSelectedFile(undefined)
                      return true
                    }}
                  >
                    <Button icon={<UploadOutlined />}>选择文件</Button>
                  </Upload>
                </Form.Item>
              ) : (
                <Form.Item name="maxFileSize" label="单文件大小限制" extra="默认 1MB，最大 5MB；超过限制会在远端读取前失败。">
                  <InputNumber min={1} max={MAX_UPLOAD_FILE_SIZE} step={1024} style={{ width: '100%' }} addonAfter="bytes" />
                </Form.Item>
              )}
            </>
          ) : (<>
            <Form.Item name="script" label="脚本内容" rules={[{ required: true, message: '请输入脚本内容' }]}><Input.TextArea rows={10} placeholder={targetOs === 'Windows' ? 'Write-Output $env:COMPUTERNAME\nGet-Date\nGet-PSDrive C' : '#!/bin/bash\nset -e\nhostname\ndf -h /'} /></Form.Item>
            <Form.Item name="rollbackScript" label="回滚脚本" rules={[{ required: true, message: '请输入回滚脚本' }]}><Input.TextArea rows={5} /></Form.Item>
          </>)}
          <Row gutter={16}>
            {targetOs === 'Linux' && <Col span={12}><Form.Item name="connectTimeoutSeconds" label="连接超时（秒）" rules={[{ required: true, type: 'number', min: 1, max: 120 }]}><InputNumber min={1} max={120} precision={0} style={{ width: '100%' }} /></Form.Item></Col>}
            <Col span={12}>
              {jobType === 'run_script' ? <Form.Item name="executionTimeoutSeconds" label="脚本执行超时（秒）" rules={[{ required: true, type: 'number', min: 1, max: targetOs === 'Windows' ? 120 : 3600 }]} extra={targetOs === 'Windows' ? '使用现有 Agent，最长 120 秒。超时后需核验远端状态。' : '从脚本开始执行计时，最长 1 小时。超时后需核验远端状态。'}><InputNumber min={1} max={targetOs === 'Windows' ? 120 : 3600} precision={0} style={{ width: '100%' }} /></Form.Item>
                : <Form.Item name="fileTimeoutSeconds" label={targetOs === 'Windows' ? '文件执行预算（秒）' : '单步文件操作超时（秒）'} rules={[{ required: true, type: 'number', min: 1, max: 3600 }]} extra={targetOs === 'Windows' ? '用于计算回传等待期限；超时不会保证远端文件操作停止。' : '每次传输、读取或校验的等待上限。'}><InputNumber min={1} max={3600} precision={0} style={{ width: '100%' }} /></Form.Item>}
            </Col>
          </Row>
        </Form>
      </Modal>

      <Modal
        title={selectedJob ? `执行日志：${selectedJob.name}` : '执行日志'}
        open={Boolean(selectedJob)}
        onCancel={() => setSelectedJob(undefined)}
        footer={selectedJob ? <Space>{approvalButtons(selectedJob)}{rollbackButton(selectedJob)}{rerunButton(selectedJob)}<Button onClick={() => setSelectedJob(undefined)}>关闭</Button></Space> : null}
        width={1200}
      >
        {selectedJob && (
          <Tabs items={[{
            key: 'results',
            label: '执行结果',
            children: (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Alert showIcon type={selectedJob.status === 'failed' ? 'error' : selectedJob.status === 'partial' || selectedJob.status === 'pending_approval' ? 'warning' : selectedJob.status === 'running' ? 'info' : 'success'} message={`${statusText(selectedJob.status)}：${selectedJob.summary}`} description={selectedJob.rollbackStatus ? `回滚状态：${selectedJob.rollbackStatus}` : selectedJob.status === 'running' ? '任务执行中，页面会每 5 秒自动刷新。' : undefined} />
                {selectedJob.externalChange && <a href={selectedJob.externalChange.url} target="_blank" rel="noreferrer">Plane 变更单：{selectedJob.externalChange.externalKey} · {selectedJob.externalChange.title}</a>}
                <Typography.Text type="secondary">连接超时：{selectedJob.connectTimeoutSeconds ?? 15} 秒；脚本执行：{selectedJob.executionTimeoutSeconds ?? 120} 秒；文件操作：{selectedJob.fileTimeoutSeconds ?? 120} 秒。重跑沿用这些配置。</Typography.Text>
                {selectedJob.targets.some((target) => target.outcomeUnknown) && <Alert type="warning" showIcon message="部分主机远端结果待确认：超时或连接中断不代表操作未执行，请核验后再重跑。" />}
                <Table rowKey="id" columns={resultColumns} dataSource={selectedTargets} pagination={false} />
              </Space>
            ),
          }, {
            key: 'targets',
            label: '主机明细/日志',
            children: <Table rowKey="id" columns={targetColumns} dataSource={selectedTargets} pagination={false} expandable={{ expandedRowRender: (record) => <Space direction="vertical" style={{ width: '100%' }}><Typography.Text strong>stdout</Typography.Text><pre className="self-healing-log">{outputText(record.stdout)}</pre><Typography.Text strong>stderr</Typography.Text><pre className="self-healing-log">{outputText(record.stderr)}</pre>{record.rollbackStatus && <Typography.Text>回滚：{record.rollbackStatus} {record.rollbackSummary}</Typography.Text>}</Space> }} />,
          }, {
            key: 'script',
            label: '脚本/参数',
            children: <pre className="self-healing-log">{selectedJob.type === 'run_script' ? selectedJob.script : `类型：${typeLabel[selectedJob.type]}\n目标范围：${selectedJob.targetMode === 'group' ? `主机组 ${selectedJob.hostGroup}` : '指定主机'}\n文件：${selectedJob.fileName || '-'}\n目标目录：${selectedJob.targetDirectory || '-'}\nMD5：${selectedJob.fileMd5 || selectedJob.baselineMd5 || '-'}`}</pre>,
          }]} />
        )}
      </Modal>
    </Space>
  )
}
