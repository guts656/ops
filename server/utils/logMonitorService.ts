const ASSOCIATED_SERVICE_PATTERN = /^\s*(?:关联服务|健康服务|health[ _-]?service)\s*[:：=]\s*(.+?)\s*$/im

export function associatedServiceFromDescription(description?: string) {
  const matched = String(description || '').match(ASSOCIATED_SERVICE_PATTERN)?.[1]?.trim()
  return matched ? matched.slice(0, 200) : undefined
}

export function resolveLogMonitorAlertService(rule: { description?: string; service?: string }, fallback?: string) {
  return associatedServiceFromDescription(rule.description) || rule.service?.trim() || fallback?.trim() || undefined
}
