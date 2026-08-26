import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import net from 'node:net'
import { promisify } from 'node:util'
import type { RemoteConnectionInput } from './types'
import { runSshCommand } from './ssh'
import { runWinrmCommand } from './winrm'

const execFileAsync = promisify(execFile)

export type NetworkProbeType = 'ping' | 'tcp' | 'dns' | 'http'
export interface NetworkProbeInput { type: NetworkProbeType; target: string; port?: number; url?: string; method?: 'GET' | 'HEAD'; keyword?: string; expectedStatus?: number; expectedAddress?: string; timeoutMs: number }
export interface NetworkProbeResult { ok: boolean; latencyMs: number; resolvedAddress?: string; statusCode?: number; responseSnippet: string; errorMessage?: string }

function compact(value: string, limit = 1000) { return value.replace(/\0/g, '').trim().slice(0, limit) }

async function localPing(input: NetworkProbeInput): Promise<NetworkProbeResult> {
  const started = Date.now()
  try {
    const seconds = Math.max(1, Math.ceil(input.timeoutMs / 1000))
    const args = process.platform === 'win32' ? ['-n', '1', '-w', String(input.timeoutMs), input.target] : ['-c', '1', '-W', String(seconds), input.target]
    const result = await execFileAsync('ping', args, { timeout: input.timeoutMs + 1000, windowsHide: true })
    return { ok: true, latencyMs: Date.now() - started, responseSnippet: compact(result.stdout) }
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - started, responseSnippet: '', errorMessage: error instanceof Error ? error.message : String(error) }
  }
}

function localTcp(input: NetworkProbeInput): Promise<NetworkProbeResult> {
  return new Promise((resolve) => {
    const started = Date.now()
    const socket = net.createConnection({ host: input.target, port: input.port! })
    let settled = false
    const finish = (ok: boolean, errorMessage?: string) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve({ ok, latencyMs: Date.now() - started, responseSnippet: '', errorMessage })
    }
    socket.setTimeout(input.timeoutMs, () => finish(false, `TCP 连接超时（${input.timeoutMs}ms）`))
    socket.once('connect', () => finish(true))
    socket.once('error', (error) => finish(false, error.message))
  })
}

async function localDns(input: NetworkProbeInput): Promise<NetworkProbeResult> {
  const started = Date.now()
  try {
    const result = await Promise.race([lookup(input.target), new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`DNS 查询超时（${input.timeoutMs}ms）`)), input.timeoutMs))])
    const ok = !input.expectedAddress || result.address === input.expectedAddress
    return { ok, latencyMs: Date.now() - started, resolvedAddress: result.address, responseSnippet: result.address, errorMessage: ok ? undefined : `解析地址 ${result.address} 与期望 ${input.expectedAddress} 不一致` }
  } catch (error) { return { ok: false, latencyMs: Date.now() - started, responseSnippet: '', errorMessage: error instanceof Error ? error.message : String(error) } }
}

async function localHttp(input: NetworkProbeInput): Promise<NetworkProbeResult> {
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs)
  try {
    const response = await fetch(input.url!, { method: input.method || 'GET', signal: controller.signal, headers: { 'user-agent': 'ops-platform-network-probe/1.0' } })
    const body = input.method === 'HEAD' ? '' : await response.text()
    const statusOk = input.expectedStatus ? response.status === input.expectedStatus : response.ok
    const keywordOk = !input.keyword || body.includes(input.keyword)
    const ok = statusOk && keywordOk
    const reasons = [!statusOk ? `HTTP 状态码 ${response.status} 不符合期望${input.expectedStatus ? ` ${input.expectedStatus}` : ''}` : '', !keywordOk ? `响应未包含关键字“${input.keyword}”` : ''].filter(Boolean)
    return { ok, latencyMs: Date.now() - started, statusCode: response.status, responseSnippet: compact(body), errorMessage: reasons.join('；') || undefined }
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - started, responseSnippet: '', errorMessage: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
  }
}

export async function probeNetwork(input: NetworkProbeInput) {
  if (input.type === 'ping') return localPing(input)
  if (input.type === 'tcp') return localTcp(input)
  if (input.type === 'dns') return localDns(input)
  return localHttp(input)
}

