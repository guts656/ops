export function parseBoSettingExport(text: string) {
  const entries: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
  if (!Array.isArray(entries)) throw new Error('请选择 BO 导出的配置 JSON')

  const options = new Map<string, { service: string; version: string }>()
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || typeof entry.service !== 'string' || typeof entry.version !== 'string') continue
    if (!entry.setting || typeof entry.setting !== 'object' || Array.isArray(entry.setting)) continue
    const service = entry.service.trim()
    const version = entry.version.trim()
    if (!service || !version || service.length > 120 || version.length > 120) continue
    options.set(JSON.stringify([service, version]), { service, version })
  }
  if (!options.size) throw new Error('文件中没有可绑定的服务配置')
  return [...options.entries()]
    .map(([value, entry]) => ({ value, ...entry, label: `${entry.service} · ${entry.version}` }))
    .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN', { numeric: true }))
}
