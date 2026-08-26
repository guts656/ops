import { DeleteOutlined, PlusOutlined, ReloadOutlined, SendOutlined, ToolOutlined } from '@ant-design/icons'
import { Alert, Avatar, Button, Card, Collapse, Empty, Input, List, Space, Spin, Tag, Typography, message } from 'antd'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { archiveAiSession, createAiSession, listAiMessages, listAiSessions, listAiToolCalls, sendAiMessage } from '../api/ai'
import { getErrorMessage } from '../api/http'

const toolLabels = {
  query_alerts: '查询告警',
  get_alert: '读取告警详情',
  query_logs: '查询日志',
  query_audit_logs: '查询审计日志',
  list_hosts: '查询主机',
  get_host_health: '读取主机健康状态',
  get_dashboard_summary: '读取系统概览',
}

export default function AIChat() {
  const [sessions, setSessions] = useState([])
  const [sessionId, setSessionId] = useState()
  const [messages, setMessages] = useState([])
  const [toolCalls, setToolCalls] = useState([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [initializing, setInitializing] = useState(true)
  const [lastFailedContent, setLastFailedContent] = useState('')

  const loadSession = useCallback(async (id) => {
    setSessionId(id)
    setInitializing(true)
    try {
      const [history, calls] = await Promise.all([listAiMessages(id), listAiToolCalls(id)])
      setMessages(history)
      setToolCalls(calls)
    } catch (error) {
      message.error(getErrorMessage(error, 'AI 会话加载失败'))
    } finally {
      setInitializing(false)
    }
  }, [])

  const refreshSessions = useCallback(async (preferredId) => {
    const items = await listAiSessions()
    setSessions(items)
    const nextId = preferredId === null ? items[0]?.id : preferredId || sessionId || items[0]?.id
    if (nextId) await loadSession(nextId)
    else setInitializing(false)
  }, [loadSession, sessionId])

  useEffect(() => {
    let cancelled = false
    async function initialize() {
      try {
        const items = await listAiSessions()
        if (cancelled) return
        setSessions(items)
        const firstSessionId = items[0]?.id
        if (!firstSessionId) {
          setInitializing(false)
          return
        }
        const [history, calls] = await Promise.all([listAiMessages(firstSessionId), listAiToolCalls(firstSessionId)])
        if (cancelled) return
        setSessionId(firstSessionId)
        setMessages(history)
        setToolCalls(calls)
        setInitializing(false)
      } catch (error) {
        if (cancelled) return
        setInitializing(false)
        message.error(getErrorMessage(error, 'AI 会话列表加载失败'))
      }
    }
    void initialize()
    return () => {
      cancelled = true
    }
  }, [])

  const startSession = async () => {
    try {
      const session = await createAiSession()
      setSessions((items) => [session, ...items])
      setMessages([])
      setToolCalls([])
      setSessionId(session.id)
    } catch (error) {
      message.error(getErrorMessage(error, '新建 AI 会话失败'))
    }
  }

  const archiveSession = async () => {
    if (!sessionId) return
    try {
      await archiveAiSession(sessionId)
      setSessionId(undefined)
      setMessages([])
      setToolCalls([])
      await refreshSessions(null)
    } catch (error) {
      message.error(getErrorMessage(error, '归档 AI 会话失败'))
    }
  }

  async function send(retryContent, retryLastMessage = false) {
    const content = (retryContent || input).trim()
    if (!content) return
    setInput('')
    let activeSessionId = sessionId
    if (!activeSessionId) {
      try {
        const session = await createAiSession()
        activeSessionId = session.id
        setSessionId(session.id)
        setSessions((items) => [session, ...items])
      } catch (error) {
        message.error(getErrorMessage(error, '新建 AI 会话失败'))
        return
      }
    }
    const optimisticId = `pending-${Date.now()}`
    setMessages((items) => [...items, { id: optimisticId, role: 'user', content }])
    setLoading(true)
    setLastFailedContent('')
    try {
      const result = await sendAiMessage(activeSessionId, content, retryLastMessage)
      setMessages(await listAiMessages(activeSessionId))
      setToolCalls((items) => [...items, ...result.toolCalls])
      await refreshSessions(activeSessionId)
    } catch (error) {
      setMessages((items) => items.filter((item) => item.id !== optimisticId))
      setLastFailedContent(content)
      message.error(getErrorMessage(error, 'AI 回复失败'))
    } finally {
      setLoading(false)
    }
  }

  const currentSession = sessions.find((session) => session.id === sessionId)
  const toolItems = useMemo(() => toolCalls.map((call) => ({
    key: call.id,
    label: <Space><ToolOutlined /><span>{toolLabels[call.toolName] || call.toolName}</span><Tag color={call.status === 'success' ? 'green' : call.status === 'failed' ? 'red' : 'blue'}>{call.status}</Tag>{call.durationMs !== undefined && <Typography.Text type="secondary">{call.durationMs} ms</Typography.Text>}</Space>,
    children: <Space direction="vertical" style={{ width: '100%' }}><Typography.Text type="secondary">Trace ID: {call.traceId || '-'}</Typography.Text><Typography.Text code>{JSON.stringify(call.arguments)}</Typography.Text>{call.error && <Alert type="error" message={call.error} />}</Space>,
  })), [toolCalls])

  return (
    <Card className="chat-card" title="AI 运维对话" extra={<Space><Button icon={<PlusOutlined />} onClick={startSession}>新会话</Button><Button icon={<DeleteOutlined />} disabled={!sessionId} onClick={archiveSession}>归档</Button></Space>}>
      <div className="ai-chat-layout">
        <List className="ai-session-list" size="small" dataSource={sessions} locale={{ emptyText: '暂无会话' }} renderItem={(session) => <List.Item className={session.id === sessionId ? 'active' : ''} onClick={() => loadSession(session.id)}><Typography.Text ellipsis>{session.title}</Typography.Text></List.Item>} />
        <div className="ai-chat-main">
          {currentSession && <Typography.Text type="secondary">{currentSession.provider} / {currentSession.model}</Typography.Text>}
          <Spin spinning={initializing}>
            <List className="chat-list" dataSource={messages} locale={{ emptyText: <Empty description="输入问题开始分析真实运维数据" /> }} renderItem={(chatMessage) => (
              <List.Item className={chatMessage.role === 'user' ? 'chat-item user' : 'chat-item'}>
                <Space align="start"><Avatar>{chatMessage.role === 'user' ? '你' : 'AI'}</Avatar><div className="chat-bubble"><Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{chatMessage.content}</Typography.Paragraph></div></Space>
              </List.Item>
            )} />
          </Spin>
          {loading && <Typography.Text type="secondary">AI 正在分析并调用只读工具...</Typography.Text>}
          {lastFailedContent && <Alert type="error" showIcon message="上次发送失败" action={<Button size="small" icon={<ReloadOutlined />} onClick={() => send(lastFailedContent, true)}>重试</Button>} />}
          {toolItems.length > 0 && <Collapse ghost size="small" items={[{ key: 'tools', label: `工具调用审计（${toolItems.length}）`, children: <Collapse size="small" items={toolItems} /> }]} />}
          <Space.Compact style={{ width: '100%', marginTop: 16 }}>
            <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} value={input} disabled={loading} onChange={(event) => setInput(event.target.value)} onPressEnter={(event) => { if (!event.shiftKey) { event.preventDefault(); void send() } }} placeholder="输入运维问题，例如：分析当前未解决告警并给出处置建议" />
            <Button type="primary" icon={<SendOutlined />} loading={loading} onClick={() => send()}>发送</Button>
          </Space.Compact>
        </div>
      </div>
    </Card>
  )
}
