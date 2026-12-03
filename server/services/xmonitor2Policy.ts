export interface XMonitorMachine { mid: string; name: string }
export interface XMonitorCheck {
  mid: string
  key: string
  type: string
  interval?: string
  more?: { ignore?: boolean; name?: string; file?: string; disk?: string; host?: string; port?: string; describe?: string; word?: string; mode?: string }
}
export type XMonitorStatus = [string, string, string, string | number, unknown?]

export function xmonitorFingerprint(mid: string, key: string) {
  return `xmonitor2:${mid}:${key}`
}

export function xmonitorAlertText(check: { host: string; type: string; object: string; trigger: string; detail: string; observedAt: string }) {
  const shortObject = check.object.split(/[\\/]/).at(-1)?.slice(0, 90) || check.object
  const title = `${check.host} · ${shortObject} ${check.trigger || '异常'}`
  const content = [
    `监控类型：${check.type}`,
    `检查对象：${check.object}`,
    ...(check.trigger ? [`触发条件：${check.trigger}`] : []),
    ...(check.detail ? [`检查结果：${check.detail}`] : []),
    `监控时间：${check.observedAt}`,
  ].join('\n')
  return { title, content }
}

export function activeXMonitorChecks(machines: XMonitorMachine[], checks: XMonitorCheck[], statuses: XMonitorStatus[], now = new Date()) {
  const names = new Map(machines.map((item) => [item.mid, item.name]))
  const definitions = new Map(checks.filter((item) => item.mid && item.key).map((item) => [xmonitorFingerprint(item.mid, item.key), item]))
  const latest = new Map<string, XMonitorStatus>()
  for (const status of statuses) {
    if (!Array.isArray(status) || status.length < 4) continue
    const fingerprint = xmonitorFingerprint(String(status[1]), String(status[2]))
    const previous = latest.get(fingerprint)
    if (!previous || String(status[0]) > String(previous[0])) latest.set(fingerprint, status)
  }

  return [...latest].flatMap(([fingerprint, status]) => {
    const check = definitions.get(fingerprint)
    if (!check || check.more?.ignore === true) return []
    const observedAt = new Date(`${String(status[0]).replace(' ', 'T')}+08:00`)
    const intervalSeconds = Number(check.interval)
    const maxAgeMs = Math.min(Math.max((Number.isFinite(intervalSeconds) ? intervalSeconds : 60) * 3_000, 600_000), 7_200_000)
    if (!Number.isFinite(observedAt.getTime()) || now.getTime() - observedAt.getTime() > maxAgeMs || observedAt.getTime() - now.getTime() > 300_000) return []
    const more = check.more || {}
    const object = more.name || more.file || more.disk || [more.host, more.port].filter(Boolean).join(':') || check.key
    const word = typeof more.word === 'string' ? more.word.replace(/\s+/g, ' ').trim().slice(0, 100) : ''
    const action = more.mode === 'include' ? '包含关键字' : more.mode === 'exclude' ? '未包含关键字' : '匹配关键字'
    const trigger = check.type === 'fileContent' && word ? `${action}「${word}」` : ''
    return [{ fingerprint, mid: check.mid, key: check.key, host: names.get(check.mid) || check.mid, type: check.type, object: String(object).slice(0, 200), trigger, detail: typeof status[4] === 'string' ? status[4].slice(0, 300) : '', observedAt: status[0], abnormal: String(status[3]) !== '0' }]
  })
}
