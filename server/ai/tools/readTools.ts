import { z } from 'zod'
import { PERMISSIONS } from '../../config/permissions'
import { getAlert, queryAlerts } from '../../data/alerts'
import { queryAuditLogs } from '../../data/auditLogs'
import { getDashboardData } from '../../data/dashboard'
import { getHost, getHostResourceTrend, queryHosts } from '../../data/hosts'
import { queryLogs } from '../../data/logs'
import { AiToolRegistry } from '../toolRegistry'

const stringProperty = (description: string) => ({ type: 'string', description })
const integerProperty = (description: string) => ({ type: 'integer', minimum: 1, maximum: 50, description })

function hostView(host: Awaited<ReturnType<typeof getHost>>) {
  if (!host) return undefined
  const { id, ip, hostname, os, osVersion, status, agentStatus, agentVersion, cpu, memory, disk, group, tags, owner, lastHeartbeat, maintenanceEnabled, maintenanceReason, maintenanceUntil } = host
  return { id, ip, hostname, os, osVersion, status, agentStatus, agentVersion, cpu, memory, disk, group, tags, owner, lastHeartbeat, maintenanceEnabled, maintenanceReason, maintenanceUntil }
}

function alertView(alert: Awaited<ReturnType<typeof getAlert>>) {
  if (!alert) return undefined
  const { id, level, time, service, content, owner, status, diagnosis, source, title, occurrenceCount, firstOccurrenceAt, lastOccurrenceAt, isSuppressed, relatedType, relatedId, hostTargets } = alert
  return { id, level, time, service, content, owner, status, diagnosis, source, title, occurrenceCount, firstOccurrenceAt, lastOccurrenceAt, isSuppressed, relatedType, relatedId, hostTargets }
}

export function createReadToolRegistry() {
  return new AiToolRegistry()
    .register({
      name: 'query_alerts',
      description: '查询平台告警。用于分析当前或历史告警，只返回有限条结果。',
      requiredPermission: PERMISSIONS.ALERTS_VIEW,
      inputSchema: z.object({ service: z.string().max(100).optional(), keyword: z.string().max(200).optional(), source: z.string().max(100).optional(), active: z.boolean().optional(), pageSize: z.number().int().min(1).max(50).default(20) }),
      jsonSchema: { type: 'object', additionalProperties: false, properties: { service: stringProperty('服务名'), keyword: stringProperty('关键词'), source: stringProperty('告警来源'), active: { type: 'boolean', description: '是否仅查询未解决告警' }, pageSize: integerProperty('返回条数') } },
      execute: async (_context, input) => {
        const page = await queryAlerts({ ...input, page: 1 })
        return { ...page, data: page.data.map((alert) => alertView(alert)) }
      },
    })
    .register({
      name: 'get_alert',
      description: '按告警 ID 获取告警详情。',
      requiredPermission: PERMISSIONS.ALERTS_VIEW,
      inputSchema: z.object({ id: z.string().min(1).max(200) }),
      jsonSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: stringProperty('告警 ID') } },
      execute: async (_context, input) => alertView(await getAlert(input.id)),
    })
    .register({
      name: 'query_logs',
      description: '查询应用日志。默认时间窗口由平台日志策略控制。',
      requiredPermission: PERMISSIONS.LOGS_VIEW,
      inputSchema: z.object({ keyword: z.string().max(200).optional(), service: z.string().max(100).optional(), level: z.enum(['ERROR', 'WARN', 'INFO', 'DEBUG']).optional(), hostId: z.string().max(200).optional(), startTime: z.string().datetime().optional(), endTime: z.string().datetime().optional(), pageSize: z.number().int().min(1).max(50).default(20) }),
      jsonSchema: { type: 'object', additionalProperties: false, properties: { keyword: stringProperty('日志关键词或 Trace ID'), service: stringProperty('服务名'), level: { type: 'string', enum: ['ERROR', 'WARN', 'INFO', 'DEBUG'] }, hostId: stringProperty('主机 ID'), startTime: stringProperty('ISO 8601 开始时间'), endTime: stringProperty('ISO 8601 结束时间'), pageSize: integerProperty('返回条数') } },
      execute: async (_context, input) => {
        const page = await queryLogs({ ...input, page: 1 })
        return { ...page, data: page.data.map(({ id, time, timestamp, service, level, traceId, message, hostId, source }) => ({ id, time, timestamp, service, level, traceId, message, hostId, source })) }
      },
    })
    .register({
      name: 'query_audit_logs',
      description: '查询平台审计日志。仅对拥有审计查看权限的用户开放。',
      requiredPermission: PERMISSIONS.AUDIT_LOG_VIEW,
      inputSchema: z.object({ operator: z.string().max(100).optional(), actionType: z.string().max(100).optional(), resourceType: z.string().max(100).optional(), pageSize: z.number().int().min(1).max(50).default(20) }),
      jsonSchema: { type: 'object', additionalProperties: false, properties: { operator: stringProperty('操作者'), actionType: stringProperty('操作类型'), resourceType: stringProperty('资源类型'), pageSize: integerProperty('返回条数') } },
      execute: (_context, input) => queryAuditLogs({ ...input, page: 1 }),
    })
    .register({
      name: 'list_hosts',
      description: '查询纳管主机列表，仅返回非凭据字段。',
      requiredPermission: PERMISSIONS.HOSTS_VIEW,
      inputSchema: z.object({ keyword: z.string().max(200).optional(), status: z.string().max(50).optional(), group: z.string().max(100).optional(), tag: z.string().max(100).optional() }),
      jsonSchema: { type: 'object', additionalProperties: false, properties: { keyword: stringProperty('IP 或主机名关键词'), status: stringProperty('主机状态'), group: stringProperty('主机分组'), tag: stringProperty('主机标签') } },
      execute: async (_context, input) => (await queryHosts(input as Parameters<typeof queryHosts>[0])).map((host) => hostView(host)),
    })
    .register({
      name: 'get_host_health',
      description: '获取主机健康状态和近期资源趋势，不返回连接凭据。',
      requiredPermission: PERMISSIONS.HOSTS_VIEW,
      inputSchema: z.object({ id: z.string().min(1).max(200) }),
      jsonSchema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: stringProperty('主机 ID') } },
      execute: async (_context, input) => ({ host: hostView(await getHost(input.id)), resourceTrend: (await getHostResourceTrend(input.id)).slice(-60) }),
    })
    .register({
      name: 'get_dashboard_summary',
      description: '获取系统健康、服务、告警、主机和资源的汇总数据。',
      requiredPermission: PERMISSIONS.DASHBOARD_VIEW,
      inputSchema: z.object({}),
      jsonSchema: { type: 'object', additionalProperties: false, properties: {} },
      execute: async () => {
        const data = await getDashboardData()
        return { metrics: data.metrics, resources: data.resources, serviceHealth: data.serviceHealth, alerts: data.alerts.slice(0, 20), hosts: data.hosts, stats: data.stats }
      },
    })
}
