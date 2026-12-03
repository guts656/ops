import type { NextFunction, Request, Response } from 'express'
import { ZodError } from 'zod'
import { isProduction } from '../config/env.ts'
import { requestTraceId } from './trace.ts'
import { HttpError } from '../utils/httpError.ts'

const businessErrors = [
  '用户名已存在',
  '未知角色',
  '包含未知权限',
  '不能禁用或删除最后一个启用的管理员',
  '不能禁用当前登录账号',
  '不能删除当前登录账号',
  '日志监控规则至少需要一个关键字',
  'xm2 monitor.json 不是有效 JSON',
  'xm2 JSON 必须是数组，或包含 data/rules/items 数组',
  '请填写远程用户名、认证方式和端口',
  'Windows WinRM 当前仅支持密码认证',
  'Windows 当前请使用离线 Agent 安装，不再支持密钥远程纳管',
  '请输入密码',
  '请输入 SSH 私钥',
]

export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction) {
  const traceId = requestTraceId(req)

  if (error instanceof ZodError) {
    const detail = error.issues[0]?.message
    return res.status(400).json({ message: detail ? `请求参数不正确：${detail}` : '请求参数不正确', issues: error.issues, traceId })
  }

  if (error instanceof HttpError) {
    if (error.status >= 500) console.error(`[${traceId || '-'}] External request error:`, error)
    return res.status(error.status).json({ message: error.message, traceId })
  }

  const rawMessage = error instanceof Error ? error.message : '服务器内部错误'
  const status = businessErrors.includes(rawMessage) ? 400 : 500
  if (status >= 500) console.error(`[${traceId || '-'}] Unhandled request error:`, error)
  const message = status >= 500 && isProduction ? '服务器内部错误' : rawMessage
  return res.status(status).json({ message, traceId })
}
