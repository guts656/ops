const sensitiveKeyPattern = /(authorization|cookie|credential|password|passwd|private[_-]?key|secret|token|api[_-]?key)/i
const bearerPattern = /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi
const credentialValuePattern = /((?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*)[^\s,;]+/gi

function sanitizeString(value: string) {
  return value
    .replace(bearerPattern, 'Bearer [REDACTED]')
    .replace(credentialValuePattern, (_match, prefix: string) => `${prefix}[REDACTED]`)
}

export function sanitizeAiData(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[MAX_DEPTH]'
  if (typeof value === 'string') return sanitizeString(value)
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map((item) => sanitizeAiData(item, depth + 1))

  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    sensitiveKeyPattern.test(key) ? '[REDACTED]' : sanitizeAiData(item, depth + 1),
  ]))
}