function shSingle(value: string) { return `'${value.replace(/'/g, `'"'"'`)}'` }
function psSingle(value: string) { return `'${value.replace(/'/g, "''")}'` }

function linuxCommand(input: NetworkProbeInput) {
  const encoded = Buffer.from(JSON.stringify(input), 'utf8').toString('base64')
  const script = String.raw`import base64,json,socket,subprocess,sys,time,urllib.request,urllib.error
p=json.loads(base64.b64decode(sys.argv[1]).decode('utf-8')); started=time.time(); ok=False; addr=None; code=None; snippet=''; error=''
try:
 t=p['type']; target=p['target']; timeout=max(1,float(p.get('timeoutMs',5000))/1000)
 if t=='ping':
  r=subprocess.run(['ping','-c','1','-W',str(max(1,int(timeout))),target],capture_output=True,text=True,timeout=timeout+1); ok=r.returncode==0; snippet=(r.stdout or r.stderr)[:1000]; error='' if ok else snippet
 elif t=='tcp':
  s=socket.create_connection((target,int(p['port'])),timeout=timeout); s.close(); ok=True
 elif t=='dns':
  addr=socket.gethostbyname(target); ok=not p.get('expectedAddress') or addr==p['expectedAddress']; snippet=addr; error='' if ok else 'resolved address does not match expected address'
 else:
  req=urllib.request.Request(p['url'],method=p.get('method') or 'GET',headers={'User-Agent':'ops-platform-network-probe/1.0'})
  try: resp=urllib.request.urlopen(req,timeout=timeout)
  except urllib.error.HTTPError as exc: resp=exc
  code=resp.getcode(); body='' if p.get('method')=='HEAD' else resp.read().decode('utf-8','replace'); snippet=body[:1000]; ok=(code==p['expectedStatus'] if p.get('expectedStatus') else 200<=code<400) and (not p.get('keyword') or p['keyword'] in body); error='' if ok else 'HTTP status or keyword check failed'
except Exception as exc: error=str(exc)
print(json.dumps({'ok':ok,'latencyMs':int((time.time()-started)*1000),'resolvedAddress':addr,'statusCode':code,'responseSnippet':snippet,'errorMessage':error},ensure_ascii=False,separators=(',',':')))`
  return `payload=${shSingle(encoded)}; if command -v python3 >/dev/null 2>&1; then python3 - "$payload" <<'PY'\n${script}\nPY\nelif command -v python >/dev/null 2>&1; then python - "$payload" <<'PY'\n${script}\nPY\nelse printf '%s\\n' '{"ok":false,"latencyMs":0,"responseSnippet":"","errorMessage":"远程主机缺少 python/python3"}'; fi`
}

function windowsScript(input: NetworkProbeInput) {
  const encoded = Buffer.from(JSON.stringify(input), 'utf8').toString('base64')
  return `
$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${psSingle(encoded)}))|ConvertFrom-Json;$sw=[Diagnostics.Stopwatch]::StartNew();$ok=$false;$addr=$null;$code=$null;$snippet='';$err=''
try{$timeout=[int]$p.timeoutMs
if($p.type -eq 'ping'){$ping=New-Object Net.NetworkInformation.Ping;$r=$ping.Send([string]$p.target,$timeout);$ok=$r.Status -eq 'Success';$snippet=[string]$r.Status;if(-not $ok){$err=$snippet}}
elseif($p.type -eq 'tcp'){$c=New-Object Net.Sockets.TcpClient;$a=$c.BeginConnect([string]$p.target,[int]$p.port,$null,$null);if(-not $a.AsyncWaitHandle.WaitOne($timeout)){throw 'TCP connection timeout'};$c.EndConnect($a);$c.Close();$ok=$true}
elseif($p.type -eq 'dns'){$addr=([Net.Dns]::GetHostAddresses([string]$p.target)|Select-Object -First 1).IPAddressToString;$snippet=$addr;$ok=(-not $p.expectedAddress)-or($addr -eq [string]$p.expectedAddress);if(-not $ok){$err='resolved address does not match expected address'}}
else{$req=[Net.HttpWebRequest]::Create([string]$p.url);$req.Method=[string]$p.method;$req.Timeout=$timeout;try{$resp=$req.GetResponse()}catch [Net.WebException]{if($_.Exception.Response){$resp=$_.Exception.Response}else{throw}};$code=[int]$resp.StatusCode;if($p.method -ne 'HEAD'){$rd=New-Object IO.StreamReader($resp.GetResponseStream());$body=$rd.ReadToEnd();$rd.Close();$snippet=if($body.Length -gt 1000){$body.Substring(0,1000)}else{$body}};$resp.Close();$statusOk=if($p.expectedStatus){$code -eq [int]$p.expectedStatus}else{$code -ge 200 -and $code -lt 400};$keywordOk=(-not $p.keyword)-or($body.Contains([string]$p.keyword));$ok=$statusOk-and$keywordOk;if(-not $ok){$err='HTTP status or keyword check failed'}}
}catch{$err=$_.Exception.Message};$sw.Stop();[ordered]@{ok=[bool]$ok;latencyMs=[int]$sw.ElapsedMilliseconds;resolvedAddress=$addr;statusCode=$code;responseSnippet=$snippet;errorMessage=$err}|ConvertTo-Json -Compress`
}

export async function probeNetworkFromHost(connection: RemoteConnectionInput, input: NetworkProbeInput): Promise<NetworkProbeResult> {
  const result = connection.os === 'Windows' ? await runWinrmCommand({ ...connection, timeoutMs: input.timeoutMs + 10000 }, windowsScript(input)) : await runSshCommand({ ...connection, timeoutMs: input.timeoutMs + 10000 }, linuxCommand(input))
  const line = result.stdout.split(/\r?\n/).map((item) => item.trim()).reverse().find((item) => item.startsWith('{') && item.endsWith('}'))
  if (!line) return { ok: false, latencyMs: 0, responseSnippet: '', errorMessage: result.stderr || result.summary || '远程探测未返回结果' }
  try {
    const parsed = JSON.parse(line) as NetworkProbeResult
    return { ok: Boolean(parsed.ok), latencyMs: Number(parsed.latencyMs) || 0, resolvedAddress: parsed.resolvedAddress || undefined, statusCode: typeof parsed.statusCode === 'number' ? parsed.statusCode : undefined, responseSnippet: compact(parsed.responseSnippet || ''), errorMessage: parsed.errorMessage || undefined }
  } catch (error) { return { ok: false, latencyMs: 0, responseSnippet: '', errorMessage: `远程探测结果解析失败：${error instanceof Error ? error.message : String(error)}` } }
}
