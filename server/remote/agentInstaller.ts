import type { AgentBackendCandidateResult, AgentInstallOptions, AgentOperationResult, RemoteCommandResult, RemoteConnectionInput, RemoteMetricsResult } from './types'
import { runSshCommand, testSshConnection } from './ssh.ts'
import { runWinrmCommand, testWinrmConnection, uploadWinrmFile } from './winrm.ts'

export const AGENT_VERSION = 'v2.10.32'

function toOperationResult(result: RemoteCommandResult): AgentOperationResult {
  return { ...result, status: result.success ? 'success' : 'failed' }
}

function shSingle(value: string) {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

function psSingle(value: string) {
  return `'${value.replace(/'/g, "''")}'`
}

function linuxInstallCommand(hostIp: string, options: AgentInstallOptions) {
  const info = JSON.stringify({ version: AGENT_VERSION, hostIp, hostId: options.hostId, installedBy: 'ops-platform' })
  return `set -e
if [ "$(id -u)" -ne 0 ]; then echo "需要 root 权限安装 Agent" >&2; exit 10; fi
mkdir -p /opt/ops-platform-agent
printf '%s\n' ${shSingle(info)} > /opt/ops-platform-agent/agent-info.json
cat >/opt/ops-platform-agent/agent.env <<'ENV'
HOST_ID=${options.hostId}
AGENT_VERSION=${AGENT_VERSION}
AGENT_TOKEN=${options.agentToken}
API_BASE_URL=${options.apiBaseUrl.replace(/\/$/, '')}
INTERVAL_SECONDS=${options.intervalSeconds}
ENV
chown root:root /opt/ops-platform-agent/agent.env
chmod 600 /opt/ops-platform-agent/agent.env
cat >/usr/local/bin/ops-platform-agent <<'PY'
#!/usr/bin/env python3
# OPS_AGENT_SELF_UPDATE_MARKER
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

BASE = Path('/opt/ops-platform-agent')
ENV_FILE = BASE / 'agent.env'
STATE_FILE = BASE / 'state.json'
LOG_CANDIDATES = [Path('/var/log/syslog'), Path('/var/log/messages')]

def load_env():
    values = {}
    for line in ENV_FILE.read_text().splitlines():
        if '=' in line:
            key, value = line.split('=', 1)
            values[key] = value
    return values

ENV = load_env()
HOST_ID = ENV['HOST_ID']
AGENT_TOKEN = ENV['AGENT_TOKEN']
API_BASE_URL = ENV['API_BASE_URL'].rstrip('/')
INTERVAL_SECONDS = int(ENV.get('INTERVAL_SECONDS') or '60')
HEADERS = {'Authorization': 'Bearer ' + AGENT_TOKEN, 'Content-Type': 'application/json'}
LOG_BATCH_SIZE = 100
MAX_FILE_LINES_PER_RUN = 500
MAX_CONFIGURED_FILES = 50
MAX_CONTAINERS_PER_RUN = 50
MAX_INITIAL_CONTAINER_LINES = 500
MAX_CONTAINER_LINES_PER_RUN = 1000

def now_iso():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())

def parse_docker_time(value):
    if not value:
        return now_iso()
    raw = str(value).replace('Z', '+00:00')
    if '.' in raw:
        head, tail = raw.split('.', 1)
        offset = ''
        if '+' in tail:
            fraction, offset = tail.split('+', 1)
            offset = '+' + offset
        elif '-' in tail:
            fraction, offset = tail.split('-', 1)
            offset = '-' + offset
        else:
            fraction = tail
        raw = head + '.' + fraction[:6] + offset
    try:
        return datetime.fromisoformat(raw).astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    except Exception:
        return now_iso()

def compact_text(value, max_length=2000):
    text = str(value or '').strip()
    return text[:max_length]

def load_state():
    if not STATE_FILE.exists():
        return {'offsets': {}, 'failed_services': []}
    try:
        return json.loads(STATE_FILE.read_text())
    except Exception:
        return {'offsets': {}, 'failed_services': []}

def save_state(state):
    STATE_FILE.write_text(json.dumps(state), encoding='utf-8')
    os.chmod(STATE_FILE, 0o600)

def post(path, payload):
    data = json.dumps(compact_payload(payload), ensure_ascii=False).encode('utf-8')
    req = urllib.request.Request(API_BASE_URL + path, data=data, headers=HEADERS, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            response.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode('utf-8', errors='replace')
        raise RuntimeError('HTTP ' + str(exc.code) + ' ' + detail)

def post_log_batches(logs):
    for index in range(0, len(logs), LOG_BATCH_SIZE):
        post('/api/agent/hosts/' + HOST_ID + '/logs', {'logs': logs[index:index + LOG_BATCH_SIZE]})

def get_json(path):
    req = urllib.request.Request(API_BASE_URL + path, headers=HEADERS, method='GET')
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            return json.loads(response.read().decode('utf-8') or '{}')
    except Exception:
        return {}

def update_agent_version(target_version):
    info_path = BASE / 'agent-info.json'
    info = {}
    if info_path.exists():
        try:
            info = json.loads(info_path.read_text())
        except Exception:
            info = {}
    info['version'] = target_version
    info['hostId'] = HOST_ID
    info_path.write_text(json.dumps(info, ensure_ascii=False), encoding='utf-8')
    os.chmod(info_path, 0o600)
    lines = []
    seen_version = False
    for line in ENV_FILE.read_text().splitlines():
        if line.startswith('AGENT_VERSION='):
            lines.append('AGENT_VERSION=' + target_version)
            seen_version = True
        else:
            lines.append(line)
    if not seen_version:
        lines.append('AGENT_VERSION=' + target_version)
    ENV_FILE.write_text('\\n'.join(lines) + '\\n', encoding='utf-8')
    os.chmod(ENV_FILE, 0o600)

def perform_update_job(job):
    job_id = str(job.get('id') or '')
    target_version = str(job.get('targetVersion') or '')
    try:
        package = get_json('/api/agent/hosts/' + HOST_ID + '/update-package?os=Linux')
        script = package.get('script') or ''
        target_version = str(package.get('version') or target_version)
        if not target_version:
            raise RuntimeError('missing target version')
        if 'OPS_AGENT_SELF_UPDATE_MARKER' not in script:
            raise RuntimeError('update package validation failed')
        new_path = Path('/usr/local/bin/ops-platform-agent.new')
        new_path.write_text(script, encoding='utf-8')
        os.chmod(new_path, 0o755)
        check = subprocess.run([sys.executable, '-m', 'py_compile', str(new_path)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False)
        if check.returncode != 0:
            raise RuntimeError(check.stderr or check.stdout or 'python syntax validation failed')
        os.replace(str(new_path), '/usr/local/bin/ops-platform-agent')
        update_agent_version(target_version)
        post('/api/agent/hosts/' + HOST_ID + '/jobs/' + job_id + '/result', {'success': True, 'version': target_version, 'summary': 'Agent updated to ' + target_version, 'stdout': 'script=/usr/local/bin/ops-platform-agent'})
        subprocess.Popen(['sh', '-c', 'sleep 2; systemctl restart ops-platform-agent >/dev/null 2>&1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except Exception as exc:
        post('/api/agent/hosts/' + HOST_ID + '/jobs/' + job_id + '/result', {'success': False, 'version': target_version, 'summary': 'Agent update failed: ' + str(exc), 'stderr': str(exc)})
        return False

def process_agent_jobs():
    for _index in range(3):
        response = get_json('/api/agent/hosts/' + HOST_ID + '/jobs/next')
        job = response.get('job') if isinstance(response, dict) else None
        if not job:
            return
        if job.get('type') == 'update_agent':
            perform_update_job(job)

def run(command):
    return subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, check=False).stdout

def run_combined(command):
    result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False)
    return result.stdout or ''

def run_json_lines(command):
    items = []
    for line in run(command).splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            items.append(json.loads(line))
        except Exception:
            continue
    return items

def parse_percent(value):
    if value is None:
        return None
    match = re.search(r'([0-9.]+)', str(value))
    if not match:
        return None
    return max(0, min(100, int(round(float(match.group(1))))))

def parse_bytes(value):
    if value is None:
        return None
    raw = str(value).strip().replace(',', '')
    match = re.search(r'([0-9.]+)\s*([KMGTPE]?i?B|B)?', raw, re.IGNORECASE)
    if not match:
        return None
    number = float(match.group(1))
    unit = (match.group(2) or 'B').lower()
    multipliers = {'b': 1, 'kb': 1000, 'kib': 1024, 'mb': 1000 ** 2, 'mib': 1024 ** 2, 'gb': 1000 ** 3, 'gib': 1024 ** 3, 'tb': 1000 ** 4, 'tib': 1024 ** 4}
    return int(number * multipliers.get(unit, 1))

def clamp_percent(value):
    try:
        return max(0, min(100, int(round(float(value)))))
    except Exception:
        return 0

def read_cpu_times():
    try:
        fields = Path('/proc/stat').read_text().splitlines()[0].split()[1:]
        values = [int(value) for value in fields]
        idle = values[3] + (values[4] if len(values) > 4 else 0)
        return sum(values), idle
    except Exception:
        return 0, 0

def collect_cpu_percent():
    total1, idle1 = read_cpu_times()
    time.sleep(1)
    total2, idle2 = read_cpu_times()
    total_delta = total2 - total1
    idle_delta = idle2 - idle1
    if total_delta <= 0:
        return 0
    return clamp_percent(((total_delta - idle_delta) / total_delta) * 100)

def collect_memory_percent():
    values = {}
    try:
        for line in Path('/proc/meminfo').read_text().splitlines():
            if ':' not in line:
                continue
            key, raw = line.split(':', 1)
            number = re.search(r'\\d+', raw)
            if number:
                values[key] = int(number.group(0))
    except Exception:
        return 0
    total = values.get('MemTotal') or 0
    available = values.get('MemAvailable')
    if available is None:
        available = (values.get('MemFree') or 0) + (values.get('Buffers') or 0) + (values.get('Cached') or 0)
    if total <= 0:
        return 0
    return clamp_percent(((total - available) / total) * 100)

def collect_disk_percent():
    try:
        usage = shutil.disk_usage('/')
        if usage.total <= 0:
            return 0
        return clamp_percent((usage.used / usage.total) * 100)
    except Exception:
        return 0

def collect_os_version():
    release = Path('/etc/os-release')
    if release.exists():
        for line in release.read_text(errors='replace').splitlines():
            if line.startswith('PRETTY_NAME='):
                return line.split('=', 1)[1].strip().strip('"')
    return run(['uname', '-sr']).strip() or 'Linux'

def collect_uptime_seconds():
    try:
        return int(float(Path('/proc/uptime').read_text().split()[0]))
    except Exception:
        return 0

HARDWARE_CACHE = None
HARDWARE_COLLECTED_AT = 0

def collect_hardware():
    global HARDWARE_CACHE, HARDWARE_COLLECTED_AT
    if HARDWARE_CACHE and time.monotonic() - HARDWARE_COLLECTED_AT < 300:
        return HARDWARE_CACHE
    hardware = {'sampledAt': now_iso()}
    try:
        cpu_rows = subprocess.check_output(['lscpu', '-p=CORE,SOCKET'], text=True, timeout=10)
        cores = set(line.strip() for line in cpu_rows.splitlines() if line and not line.startswith('#') and '-' not in line)
        if cores:
            hardware['cpuCores'] = len(cores)
    except Exception:
        pass
    if os.cpu_count():
        hardware['cpuThreads'] = os.cpu_count()
    try:
        for line in Path('/proc/meminfo').read_text().splitlines():
            if line.startswith('MemTotal:'):
                hardware['memoryTotalBytes'] = str(int(line.split()[1]) * 1024)
        raw = subprocess.check_output(['lsblk', '-b', '-d', '-J', '-o', 'NAME,TYPE,SIZE'], text=True, timeout=10)
        hardware['disks'] = [{'name': str(d['name']), 'sizeBytes': str(int(d['size']))} for d in json.loads(raw).get('blockdevices', []) if d.get('type') == 'disk' and int(d.get('size') or 0) > 0][:256]
    except Exception:
        pass
    try:
        raw = subprocess.check_output(['df', '-B1', '--output=target,size', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'overlay', '-x', 'squashfs'], text=True, timeout=10)
        hardware['volumes'] = [{'name': row.rsplit(None, 1)[0], 'sizeBytes': row.rsplit(None, 1)[1]} for row in raw.splitlines()[1:] if row.rsplit(None, 1)[-1].isdigit() and int(row.rsplit(None, 1)[-1]) > 0][:256]
    except Exception:
        pass
    HARDWARE_CACHE, HARDWARE_COLLECTED_AT = hardware, time.monotonic()
    return hardware

def collect_metrics():
    return {
        'cpu': collect_cpu_percent(),
        'memory': collect_memory_percent(),
        'disk': collect_disk_percent(),
        'hostname': os.uname().nodename,
        'osVersion': collect_os_version(),
        'uptimeSeconds': collect_uptime_seconds(),
        'hardware': collect_hardware(),
        'sampledAt': now_iso(),
    }

def split_pair(value):
    parts = [part.strip() for part in str(value or '').split('/')]
    return parts[0] if parts else '', parts[1] if len(parts) > 1 else ''

def compact_payload(value):
    if isinstance(value, dict):
        return {key: compact_payload(item) for key, item in value.items() if item is not None}
    if isinstance(value, list):
        return [compact_payload(item) for item in value]
    return value

def log_files():
    return [candidate for candidate in LOG_CANDIDATES if candidate.exists() and candidate.is_file()]

def log_level(message, default=None):
    if re.search(r'error|exception|failed|fatal|panic', message, re.IGNORECASE):
        return 'ERROR'
    if re.search(r'warn|warning', message, re.IGNORECASE):
        return 'WARN'
    if re.search(r'debug|trace', message, re.IGNORECASE):
        return 'DEBUG'
    if re.search(r'info|notice', message, re.IGNORECASE):
        return 'INFO'
    return default

def expand_date_template(value):
    try:
        return datetime.now().strftime(str(value))
    except Exception:
        return str(value)

def read_file_log(path, state, service_name=None, system_only=False, default_level=None):
    if not path or not path.exists() or not path.is_file():
        return []
    offsets = state.setdefault('offsets', {})
    key = str(path)
    offset = int(offsets.get(key) or 0)
    size = path.stat().st_size
    if offset > size:
        offset = 0
    logs = []
    lines_read = 0
    with path.open('r', errors='replace') as handle:
        handle.seek(offset)
        while lines_read < MAX_FILE_LINES_PER_RUN:
            line_start = handle.tell()
            line = handle.readline()
            if not line:
                break
            lines_read += 1
            message = line.strip()
            if not message:
                offsets[key] = handle.tell()
                continue
            level = log_level(message, default_level)
            if level:
                trace_basis = key + ':' + str(line_start) + ':' + message
                trace = hashlib.sha1(trace_basis.encode('utf-8', errors='replace')).hexdigest()[:16]
                logs.append({'timestamp': now_iso(), 'service': service_name or path.name or 'system', 'level': level, 'message': compact_text(message), 'source': key, 'traceId': 'file:' + trace, 'labels': {'logPath': key, 'offset': line_start}})
            offsets[key] = handle.tell()
    return logs

def read_configured_logs(state):
    paths = get_json('/api/agent/hosts/' + HOST_ID + '/log-config').get('paths') or []
    logs = []
    for value in paths[:20]:
        base = Path(expand_date_template(value))
        if base.is_file():
            logs.extend(read_file_log(base, state, default_level='INFO'))
        elif base.is_dir():
            candidates = [child for child in base.iterdir() if child.is_file() and child.suffix.lower() in ('.log', '.txt', '.out', '.err')]
            for child in sorted(candidates, key=lambda item: item.stat().st_mtime, reverse=True)[:MAX_CONFIGURED_FILES]:
                logs.extend(read_file_log(child, state, base.name + '/' + child.name, default_level='INFO'))
    return logs

def read_logs(state):
    logs = []
    for path in log_files():
        logs.extend(read_file_log(path, state, 'system', False, default_level='INFO'))
    return logs

def docker_stats_by_name():
    stats = {}
    for item in run_json_lines(['docker', 'stats', '--no-stream', '--format', '{{json .}}']):
        name = item.get('Name') or item.get('Container')
        if name:
            stats[name.lstrip('/')] = item
    return stats

def docker_inspect_by_id(container_ids):
    if not container_ids:
        return {}
    output = run(['docker', 'inspect', *container_ids[:300]])
    try:
        items = json.loads(output or '[]')
    except Exception:
        return {}
    return {item.get('Id', '')[:12]: item for item in items if item.get('Id')}

def read_container_logs(containers, state):
    if not containers:
        return []
    checkpoints = state.setdefault('container_log_timestamps', {})
    logs = []
    for container in containers[:MAX_CONTAINERS_PER_RUN]:
        container_id = container.get('containerId') or ''
        name = container.get('name') or container_id[:12]
        checkpoint_key = container_id or name
        since = checkpoints.get(checkpoint_key) or checkpoints.get(name)
        command = ['docker', 'logs', '--timestamps']
        if since:
            command.extend(['--since', since])
        else:
            command.extend(['--tail', str(MAX_INITIAL_CONTAINER_LINES)])
        command.append(container_id or name)
        latest = since
        for line in run_combined(command).splitlines()[:MAX_CONTAINER_LINES_PER_RUN]:
            raw = line.strip()
            if not raw:
                continue
            parts = raw.split(None, 1)
            raw_timestamp = parts[0] if parts else ''
            timestamp = parse_docker_time(raw_timestamp)
            message = parts[1] if len(parts) > 1 else raw
            if raw_timestamp:
                latest = raw_timestamp
            level = log_level(message, 'INFO')
            trace_hash = hashlib.sha1(raw.encode('utf-8', errors='replace')).hexdigest()[:16]
            logs.append({'timestamp': timestamp, 'service': 'container:' + name, 'level': level, 'message': compact_text(message), 'source': 'docker', 'traceId': 'docker:' + (container_id[:12] or name) + ':' + (raw_timestamp or timestamp) + ':' + trace_hash, 'labels': {'containerId': container_id[:12], 'containerName': name, 'image': container.get('image')}})
        if latest:
            checkpoints[checkpoint_key] = latest
    return logs

def discover_containers():
    if not shutil.which('docker'):
        return []
    rows = run_json_lines(['docker', 'ps', '-a', '--no-trunc', '--format', '{{json .}}'])[:300]
    if not rows:
        return []
    inspect = docker_inspect_by_id([row.get('ID') for row in rows if row.get('ID')])
    stats = docker_stats_by_name()
    containers = []
    for row in rows:
        container_id = row.get('ID') or row.get('ContainerID') or ''
        if not container_id:
            continue
        name = (row.get('Names') or row.get('Name') or container_id[:12]).lstrip('/')
        detail = inspect.get(container_id[:12]) or {}
        state = detail.get('State') or {}
        container_state = (row.get('State') or state.get('Status') or 'unknown').lower()
        stat = stats.get(name) or stats.get(container_id[:12]) or {}
        mem_used, mem_limit = split_pair(stat.get('MemUsage'))
        net_rx, net_tx = split_pair(stat.get('NetIO'))
        block_read, block_write = split_pair(stat.get('BlockIO'))
        containers.append({
            'containerId': container_id,
            'name': name,
            'image': row.get('Image') or detail.get('Config', {}).get('Image') or '-',
            'status': row.get('Status') or state.get('Status') or 'unknown',
            'state': container_state,
            'restartCount': int(detail.get('RestartCount') or 0),
            'ports': row.get('Ports') or None,
            'cpuPercent': parse_percent(stat.get('CPUPerc')),
            'memoryUsageBytes': parse_bytes(mem_used),
            'memoryLimitBytes': parse_bytes(mem_limit),
            'memoryPercent': parse_percent(stat.get('MemPerc')),
            'networkRxBytes': parse_bytes(net_rx),
            'networkTxBytes': parse_bytes(net_tx),
            'blockReadBytes': parse_bytes(block_read),
            'blockWriteBytes': parse_bytes(block_write),
            'labels': detail.get('Config', {}).get('Labels') or {},
            'startedAt': state.get('StartedAt') if state.get('StartedAt') and not state.get('StartedAt').startswith('0001-') else None,
            'lastReportedAt': now_iso(),
        })
    return containers

def protection_signal(key, state, summary, source='', observed_at=None, details=None):
    item = {'key': key, 'state': state, 'summary': summary, 'source': source}
    if observed_at:
        item['observedAt'] = observed_at
    if details:
        item['details'] = details[:10]
    return item


def protection_time(path):
    return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat().replace('+00:00', 'Z')


def check_linux_firewall():
    ufw = shutil.which('ufw') or ('/usr/sbin/ufw' if Path('/usr/sbin/ufw').exists() else None)
    if not ufw:
        return protection_signal('firewall', 'unconfigured', '未检测到 UFW', 'ufw status')
    result = subprocess.run([ufw, 'status'], capture_output=True, text=True, timeout=10, check=False)
    if result.returncode:
        return protection_signal('firewall', 'error', 'UFW 状态读取失败', 'ufw status', details=[compact_text(result.stderr, 300)])
    match = re.search(r'^Status:\s*(\S+)', result.stdout, re.I | re.M)
    if not match:
        return protection_signal('firewall', 'error', '无法识别 UFW 状态', 'ufw status')
    active = match.group(1).lower() == 'active'
    return protection_signal('firewall', 'healthy' if active else 'warning', 'UFW 已启用' if active else 'UFW 未启用', 'ufw status')


def check_linux_antivirus():
    log_dir = Path('/var/log/clamav')
    reports = sorted(log_dir.glob('scan-*.log'), key=lambda p: p.stat().st_mtime, reverse=True) if log_dir.is_dir() else []
    if not reports:
        state = 'pending' if shutil.which('clamscan') or shutil.which('clamdscan') else 'unconfigured'
        return protection_signal('antivirus', state, '未找到 ClamAV 扫描报告' if state == 'pending' else '未检测到 ClamAV', str(log_dir))
    report = reports[0]
    with report.open('rb') as handle:
        handle.seek(max(0, report.stat().st_size - 1024 * 1024))
        content = handle.read().decode('utf-8', 'replace')
    scanned = re.search(r'^Scanned files:\s*(\d+)', content, re.M | re.I)
    infected = re.search(r'^Infected files:\s*(\d+)', content, re.M | re.I)
    observed = protection_time(report)
    if not scanned or not infected or ('scan end' not in content.lower() and 'SCAN SUMMARY' not in content):
        return protection_signal('antivirus', 'pending', '扫描报告尚未完成或格式无法识别', str(report), observed)
    scanned_count, infected_count = int(scanned.group(1)), int(infected.group(1))
    if scanned_count == 0:
        return protection_signal('antivirus', 'pending', '扫描报告未包含已扫描文件', str(report), observed)
    if infected_count:
        return protection_signal('antivirus', 'error', '扫描发现 ' + str(infected_count) + ' 个感染文件', str(report), observed, ['已扫描 ' + str(scanned_count) + ' 个文件'])
    age_days = (datetime.now(timezone.utc).timestamp() - report.stat().st_mtime) / 86400
    if age_days > 8:
        return protection_signal('antivirus', 'warning', '最近扫描超过 8 天', str(report), observed)
    signatures = [p for p in (Path('/var/lib/clamav/daily.cld'), Path('/var/lib/clamav/daily.cvd')) if p.exists()]
    if not signatures or (datetime.now(timezone.utc).timestamp() - max(p.stat().st_mtime for p in signatures)) > 3 * 86400:
        return protection_signal('antivirus', 'warning', '病毒库未找到或超过 3 天未更新', str(report), observed)
    return protection_signal('antivirus', 'healthy', '扫描 ' + str(scanned_count) + ' 个文件，未发现感染', str(report), observed)


def check_linux_backup():
    log_dir = Path('/var/log/vzdump')
    if not log_dir.is_dir():
        return protection_signal('backup', 'unconfigured', '未检测到 Proxmox vzdump 日志', str(log_dir))
    reports = sorted(log_dir.glob('*.log'), key=lambda p: p.stat().st_mtime, reverse=True)[:40]
    if not reports:
        return protection_signal('backup', 'pending', '尚无 vzdump 备份记录', str(log_dir))
    recent = [p for p in reports if datetime.now(timezone.utc).timestamp() - p.stat().st_mtime <= 8 * 86400]
    if not recent:
        return protection_signal('backup', 'warning', '最近备份记录超过 8 天', str(log_dir), protection_time(reports[0]))
    failed = []
    for report in recent:
        with report.open('rb') as handle:
            handle.seek(max(0, report.stat().st_size - 256 * 1024))
            content = handle.read().decode('utf-8', 'replace')
        if re.search(r'\bERROR:', content) or not re.search(r'Finished Backup of (?:VM|CT)\s+\d+', content):
            failed.append(report.name)
    if failed:
        return protection_signal('backup', 'error', str(len(failed)) + '/' + str(len(recent)) + ' 个近期备份未确认成功', str(log_dir), protection_time(recent[0]), failed)
    return protection_signal('backup', 'healthy', str(len(recent)) + ' 个近期备份成功', str(log_dir), protection_time(recent[0]))


def collect_linux_protection():
    signals = []
    config = get_json('/api/agent/hosts/' + HOST_ID + '/protection-config')
    for key, check in (('firewall', check_linux_firewall), ('antivirus', check_linux_antivirus), ('backup', check_linux_backup)):
        if config.get(key) is False:
            signals.append(protection_signal(key, 'unconfigured', '未启用此项检查'))
            continue
        try:
            signals.append(check())
        except Exception as exc:
            signals.append(protection_signal(key, 'error', '防护检查失败', details=[compact_text(exc, 300)]))
    return {'signals': signals}


def collect_once():
    state = load_state()
    try:
        process_agent_jobs()
        try:
            post('/api/agent/hosts/' + HOST_ID + '/metrics', collect_metrics())
        except (urllib.error.URLError, TimeoutError, OSError, RuntimeError) as exc:
            print('metrics upload failed: ' + str(exc), file=sys.stderr)
        try:
            post('/api/agent/hosts/' + HOST_ID + '/protection-report', collect_linux_protection())
        except (urllib.error.URLError, TimeoutError, OSError, RuntimeError) as exc:
            print('protection upload failed: ' + str(exc), file=sys.stderr)
        containers = discover_containers()
        if containers:
            post('/api/agent/hosts/' + HOST_ID + '/containers', {'containers': containers})
        before_offsets = json.loads(json.dumps(state.get('offsets', {})))
        before_container_offsets = json.loads(json.dumps(state.get('container_log_timestamps', {})))
        logs = read_logs(state) + read_configured_logs(state) + read_container_logs(containers, state)
        try:
            if logs:
                post_log_batches(logs)
        except (urllib.error.URLError, TimeoutError, OSError, RuntimeError):
            state['offsets'] = before_offsets
            state['container_log_timestamps'] = before_container_offsets
            raise
        save_state(state)
        (BASE / 'heartbeat').write_text(time.strftime('%Y-%m-%d %H:%M:%S'), encoding='utf-8')
    except (urllib.error.URLError, TimeoutError, OSError, RuntimeError) as exc:
        print('agent upload failed: ' + str(exc), file=sys.stderr)

if len(sys.argv) > 1 and sys.argv[1] == 'once':
    collect_once()
else:
    while True:
        collect_once()
        time.sleep(INTERVAL_SECONDS)
PY
chmod +x /usr/local/bin/ops-platform-agent
/usr/local/bin/ops-platform-agent once || true
cat >/etc/systemd/system/ops-platform-agent.service <<'UNIT'
[Unit]
Description=Ops Platform Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/ops-platform-agent
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable ops-platform-agent
systemctl restart ops-platform-agent
systemctl is-active --quiet ops-platform-agent
test -x /usr/local/bin/ops-platform-agent
unit_exec=$(systemctl cat ops-platform-agent | sed -n 's/^ExecStart=//p' | tail -n 1)
if [ "$unit_exec" != "/usr/local/bin/ops-platform-agent" ]; then echo "Agent unit ExecStart 校验失败：$unit_exec" >&2; exit 20; fi
installed_version=$(python3 - <<'PYV'
import json
print(json.load(open('/opt/ops-platform-agent/agent-info.json')).get('version', ''))
PYV
)
if [ "$installed_version" != "${AGENT_VERSION}" ]; then echo "Agent 版本校验失败：$installed_version" >&2; exit 21; fi
printf 'Ops Platform Agent %s installed\nExecStart=%s\nScript=/usr/local/bin/ops-platform-agent\nConfig=/opt/ops-platform-agent/agent.env\n' "$installed_version" "$unit_exec"`
}

const linuxRestartCommand = `set -e
if [ "$(id -u)" -ne 0 ]; then echo "需要 root 权限重启 Agent" >&2; exit 10; fi
systemctl restart ops-platform-agent
systemctl is-active --quiet ops-platform-agent
date '+%Y-%m-%d %H:%M:%S' > /opt/ops-platform-agent/heartbeat
echo "Ops Platform Agent restarted"`

function backendDiagnosticCommand(baseUrls: string[]) {
  const urls = baseUrls.map((url) => shSingle(url)).join(' ')
  return `for base_url in ${urls}; do
  health_url="\${base_url%/}/api/health"
  output=$(curl -sS --connect-timeout 3 --max-time 6 -w '\\nHTTP_CODE=%{http_code}' "$health_url" 2>&1)
  exit_code=$?
  http_code=$(printf '%s' "$output" | sed -n 's/^HTTP_CODE=//p' | tail -n 1)
  body=$(printf '%s' "$output" | sed '/^HTTP_CODE=/d' | tr '\\n' ' ' | cut -c 1-240)
  reachable=false
  if [ "$exit_code" -eq 0 ] && [ "$http_code" = "200" ]; then reachable=true; fi
  printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$base_url" "$reachable" "\${http_code:-0}" "$exit_code" "$body"
done`
}

function backendRouteRepairCommand(baseUrls: string[]) {
  const hosts = baseUrls.map((url) => shSingle(new URL(url).hostname)).join(' ')
  const firstHost = shSingle(new URL(baseUrls[0]).hostname)
  return `set -e
if [ "$(id -u)" -ne 0 ]; then echo "需要 root 权限修复 Agent 回连路由" >&2; exit 10; fi
route_line=$(ip route show default | head -n 1)
gateway=$(printf '%s' "$route_line" | awk '{ for (i=1; i<=NF; i++) if ($i == "via") print $(i+1) }')
device=$(printf '%s' "$route_line" | awk '{ for (i=1; i<=NF; i++) if ($i == "dev") print $(i+1) }')
if [ -z "$gateway" ] || [ -z "$device" ]; then echo "未找到默认网关或网卡：$route_line" >&2; exit 2; fi
for host in ${hosts}; do
  ip route replace "$host/32" via "$gateway" dev "$device"
done
ip route get ${firstHost} || true`
}

function parseDiagnosticOutput(stdout: string): AgentBackendCandidateResult[] {
  return stdout.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const [baseUrl, reachable, httpCode, exitCode, ...message] = line.split('\t')
    return {
      baseUrl,
      reachable: reachable === 'true',
      httpCode: Number(httpCode || 0),
      exitCode: Number(exitCode || 0),
      message: message.join(' ').slice(0, 240),
    }
  })
}

const linuxMetricsCommand = `read_cpu() {
  awk '/^cpu / { total=0; for (i=2; i<=NF; i++) total += $i; idle=$5 + $6; print total " " idle }' /proc/stat
}
cpu_percent() {
  first=$(read_cpu)
  sleep 1
  second=$(read_cpu)
  total1=$(printf '%s' "$first" | awk '{print $1}')
  idle1=$(printf '%s' "$first" | awk '{print $2}')
  total2=$(printf '%s' "$second" | awk '{print $1}')
  idle2=$(printf '%s' "$second" | awk '{print $2}')
  awk -v total1="$total1" -v idle1="$idle1" -v total2="$total2" -v idle2="$idle2" 'BEGIN { total=total2-total1; idle=idle2-idle1; if (total <= 0) print 0; else printf "%.0f", ((total-idle)/total)*100 }'
}
memory_percent() {
  awk '/^MemTotal:/ { total=$2 } /^MemAvailable:/ { available=$2 } END { if (total <= 0) print 0; else printf "%.0f", ((total-available)/total)*100 }' /proc/meminfo
}
disk_percent() {
  df -P / | awk 'NR==2 { gsub(/%/, "", $5); print $5 }'
}
os_version() {
  if [ -r /etc/os-release ]; then
    . /etc/os-release
    printf '%s' "\${PRETTY_NAME:-Linux}"
  else
    uname -sr
  fi
}
uptime_seconds() {
  awk '{print int($1)}' /proc/uptime 2>/dev/null || echo 0
}
printf 'CPU=%s\nMEMORY=%s\nDISK=%s\nHOSTNAME=%s\nOS_VERSION=%s\nUPTIME_SECONDS=%s\n' "$(cpu_percent)" "$(memory_percent)" "$(disk_percent)" "$(hostname)" "$(os_version)" "$(uptime_seconds)"`

const windowsMetricsCommand = `
function Get-OpsWmi($className) {
  if (Get-Command Get-CimInstance -ErrorAction SilentlyContinue) { return Get-CimInstance $className }
  return Get-WmiObject $className
}
function Get-UptimeSeconds($os) {
  try {
    $bootTime = $os.LastBootUpTime
    if ($bootTime) { return [math]::Max(0, [int]((Get-Date) - ([System.Management.ManagementDateTimeConverter]::ToDateTime($bootTime))).TotalSeconds) }
  } catch {}
  return 0
}
$cpuSamples = Get-OpsWmi 'Win32_Processor' | Where-Object { $null -ne $_.LoadPercentage }
$cpu = if ($cpuSamples) { [math]::Round(($cpuSamples | Measure-Object -Property LoadPercentage -Average).Average) } else { 0 }
$os = Get-OpsWmi 'Win32_OperatingSystem' | Select-Object -First 1
$totalMemory = [double]$os.TotalVisibleMemorySize
$freeMemory = [double]$os.FreePhysicalMemory
$memory = if ($totalMemory -gt 0) { [math]::Round((($totalMemory - $freeMemory) / $totalMemory) * 100) } else { 0 }
$systemDrive = if ($env:SystemDrive) { $env:SystemDrive } else { 'C:' }
$diskInfo = Get-OpsWmi 'Win32_LogicalDisk' | Where-Object { $_.DeviceID -eq $systemDrive } | Select-Object -First 1
$disk = if ($diskInfo -and $diskInfo.Size -gt 0) { [math]::Round((($diskInfo.Size - $diskInfo.FreeSpace) / $diskInfo.Size) * 100) } else { 0 }
$uptime = Get-UptimeSeconds $os
Write-Output "CPU=$cpu"
Write-Output "MEMORY=$memory"
Write-Output "DISK=$disk"
Write-Output "HOSTNAME=$env:COMPUTERNAME"
Write-Output "OS_VERSION=$($os.Caption) $($os.Version)"
Write-Output "UPTIME_SECONDS=$uptime"
`

function parseMetricsOutput(result: RemoteCommandResult): RemoteMetricsResult {
  const values = Object.fromEntries(result.stdout.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const index = line.indexOf('=')
    return index === -1 ? [line, ''] : [line.slice(0, index), line.slice(index + 1)]
  }))
  return {
    ...result,
    cpu: Number(values.CPU),
    memory: Number(values.MEMORY),
    disk: Number(values.DISK),
    hostname: values.HOSTNAME,
    osVersion: values.OS_VERSION,
    uptimeSeconds: values.UPTIME_SECONDS && Number.isFinite(Number(values.UPTIME_SECONDS)) ? Number(values.UPTIME_SECONDS) : undefined,
  }
}

const windowsAgentTaskRepairTemplate = `$ErrorActionPreference = 'Continue'
$base = '__BASE__'
$scriptPath = '__SCRIPT_PATH__'
$configPath = '__CONFIG_PATH__'
$statusPath = Join-Path $base 'task-repair-status.txt'
try {
  Start-Sleep -Seconds 5
  $intervalMinutes = 1
  try {
    $configRaw = [System.IO.File]::ReadAllText($configPath, [Text.Encoding]::UTF8)
    $match = [regex]::Match($configRaw, '"intervalSeconds"\\s*:\\s*([0-9]+)')
    if ($match.Success) { $intervalMinutes = [Math]::Max(1, [Math]::Ceiling([double]$match.Groups[1].Value / 60)) }
  } catch {}
  $taskAction = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" once'
  cmd.exe /c "schtasks.exe /End /TN OpsPlatformAgent >nul 2>nul" | Out-Null
  try {
    Get-WmiObject -Class Win32_Process -Filter "name = 'powershell.exe'" -ErrorAction SilentlyContinue | Where-Object {
      ([string]$_.CommandLine) -like '*ops-platform-agent.ps1*' -and ([string]$_.CommandLine) -notlike '*ops-platform-agent-task-repair.ps1*'
    } | ForEach-Object { $_.Terminate() | Out-Null }
  } catch {}
  Start-Sleep -Seconds 2
  $created = $false
  for ($attempt = 1; $attempt -le 30; $attempt += 1) {
    & schtasks.exe /Create /TN OpsPlatformAgent /SC MINUTE /MO $intervalMinutes /RU SYSTEM /RL HIGHEST /TR $taskAction /F | Out-Null
    if ($LASTEXITCODE -eq 0) { $created = $true; break }
    Start-Sleep -Seconds 2
  }
  if (-not $created) { throw 'scheduled task create failed after retries' }
  $arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" once'
  Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WindowStyle Hidden
  [System.IO.File]::WriteAllText($statusPath, "success $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') interval=$intervalMinutes", [Text.Encoding]::ASCII)
} catch {
  try { [System.IO.File]::WriteAllText($statusPath, "failed $([string]$_.Exception.Message)", [Text.Encoding]::ASCII) } catch {}
} finally {
  Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
}
`

const windowsAgentWatchdogTemplate = `$ErrorActionPreference = 'Continue'
$base = '__BASE__'
$scriptPath = '__SCRIPT_PATH__'
$configPath = '__CONFIG_PATH__'
$heartbeatPath = Join-Path $base 'heartbeat'
$statusPath = Join-Path $base 'watchdog-status.txt'
$staleSeconds = 180
try {
  $stale = $true
  if (Test-Path -LiteralPath $heartbeatPath) {
    try {
      $age = (Get-Date) - (Get-Item -LiteralPath $heartbeatPath).LastWriteTime
      $stale = $age.TotalSeconds -ge $staleSeconds
    } catch {}
  }
  if (-not $stale) { exit 0 }

  cmd.exe /c "schtasks.exe /End /TN OpsPlatformAgent >nul 2>nul" | Out-Null
  Start-Sleep -Seconds 2
  & schtasks.exe /Run /TN OpsPlatformAgent | Out-Null
  if ($LASTEXITCODE -ne 0) {
    $intervalMinutes = 1
    try {
      $configRaw = [System.IO.File]::ReadAllText($configPath, [Text.Encoding]::UTF8)
      $match = [regex]::Match($configRaw, '"intervalSeconds"\\s*:\\s*([0-9]+)')
      if ($match.Success) { $intervalMinutes = [Math]::Max(1, [Math]::Ceiling([double]$match.Groups[1].Value / 60)) }
    } catch {}
    $taskAction = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" once'
    & schtasks.exe /Create /TN OpsPlatformAgent /SC MINUTE /MO $intervalMinutes /RU SYSTEM /RL HIGHEST /TR $taskAction /F | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "scheduled task recreate failed: $LASTEXITCODE" }
    & schtasks.exe /Run /TN OpsPlatformAgent | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "scheduled task restart failed: $LASTEXITCODE" }
  }
  [System.IO.File]::WriteAllText($statusPath, "restarted $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')", [Text.Encoding]::ASCII)
} catch {
  try { [System.IO.File]::WriteAllText($statusPath, "failed $([string]$_.Exception.Message)", [Text.Encoding]::ASCII) } catch {}
}
`

const windowsAgentUpdaterTemplate = `$ErrorActionPreference = 'Continue'
$base = '__BASE__'
$tempPath = '__TEMP_PATH__'
$scriptPath = '__SCRIPT_PATH__'
$configPath = '__CONFIG_PATH__'
$targetVersion = '__TARGET_VERSION__'
$hostId = '__HOST_ID__'
$agentToken = '__AGENT_TOKEN__'
$apiBaseUrl = '__API_BASE_URL__'
$jobId = '__JOB_ID__'
function Escape-JsonString($value) {
  if ($null -eq $value) { return '' }
  return ([string]$value).Replace('\\\\', '\\\\\\\\').Replace('"', '\\\\"').Replace([string][char]13, '\\\\r').Replace([string][char]10, '\\\\n')
}
function JsonPair($name, $value) {
  return '"' + (Escape-JsonString $name) + '":"' + (Escape-JsonString $value) + '"'
}
function Post-UpdateResult($success, $summary, $stdout, $stderr) {
  $successText = ([string]$success).ToLowerInvariant()
  $body = '{' + ((@(
    (JsonPair 'success' $successText),
    (JsonPair 'summary' $summary),
    (JsonPair 'stdout' $stdout),
    (JsonPair 'stderr' $stderr),
    (JsonPair 'version' $targetVersion)
  )) -join ',') + '}'
  $body = $body.Replace('"success":"true"', '"success":true').Replace('"success":"false"', '"success":false')
  $request = [System.Net.HttpWebRequest]::Create("$apiBaseUrl/api/agent/hosts/$hostId/jobs/$jobId/result")
  $request.Method = 'POST'
  $request.Timeout = 10000
  $request.ReadWriteTimeout = 10000
  $request.KeepAlive = $false
  $request.Proxy = $null
  $request.Headers.Set('Authorization', "Bearer $agentToken")
  $request.ContentType = 'application/json; charset=utf-8'
  $bytes = [Text.Encoding]::UTF8.GetBytes($body)
  $request.ContentLength = $bytes.Length
  $stream = $request.GetRequestStream()
  try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Close() }
  $response = $request.GetResponse()
  try {} finally { $response.Close() }
}
try {
  Start-Sleep -Seconds 5
  $moved = $false
  for ($attempt = 1; $attempt -le 30; $attempt += 1) {
    try {
      Move-Item -LiteralPath $tempPath -Destination $scriptPath -Force
      $moved = $true
      break
    } catch {
      if ($attempt -eq 30) { throw }
      Start-Sleep -Seconds 2
    }
  }
  if (-not $moved) { throw 'update script was not moved' }
  $configRaw = [System.IO.File]::ReadAllText($configPath, [Text.Encoding]::UTF8)
  $escapedVersion = Escape-JsonString $targetVersion
  $configRaw = [regex]::Replace($configRaw, '"agentVersion"\\s*:\\s*"[^"]*"', '"agentVersion":"' + $escapedVersion + '"')
  [System.IO.File]::WriteAllText($configPath, $configRaw, [Text.Encoding]::UTF8)
  $info = '{"version":"' + $escapedVersion + '","hostId":"' + (Escape-JsonString $hostId) + '","installedBy":"ops-platform-self-update"}'
  [System.IO.File]::WriteAllText((Join-Path $base 'agent-info.json'), $info, [Text.Encoding]::UTF8)
  $selfPath = $MyInvocation.MyCommand.Path
  Post-UpdateResult $true "Agent updated to $targetVersion" "script=$scriptPath; updater=$selfPath" ''
  $intervalMinutes = 1
  try {
    $match = [regex]::Match($configRaw, '"intervalSeconds"\\s*:\\s*([0-9]+)')
    if ($match.Success) { $intervalMinutes = [Math]::Max(1, [Math]::Ceiling([double]$match.Groups[1].Value / 60)) }
  } catch {}
  $taskAction = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" once'
  $created = $false
  for ($attempt = 1; $attempt -le 30; $attempt += 1) {
    & schtasks.exe /Create /TN OpsPlatformAgent /SC MINUTE /MO $intervalMinutes /RU SYSTEM /RL HIGHEST /TR $taskAction /F | Out-Null
    if ($LASTEXITCODE -eq 0) { $created = $true; break }
    Start-Sleep -Seconds 2
  }
  if (-not $created) { throw 'scheduled task create failed after retries' }
  $arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" once'
  Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WindowStyle Hidden
} catch {
  try { Post-UpdateResult $false "Agent update failed: $($_.Exception.Message)" '' ([string]$_.Exception.Message) } catch {}
} finally {
  Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
}
`

function windowsInstallScript(hostIp: string, options: AgentInstallOptions) {
  const info = JSON.stringify({ version: AGENT_VERSION, hostIp, hostId: options.hostId, installedBy: 'ops-platform' })
  const config = JSON.stringify({ hostId: options.hostId, agentVersion: AGENT_VERSION, agentToken: options.agentToken, apiBaseUrl: options.apiBaseUrl.replace(/\/$/, ''), intervalSeconds: options.intervalSeconds })
  return `
    $base = 'C:\\ProgramData\\OpsPlatformAgent'
    New-Item -ItemType Directory -Force -Path $base | Out-Null
    ${psSingle(info)} | Set-Content -Encoding UTF8 -Path (Join-Path $base 'agent-info.json')
    ${psSingle(config)} | Set-Content -Encoding UTF8 -Path (Join-Path $base 'agent-config.json')
@'
$ErrorActionPreference = 'Continue'
# OPS_AGENT_SELF_UPDATE_MARKER
$base = 'C:/ProgramData/OpsPlatformAgent'
$configPath = Join-Path $base 'agent-config.json'
$statePath = Join-Path $base 'state.json'
function Read-AllText($path) { [System.IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) }
function Read-SimpleJsonString($raw, $pos) {
  $builder = New-Object System.Text.StringBuilder
  $escaped = $false
  for ($index = $pos + 1; $index -lt $raw.Length; $index += 1) {
    $ch = $raw[$index]
    if ($escaped) {
      $code = [int][char]$ch
      if ($ch -eq 'n') { [void]$builder.Append([char]10) }
      elseif ($ch -eq 'r') { [void]$builder.Append([char]13) }
      elseif ($ch -eq 't') { [void]$builder.Append([char]9) }
      else { [void]$builder.Append($ch) }
      $escaped = $false
    } elseif ($ch -eq ([char]92)) {
      $escaped = $true
    } elseif ($ch -eq ([char]34)) {
      return @{ Value = $builder.ToString(); Next = $index + 1 }
    } else {
      [void]$builder.Append($ch)
    }
  }
  return @{ Value = $builder.ToString(); Next = $raw.Length }
}
function Read-SimpleJsonValue($raw, $name) {
  $quote = [string][char]34
  $needle = $quote + $name + $quote
  $nameIndex = $raw.IndexOf($needle)
  if ($nameIndex -lt 0) { return $null }
  $colon = $raw.IndexOf(':', $nameIndex + $needle.Length)
  if ($colon -lt 0) { return $null }
  $pos = $colon + 1
  while ($pos -lt $raw.Length -and [char]::IsWhiteSpace($raw[$pos])) { $pos += 1 }
  if ($pos -ge $raw.Length) { return $null }
  if ($raw[$pos] -eq ([char]34)) { return (Read-SimpleJsonString $raw $pos).Value }
  if ($raw[$pos] -eq '[') {
    $items = @()
    $pos += 1
    while ($pos -lt $raw.Length) {
      while ($pos -lt $raw.Length -and [char]::IsWhiteSpace($raw[$pos])) { $pos += 1 }
      if ($pos -ge $raw.Length -or $raw[$pos] -eq ']') { break }
      if ($raw[$pos] -eq ([char]34)) {
        $parsed = Read-SimpleJsonString $raw $pos
        $items += $parsed.Value
        $pos = $parsed.Next
      } else {
        $pos += 1
      }
    }
    return $items
  }
  if ($pos + 4 -le $raw.Length -and $raw.Substring($pos, 4) -eq 'true') { return $true }
  if ($pos + 5 -le $raw.Length -and $raw.Substring($pos, 5) -eq 'false') { return $false }
  if ($pos + 4 -le $raw.Length -and $raw.Substring($pos, 4) -eq 'null') { return $null }
  $start = $pos
  while ($pos -lt $raw.Length -and '0123456789'.IndexOf([string]$raw[$pos]) -ge 0) { $pos += 1 }
  if ($pos -gt $start) { return [int64]$raw.Substring($start, $pos - $start) }
  return $null
}
function Read-SimpleJsonObjectText($raw, $name) {
  $quote = [string][char]34
  $needle = $quote + $name + $quote
  $nameIndex = $raw.IndexOf($needle)
  if ($nameIndex -lt 0) { return $null }
  $colon = $raw.IndexOf(':', $nameIndex + $needle.Length)
  if ($colon -lt 0) { return $null }
  $pos = $colon + 1
  while ($pos -lt $raw.Length -and [char]::IsWhiteSpace($raw[$pos])) { $pos += 1 }
  if ($pos -ge $raw.Length -or $raw[$pos] -ne '{') { return $null }
  $start = $pos
  $depth = 0
  $inString = $false
  $escaped = $false
  for (; $pos -lt $raw.Length; $pos += 1) {
    $ch = $raw[$pos]
    if ($inString) {
      if ($escaped) { $escaped = $false }
      elseif ($ch -eq ([char]92)) { $escaped = $true }
      elseif ($ch -eq ([char]34)) { $inString = $false }
      continue
    }
    if ($ch -eq ([char]34)) { $inString = $true }
    elseif ($ch -eq '{') { $depth += 1 }
    elseif ($ch -eq '}') {
      $depth -= 1
      if ($depth -eq 0) { return $raw.Substring($start, $pos - $start + 1) }
    }
  }
  return $null
}
function ConvertFrom-SimpleJson($text) {
  $object = New-Object PSObject
  $raw = [string]$text
  foreach ($name in @('hostId', 'agentVersion', 'agentToken', 'apiBaseUrl', 'intervalSeconds', 'paths', 'version', 'scriptBase64', 'targetVersion', 'type', 'id', 'mode', 'rulesText', 'action', 'batchJobId', 'batchTargetId', 'timeoutSeconds', 'targetDirectory', 'fileName', 'remotePath', 'fileContentBase64', 'expectedMd5', 'maxFileSize', 'persistArtifact', 'serviceId', 'serviceName')) {
    $value = Read-SimpleJsonValue $raw $name
    if ($null -ne $value) { $object | Add-Member -MemberType NoteProperty -Name $name -Value $value -Force }
  }
  $jobText = Read-SimpleJsonObjectText $raw 'job'
  if (-not [string]::IsNullOrEmpty([string]$jobText)) {
    $object | Add-Member -MemberType NoteProperty -Name 'job' -Value (ConvertFrom-SimpleJson $jobText) -Force
  }
  return $object
}
function ConvertFrom-OpsJson($text) {
  if ([string]::IsNullOrEmpty([string]$text)) { return $null }
  try {
    Add-Type -AssemblyName System.Web.Extensions -ErrorAction Stop
    $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $serializer.MaxJsonLength = 10485760
    return ConvertTo-OpsObject $serializer.DeserializeObject([string]$text)
  } catch {}
  if (Get-Command ConvertFrom-Json -ErrorAction SilentlyContinue) {
    try { return $text | ConvertFrom-Json } catch {}
  }
  return ConvertFrom-SimpleJson $text
}
function ConvertTo-OpsObject($value) {
  if ($value -is [System.Collections.IDictionary]) {
    $object = New-Object PSObject
    foreach ($key in $value.Keys) { $object | Add-Member -MemberType NoteProperty -Name ([string]$key) -Value (ConvertTo-OpsObject $value[$key]) -Force }
    return $object
  }
  if (($value -is [System.Collections.IEnumerable]) -and -not ($value -is [string])) {
    $items = @()
    foreach ($item in $value) { $items += ConvertTo-OpsObject $item }
    return $items
  }
  return $value
}
function Escape-JsonString($value) {
  $builder = New-Object System.Text.StringBuilder
  $slash = [string][char]92
  foreach ($ch in ([string]$value).ToCharArray()) {
    $code = [int][char]$ch
    if ($code -eq 34) { [void]$builder.Append($slash + '"') }
    elseif ($code -eq 92) { [void]$builder.Append($slash + $slash) }
    elseif ($code -eq 8) { [void]$builder.Append($slash + 'b') }
    elseif ($code -eq 9) { [void]$builder.Append($slash + 't') }
    elseif ($code -eq 10) { [void]$builder.Append($slash + 'n') }
    elseif ($code -eq 12) { [void]$builder.Append($slash + 'f') }
    elseif ($code -eq 13) { [void]$builder.Append($slash + 'r') }
    elseif ($code -lt 32) { [void]$builder.Append($slash + 'u' + $code.ToString('x4')) }
    else { [void]$builder.Append($ch) }
  }
  $builder.ToString()
}
function ConvertTo-OpsJson($value) {
  if ($null -eq $value) { return 'null' }
  if ($value -is [string]) { return '"' + (Escape-JsonString $value) + '"' }
  if ($value -is [char]) { return '"' + (Escape-JsonString ([string]$value)) + '"' }
  if ($value -is [bool]) { if ($value) { return 'true' } else { return 'false' } }
  if ($value -is [datetime]) { return '"' + $value.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') + '"' }
  if ($value -is [byte] -or $value -is [sbyte] -or $value -is [int16] -or $value -is [uint16] -or $value -is [int] -or $value -is [uint32] -or $value -is [long] -or $value -is [uint64] -or $value -is [single] -or $value -is [double] -or $value -is [decimal]) { return ([string]::Format([Globalization.CultureInfo]::InvariantCulture, '{0}', $value)) }
  if ($value -is [System.Collections.IDictionary]) {
    $parts = @()
    foreach ($key in $value.Keys) {
      if ($null -ne $key) { $parts += ('"' + (Escape-JsonString ([string]$key)) + '":' + (ConvertTo-OpsJson $value[$key])) }
    }
    return '{' + ($parts -join ',') + '}'
  }
  if (($value -is [System.Collections.IEnumerable]) -and -not ($value -is [string])) {
    $parts = @()
    foreach ($item in $value) { $parts += (ConvertTo-OpsJson $item) }
    return '[' + ($parts -join ',') + ']'
  }
  $objectParts = @()
  foreach ($property in $value.PSObject.Properties) {
    if ($property.MemberType -eq 'NoteProperty' -or $property.MemberType -eq 'Property') {
      $objectParts += ('"' + (Escape-JsonString $property.Name) + '":' + (ConvertTo-OpsJson $property.Value))
    }
  }
  if ($objectParts.Count -gt 0) { return '{' + ($objectParts -join ',') + '}' }
  if ($value -is [psobject]) { return '{}' }
  return '"' + (Escape-JsonString ([string]$value)) + '"'
}
$config = ConvertFrom-OpsJson (Read-AllText $configPath)
$headers = @{ Authorization = "Bearer $($config.agentToken)"; 'Content-Type' = 'application/json; charset=utf-8' }

function Ensure-AgentWatchdog {
  try {
    $watchdogPath = Join-Path $base 'ops-platform-agent-watchdog.ps1'
    $watchdogText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(windowsAgentWatchdogTemplate, 'utf8').toString('base64')}'))
    $watchdogText = $watchdogText.Replace('__BASE__', $base.Replace("'", "''"))
    $watchdogText = $watchdogText.Replace('__SCRIPT_PATH__', (Join-Path $base 'ops-platform-agent.ps1').Replace("'", "''"))
    $watchdogText = $watchdogText.Replace('__CONFIG_PATH__', $configPath.Replace("'", "''"))
    $writeWatchdog = $true
    if (Test-Path -LiteralPath $watchdogPath) {
      try { $writeWatchdog = ([System.IO.File]::ReadAllText($watchdogPath, [Text.Encoding]::UTF8) -ne $watchdogText) } catch {}
    }
    if ($writeWatchdog) { [System.IO.File]::WriteAllText($watchdogPath, $watchdogText, [Text.Encoding]::UTF8) }

    cmd.exe /c "schtasks.exe /Query /TN OpsPlatformAgentWatchdog >nul 2>nul" | Out-Null
    if ($LASTEXITCODE -ne 0) {
      $watchdogAction = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $watchdogPath + '"'
      & schtasks.exe /Create /TN OpsPlatformAgentWatchdog /SC MINUTE /MO 1 /RU SYSTEM /RL HIGHEST /TR $watchdogAction /F | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "watchdog task create failed: $LASTEXITCODE" }
    }
  } catch {
    Write-Output "watchdog setup skipped: $($_.Exception.Message)"
  }
}

function NowIso { (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
function New-AgentState {
  $state = New-Object PSObject
  $state | Add-Member -MemberType NoteProperty -Name failedServices -Value @() -Force
  $state | Add-Member -MemberType NoteProperty -Name eventRecordIds -Value (New-Object PSObject) -Force
  $state | Add-Member -MemberType NoteProperty -Name runningServices -Value @() -Force
  $state | Add-Member -MemberType NoteProperty -Name fileLogOffsets -Value (New-Object PSObject) -Force
  $state | Add-Member -MemberType NoteProperty -Name fileLogLineNumbers -Value (New-Object PSObject) -Force
  return $state
}
function New-EmptyObject { New-Object PSObject }
function Is-ObjectState($value) {
  return $null -ne $value -and -not ($value -is [string]) -and $null -ne $value.PSObject
}
function Ensure-AgentState($state) {
  if (-not $state) { $state = New-AgentState }
  if (-not $state.PSObject.Properties['failedServices']) { $state | Add-Member -MemberType NoteProperty -Name failedServices -Value @() -Force }
  if ((-not $state.PSObject.Properties['eventRecordIds']) -or -not (Is-ObjectState $state.eventRecordIds)) { $state | Add-Member -MemberType NoteProperty -Name eventRecordIds -Value (New-EmptyObject) -Force }
  if (-not $state.PSObject.Properties['runningServices']) { $state | Add-Member -MemberType NoteProperty -Name runningServices -Value @() -Force }
  if ((-not $state.PSObject.Properties['fileLogOffsets']) -or -not (Is-ObjectState $state.fileLogOffsets)) { $state | Add-Member -MemberType NoteProperty -Name fileLogOffsets -Value (New-EmptyObject) -Force }
  if ((-not $state.PSObject.Properties['fileLogLineNumbers']) -or -not (Is-ObjectState $state.fileLogLineNumbers)) { $state | Add-Member -MemberType NoteProperty -Name fileLogLineNumbers -Value (New-EmptyObject) -Force }
  return $state
}
function Load-State {
  if (Test-Path -LiteralPath $statePath) {
    try { return Ensure-AgentState (ConvertFrom-OpsJson (Read-AllText $statePath)) } catch {}
  }
  return New-AgentState
}
function Save-State($state) { [System.IO.File]::WriteAllText($statePath, (ConvertTo-OpsJson $state), [Text.Encoding]::UTF8) }
function Compact-Text($value, $max) {
  if ($null -eq $value) { return '' }
  $text = [string]$value
  if ($text.Length -gt $max) { return $text.Substring(0, $max) }
  return $text
}
function Is-Blank($value) {
  if ($null -eq $value) { return $true }
  return ([string]$value).Trim().Length -eq 0
}
function Get-StateInt64($container, $key, $defaultValue) {
  if ((Is-Blank $key) -or -not (Is-ObjectState $container)) { return [int64]$defaultValue }
  try {
    $property = $container.PSObject.Properties[[string]$key]
    if ($property) { return [int64]$property.Value }
  } catch {}
  return [int64]$defaultValue
}
function Set-StateInt64($container, $key, $value) {
  if ((Is-Blank $key) -or -not (Is-ObjectState $container)) { return }
  try {
    $container | Add-Member -MemberType NoteProperty -Name ([string]$key) -Value ([int64]$value) -Force
  } catch {}
}
function Get-Sha1Hex($text) {
  $sha1 = [System.Security.Cryptography.SHA1]::Create()
  $bytes = [Text.Encoding]::UTF8.GetBytes([string]$text)
  $hashBytes = $sha1.ComputeHash($bytes)
  return (-join ($hashBytes | ForEach-Object { $_.ToString('x2') }))
}
function Invoke-OpsHttp($method, $path, $bodyText) {
  $request = [System.Net.HttpWebRequest]::Create("$($config.apiBaseUrl)$path")
  $request.Method = $method
  $request.Timeout = 10000
  $request.ReadWriteTimeout = 10000
  $request.KeepAlive = $false
  $request.Proxy = $null
  $request.Headers.Set('Authorization', [string]$headers.Authorization)
  if ($method -eq 'POST') {
    $request.ContentType = 'application/json; charset=utf-8'
    $bytes = [Text.Encoding]::UTF8.GetBytes([string]$bodyText)
    $request.ContentLength = $bytes.Length
    $stream = $request.GetRequestStream()
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Close() }
  }
  $response = $request.GetResponse()
  try {
    $reader = New-Object System.IO.StreamReader($response.GetResponseStream(), [Text.Encoding]::UTF8)
    try { return $reader.ReadToEnd() } finally { $reader.Close() }
  } finally { $response.Close() }
}
function Post-Json($path, $payload) {
  Invoke-OpsHttp 'POST' $path (ConvertTo-OpsJson $payload) | Out-Null
}
function Get-Json($path) {
  try { return ConvertFrom-OpsJson (Invoke-OpsHttp 'GET' $path $null) } catch { return $null }
}
function New-LogCollectionStatus {
  $status = New-Object PSObject
  $status | Add-Member -MemberType NoteProperty -Name collector -Value 'ops-agent-powershell' -Force
  $status | Add-Member -MemberType NoteProperty -Name status -Value 'ok' -Force
  $status | Add-Member -MemberType NoteProperty -Name sampledAt -Value (NowIso) -Force
  $status | Add-Member -MemberType NoteProperty -Name configPaths -Value @() -Force
  $status | Add-Member -MemberType NoteProperty -Name matchedFiles -Value 0 -Force
  $status | Add-Member -MemberType NoteProperty -Name readLines -Value 0 -Force
  $status | Add-Member -MemberType NoteProperty -Name uploadedLines -Value 0 -Force
  $status | Add-Member -MemberType NoteProperty -Name eventLogs -Value 0 -Force
  $status | Add-Member -MemberType NoteProperty -Name lastError -Value '' -Force
  $status | Add-Member -MemberType NoteProperty -Name paths -Value @() -Force
  return $status
}
function Set-LogCollectionError($status, $message) {
  if (-not $status) { return }
  $text = Compact-Text $message 1000
  $status.status = 'error'
  $status.lastError = $text
}
function New-PathCollectionStatus($pathValue, $expandedPath, $exists, $matchedFiles, $readLines, $uploadedLines, $errorText, $files) {
  $item = New-Object PSObject
  $item | Add-Member -MemberType NoteProperty -Name path -Value ([string]$pathValue) -Force
  $item | Add-Member -MemberType NoteProperty -Name expandedPath -Value ([string]$expandedPath) -Force
  $item | Add-Member -MemberType NoteProperty -Name exists -Value ([bool]$exists) -Force
  $item | Add-Member -MemberType NoteProperty -Name matchedFiles -Value ([int]$matchedFiles) -Force
  $item | Add-Member -MemberType NoteProperty -Name readLines -Value ([int]$readLines) -Force
  $item | Add-Member -MemberType NoteProperty -Name uploadedLines -Value ([int]$uploadedLines) -Force
  $item | Add-Member -MemberType NoteProperty -Name error -Value ([string]$errorText) -Force
  $item | Add-Member -MemberType NoteProperty -Name files -Value @($files) -Force
  return $item
}
function Post-LogCollectionStatus($status) {
  if (-not $status) { return }
  if ($status.status -eq 'ok' -and $status.configPaths.Count -gt 0 -and $status.matchedFiles -eq 0) { $status.status = 'warning' }
  Post-Json "/api/agent/hosts/$($config.hostId)/log-status" $status
}
function New-ProtectionSignal($key, $state, $summary, $source, $observedAt) {
  $signal = @{ key = $key; state = $state; summary = $summary; source = $source }
  if ($observedAt) { $signal.observedAt = $observedAt }
  return $signal
}
function Get-FirewallProtection {
  if (-not (Get-Command Get-NetFirewallProfile -ErrorAction SilentlyContinue)) {
    return New-ProtectionSignal 'firewall' 'unconfigured' '未检测到 Windows 防火墙管理接口' 'Get-NetFirewallProfile' $null
  }
  try {
    $profiles = @(Get-NetFirewallProfile -ErrorAction Stop)
    if ($profiles.Count -eq 0) { return New-ProtectionSignal 'firewall' 'pending' '未返回防火墙配置' 'Get-NetFirewallProfile' $null }
    $disabled = @($profiles | Where-Object { -not $_.Enabled } | ForEach-Object { [string]$_.Name })
    if ($disabled.Count -gt 0) { return New-ProtectionSignal 'firewall' 'warning' ("未启用：" + ($disabled -join '、')) 'Get-NetFirewallProfile' $null }
    return New-ProtectionSignal 'firewall' 'healthy' '所有防火墙配置均已启用' 'Get-NetFirewallProfile' $null
  } catch {
    return New-ProtectionSignal 'firewall' 'error' '防火墙状态读取失败' 'Get-NetFirewallProfile' $null
  }
}
function Get-AntivirusProtection {
  if (-not (Get-Command Get-MpComputerStatus -ErrorAction SilentlyContinue)) {
    return New-ProtectionSignal 'antivirus' 'unconfigured' '未检测到 Microsoft Defender' 'Get-MpComputerStatus' $null
  }
  try {
    $status = Get-MpComputerStatus -ErrorAction Stop
    if (-not $status.AntivirusEnabled -or -not $status.RealTimeProtectionEnabled) {
      return New-ProtectionSignal 'antivirus' 'warning' 'Defender 防病毒或实时防护未启用' 'Get-MpComputerStatus' $null
    }
    $signature = $status.AntivirusSignatureLastUpdated
    if (-not $signature -or $signature.Year -lt 2000 -or ((Get-Date) - $signature).TotalDays -gt 3) {
      return New-ProtectionSignal 'antivirus' 'warning' 'Defender 病毒库超过 3 天未更新' 'Get-MpComputerStatus' $null
    }
    $scans = @($status.QuickScanEndTime, $status.FullScanEndTime) | Where-Object { $_ -and $_.Year -ge 2000 } | Sort-Object -Descending
    $scans = @($scans)
    if ($scans.Count -eq 0) { return New-ProtectionSignal 'antivirus' 'pending' 'Defender 已启用，尚无扫描完成记录' 'Get-MpComputerStatus' $null }
    $observed = $scans[0].ToUniversalTime().ToString('o')
    if (((Get-Date) - $scans[0]).TotalDays -gt 8) {
      return New-ProtectionSignal 'antivirus' 'warning' 'Defender 最近扫描超过 8 天' 'Get-MpComputerStatus' $observed
    }
    if (Get-Command Get-MpThreatDetection -ErrorAction SilentlyContinue) {
      $threats = @(Get-MpThreatDetection -ErrorAction SilentlyContinue | Where-Object { $_.InitialDetectionTime -gt (Get-Date).AddDays(-8) })
      if ($threats.Count -gt 0) { return New-ProtectionSignal 'antivirus' 'warning' ("近 8 天有 " + $threats.Count + ' 条威胁检测记录') 'Get-MpThreatDetection' $observed }
    }
    return New-ProtectionSignal 'antivirus' 'healthy' 'Defender 已启用，病毒库与扫描时间正常' 'Get-MpComputerStatus' $observed
  } catch {
    return New-ProtectionSignal 'antivirus' 'error' 'Defender 状态读取失败' 'Get-MpComputerStatus' $null
  }
}
function Get-BackupProtection {
  $logName = 'Microsoft-Windows-Backup/Operational'
  try {
    $log = Get-WinEvent -ListLog $logName -ErrorAction Stop
    if (-not $log.IsEnabled) { return New-ProtectionSignal 'backup' 'unconfigured' 'Windows Backup 事件日志未启用' $logName $null }
    $events = @(Get-WinEvent -FilterHashtable @{ LogName = $logName; Id = @(4, 5) } -MaxEvents 1 -ErrorAction SilentlyContinue)
    if ($events.Count -eq 0) { return New-ProtectionSignal 'backup' 'pending' '尚无 Windows Backup 完成事件' $logName $null }
    $event = $events[0]
    $observed = $event.TimeCreated.ToUniversalTime().ToString('o')
    if ($event.Id -eq 5) { return New-ProtectionSignal 'backup' 'error' '最近一次 Windows Backup 失败' $logName $observed }
    if (((Get-Date) - $event.TimeCreated).TotalDays -gt 8) { return New-ProtectionSignal 'backup' 'warning' '最近一次 Windows Backup 超过 8 天' $logName $observed }
    return New-ProtectionSignal 'backup' 'healthy' '最近一次 Windows Backup 成功' $logName $observed
  } catch {
    return New-ProtectionSignal 'backup' 'unconfigured' '未检测到 Windows Backup 事件日志' $logName $null
  }
}
function Collect-Protection {
  $settings = Get-Json "/api/agent/hosts/$($config.hostId)/protection-config"
  $signals = @()
  if ($null -ne $settings.firewall -and $settings.firewall -eq $false) { $signals += New-ProtectionSignal 'firewall' 'unconfigured' '未启用此项检查' '' $null } else { $signals += Get-FirewallProtection }
  if ($null -ne $settings.antivirus -and $settings.antivirus -eq $false) { $signals += New-ProtectionSignal 'antivirus' 'unconfigured' '未启用此项检查' '' $null } else { $signals += Get-AntivirusProtection }
  if ($null -ne $settings.backup -and $settings.backup -eq $false) { $signals += New-ProtectionSignal 'backup' 'unconfigured' '未启用此项检查' '' $null } else { $signals += Get-BackupProtection }
  return @{ signals = $signals }
}
function Get-OpsWmi($className) {
  if (Get-Command Get-CimInstance -ErrorAction SilentlyContinue) { return Get-CimInstance $className }
  return Get-WmiObject $className
}
function Get-UptimeSeconds($os) {
  try {
    $bootTime = $os.LastBootUpTime
    if ($bootTime) { return [math]::Max(0, [int]((Get-Date) - ([System.Management.ManagementDateTimeConverter]::ToDateTime($bootTime))).TotalSeconds) }
  } catch {}
  return 0
}
$script:hardwareCache = $null
$script:hardwareCollectedAt = [datetime]::MinValue
function Collect-Hardware {
  if ($script:hardwareCache -and ((Get-Date) - $script:hardwareCollectedAt).TotalSeconds -lt 300) { return $script:hardwareCache }
  $hardware = @{ sampledAt = (NowIso) }
  try {
    $processors = @(Get-OpsWmi 'Win32_Processor')
    $cores = ($processors | Measure-Object -Property NumberOfCores -Sum).Sum
    $threads = ($processors | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum
    if ($cores -gt 0) { $hardware['cpuCores'] = [int]$cores }
    if ($threads -gt 0) { $hardware['cpuThreads'] = [int]$threads }
  } catch {}
  try {
    $computer = Get-OpsWmi 'Win32_ComputerSystem' | Select-Object -First 1
    if ($computer.TotalPhysicalMemory -gt 0) { $hardware['memoryTotalBytes'] = ([uint64]$computer.TotalPhysicalMemory).ToString([Globalization.CultureInfo]::InvariantCulture) }
  } catch {}
  try {
    $hardware['disks'] = @(Get-OpsWmi 'Win32_DiskDrive' | Where-Object { $_.Size -gt 0 } | Select-Object -First 256 | ForEach-Object {
      @{ name = [string]$_.DeviceID; sizeBytes = ([uint64]$_.Size).ToString([Globalization.CultureInfo]::InvariantCulture) }
    })
  } catch {}
  try {
    $hardware['volumes'] = @(Get-OpsWmi 'Win32_LogicalDisk' | Where-Object { $_.DriveType -eq 3 -and $_.Size -gt 0 } | Select-Object -First 256 | ForEach-Object {
      @{ name = [string]$_.DeviceID; sizeBytes = ([uint64]$_.Size).ToString([Globalization.CultureInfo]::InvariantCulture) }
    })
  } catch {}
  $script:hardwareCache = $hardware
  $script:hardwareCollectedAt = Get-Date
  return $hardware
}
function Collect-Metrics {
  $cpuSamples = Get-OpsWmi 'Win32_Processor' | Where-Object { $null -ne $_.LoadPercentage }
  $cpu = if ($cpuSamples) { [math]::Round(($cpuSamples | Measure-Object -Property LoadPercentage -Average).Average) } else { 0 }
  $os = Get-OpsWmi 'Win32_OperatingSystem' | Select-Object -First 1
  $totalMemory = [double]$os.TotalVisibleMemorySize
  $freeMemory = [double]$os.FreePhysicalMemory
  $memory = if ($totalMemory -gt 0) { [math]::Round((($totalMemory - $freeMemory) / $totalMemory) * 100) } else { 0 }
  $systemDrive = if ($env:SystemDrive) { $env:SystemDrive } else { 'C:' }
  $diskInfo = Get-OpsWmi 'Win32_LogicalDisk' | Where-Object { $_.DeviceID -eq $systemDrive } | Select-Object -First 1
  $disk = if ($diskInfo -and $diskInfo.Size -gt 0) { [math]::Round((($diskInfo.Size - $diskInfo.FreeSpace) / $diskInfo.Size) * 100) } else { 0 }
  $uptime = Get-UptimeSeconds $os
  @{ cpu = $cpu; memory = $memory; disk = $disk; hostname = $env:COMPUTERNAME; osVersion = "$($os.Caption) $($os.Version)"; uptimeSeconds = $uptime; sampledAt = NowIso; hardware = (Collect-Hardware) }
}
function Collect-Services {
  $serviceRows = @(Get-Service -ErrorAction Stop | Select-Object -First 500)
  foreach ($service in $serviceRows) {
    $pathName = ''
    $startMode = 'Unknown'
    $registryError = ''
    $registryKey = $null
    try {
      $registryPath = 'SYSTEM\\CurrentControlSet\\Services\\' + [string]$service.Name
      $registryKey = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($registryPath)
      if ($registryKey) {
        $pathName = [string]$registryKey.GetValue('ImagePath', '')
        $startValue = $registryKey.GetValue('Start', -1)
      } else {
        $startValue = -1
      }
      switch ([int]$startValue) {
        0 { $startMode = 'Boot' }
        1 { $startMode = 'System' }
        2 { $startMode = 'Auto' }
        3 { $startMode = 'Manual' }
        4 { $startMode = 'Disabled' }
      }
    } catch { $registryError = Compact-Text ([string]$_.Exception.Message) 500 } finally { if ($registryKey) { $registryKey.Close() } }
    $expandedPath = [Environment]::ExpandEnvironmentVariables([string]$pathName).Trim()
    $normalizedPath = $expandedPath.ToLowerInvariant().Replace('/', '\\').Trim('"')
    $windowsDir = if ($env:SystemRoot) { $env:SystemRoot.ToLowerInvariant().Replace('/', '\\') } else { 'c:\\windows' }
    $isSystem = (-not $normalizedPath) -or $normalizedPath.StartsWith($windowsDir + '\\') -or $normalizedPath.StartsWith('\\systemroot\\') -or $normalizedPath.StartsWith('%systemroot%\\')
    @{ name = $service.Name; status = [string]$service.Status; source = 'windows-service'; metadata = @{ displayName = $service.DisplayName; startMode = $startMode; path = $pathName; systemService = $isSystem; registryError = $registryError }; lastReportedAt = NowIso }
  }
}
function Collect-ServiceEvents($state, $services) {
  $monitoredServices = @($services | Where-Object { $_.metadata.systemService -ne $true })
  $running = @($monitoredServices | Where-Object { $_.status -eq 'Running' } | ForEach-Object { $_.name })
  $failed = @($monitoredServices | Where-Object { $_.status -ne 'Running' } | ForEach-Object { $_.name })
  $previousRunning = @($state.runningServices)
  $state.runningServices = $running
  $state.failedServices = $failed
  $failed | Where-Object { $previousRunning -contains $_ } | ForEach-Object {
    @{ service = $_; eventType = 'service_not_running'; level = 'ERROR'; message = "$($_) is not running"; source = 'windows-service'; occurredAt = NowIso }
  }
}
function Invoke-ProcessCapture($fileName, $arguments, $timeoutSeconds) {
  $result = New-Object PSObject
  $result | Add-Member -MemberType NoteProperty -Name ExitCode -Value 1 -Force
  $result | Add-Member -MemberType NoteProperty -Name Stdout -Value '' -Force
  $result | Add-Member -MemberType NoteProperty -Name Stderr -Value '' -Force
  $result | Add-Member -MemberType NoteProperty -Name TimedOut -Value $false -Force
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $fileName
  $psi.Arguments = $arguments
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $psi
  [void]$process.Start()
  $timeoutMs = [Math]::Max(1, [int]$timeoutSeconds) * 1000
  if (-not $process.WaitForExit($timeoutMs)) {
    $result.TimedOut = $true
    try { $process.Kill() } catch {}
  }
  $result.Stdout = Compact-Text ($process.StandardOutput.ReadToEnd()) 20000
  $result.Stderr = Compact-Text ($process.StandardError.ReadToEnd()) 20000
  try { $result.ExitCode = [int]$process.ExitCode } catch { $result.ExitCode = 1 }
  return $result
}
function Invoke-BatchScriptJob($job) {
  $scriptBase64 = [string]$job.scriptBase64
  $timeoutSeconds = 120
  try { if ($job.timeoutSeconds) { $timeoutSeconds = [int]$job.timeoutSeconds } } catch {}
  $success = $false
  $stdout = ''
  $stderr = ''
  $summary = ''
  $exitCode = 1
  $tempPath = Join-Path $env:TEMP ("ops-batch-" + $job.id + ".ps1")
  try {
    $scriptText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($scriptBase64))
    [System.IO.File]::WriteAllText($tempPath, $scriptText, [Text.Encoding]::UTF8)
    $result = Invoke-ProcessCapture 'powershell.exe' ("-NoProfile -ExecutionPolicy Bypass -File " + '"' + $tempPath + '"') $timeoutSeconds
    $stdout = $result.Stdout
    $stderr = $result.Stderr
    $exitCode = [int]$result.ExitCode
    if ($result.TimedOut) {
      $success = $false
      $summary = "Batch script timed out ($($timeoutSeconds)s)"
    } else {
      $success = ($exitCode -eq 0)
      $summary = if ($success) { "Batch script succeeded, exit code 0" } else { "Batch script failed, exit code $exitCode" }
    }
  } catch {
    $success = $false
    $stderr = [string]$_.Exception.Message
    $summary = "Batch script exception: $stderr"
  } finally {
    Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
  }
  Post-Json "/api/agent/hosts/$($config.hostId)/jobs/$($job.id)/result" @{ success = $success; summary = $summary; stdout = $stdout; stderr = $stderr; exitCode = $exitCode }
}
function Get-FileMd5Hex($path) {
  $stream = [System.IO.File]::OpenRead($path)
  $md5 = $null
  try {
    $md5 = [System.Security.Cryptography.MD5]::Create()
    $hash = $md5.ComputeHash($stream)
    $parts = @()
    foreach ($byte in $hash) { $parts += $byte.ToString('x2') }
    return ($parts -join '')
  } finally {
    if ($md5) { $md5.Clear() }
    $stream.Close()
  }
}
function Get-FilePreview($bytes) {
  if (-not $bytes -or $bytes.Length -eq 0) { return '' }
  $length = [Math]::Min(4096, $bytes.Length)
  $chunk = New-Object byte[] $length
  [Array]::Copy($bytes, 0, $chunk, 0, $length)
  for ($index = 0; $index -lt $chunk.Length; $index += 1) {
    if ($chunk[$index] -eq 0) { return '' }
  }
  return Compact-Text ([Text.Encoding]::UTF8.GetString($chunk)) 4096
}
function Invoke-BatchFileJob($job) {
  $action = [string]$job.action
  $targetDirectory = [string]$job.targetDirectory
  $fileName = [string]$job.fileName
  $remotePath = [string]$job.remotePath
  if (Is-Blank $remotePath) { $remotePath = Join-Path $targetDirectory $fileName }
  $success = $false
  $stdout = ''
  $stderr = ''
  $summary = ''
  $exitCode = 1
  $bytes = 0
  $md5 = ''
  $preview = ''
  $contentBase64 = ''
  $backupPath = ''
  $backupCreated = $false
  $nl = [Environment]::NewLine
  try {
    if (Is-Blank $targetDirectory) { throw 'missing targetDirectory' }
    if (Is-Blank $fileName) { throw 'missing fileName' }
    if ($action -eq 'upload_file') {
      $contentBase64 = [string]$job.fileContentBase64
      $content = [Convert]::FromBase64String($contentBase64)
      New-Item -ItemType Directory -Force -Path $targetDirectory | Out-Null
      if ([System.IO.File]::Exists($remotePath)) {
        $backupPath = "$remotePath.ops-backup-$([string]$job.batchTargetId)"
        Copy-Item -LiteralPath $remotePath -Destination $backupPath -Force
        $backupCreated = $true
      }
      [System.IO.File]::WriteAllBytes($remotePath, $content)
      $bytes = $content.Length
      $md5 = Get-FileMd5Hex $remotePath
      $expectedMd5 = [string]$job.expectedMd5
      if ((-not (Is-Blank $expectedMd5)) -and ($md5.ToLowerInvariant() -ne $expectedMd5.ToLowerInvariant())) {
        throw "MD5 mismatch: expected $expectedMd5, actual $md5"
      }
      $success = $true
      $exitCode = 0
      $summary = "Uploaded file to $remotePath, bytes $bytes, MD5 $md5"
      $stdout = "REMOTE_PATH=$remotePath" + $nl + "BYTES=$bytes" + $nl + "MD5=$md5"
      if ($backupCreated) { $stdout = $stdout + $nl + "BACKUP_PATH=$backupPath" }
    } elseif ($action -eq 'compare_file' -or $action -eq 'download_file') {
      if (-not [System.IO.File]::Exists($remotePath)) { throw "file not found: $remotePath" }
      $info = New-Object System.IO.FileInfo($remotePath)
      $limit = 1048576
      try { if ($job.maxFileSize) { $limit = [int]$job.maxFileSize } } catch {}
      if ($limit -lt 1) { $limit = 1 }
      if ($limit -gt 5242880) { $limit = 5242880 }
      if ($info.Length -gt $limit) { throw "file too large: $($info.Length) bytes, limit $limit" }
      $content = [System.IO.File]::ReadAllBytes($remotePath)
      $bytes = $content.Length
      $md5 = Get-FileMd5Hex $remotePath
      $preview = Get-FilePreview $content
      if ($action -eq 'download_file') { $contentBase64 = [Convert]::ToBase64String($content) }
      $success = $true
      $exitCode = 0
      $summary = "Read file $remotePath, bytes $bytes, MD5 $md5"
      $stdout = "REMOTE_PATH=$remotePath" + $nl + "BYTES=$bytes" + $nl + "MD5=$md5"
      if (-not (Is-Blank $preview)) { $stdout = $stdout + $nl + "PREVIEW:" + $nl + $preview }
    } else {
      throw "unsupported batch file action: $action"
    }
  } catch {
    $success = $false
    $stderr = [string]$_.Exception.Message
    $summary = "Batch file operation failed: $stderr"
  }
  $payload = @{ success = $success; summary = $summary; stdout = $stdout; stderr = $stderr; exitCode = $exitCode; remotePath = $remotePath; backupPath = $backupPath; bytes = $bytes; md5 = $md5; preview = $preview }
  if ($action -eq 'download_file' -and $success) { $payload.contentBase64 = $contentBase64 }
  Post-Json "/api/agent/hosts/$($config.hostId)/jobs/$($job.id)/result" $payload
}
function Set-AgentVersion($targetVersion) {
  $config.agentVersion = [string]$targetVersion
  [System.IO.File]::WriteAllText($configPath, (ConvertTo-OpsJson $config), [Text.Encoding]::UTF8)
  $info = New-Object PSObject
  $info | Add-Member -MemberType NoteProperty -Name version -Value ([string]$targetVersion) -Force
  $info | Add-Member -MemberType NoteProperty -Name hostId -Value ([string]$config.hostId) -Force
  $info | Add-Member -MemberType NoteProperty -Name installedBy -Value 'ops-platform-self-update' -Force
  [System.IO.File]::WriteAllText((Join-Path $base 'agent-info.json'), (ConvertTo-OpsJson $info), [Text.Encoding]::UTF8)
}
function Install-AgentUpdatePackage($targetVersion, $tempPath, $scriptPath) {
  $moved = $false
  for ($attempt = 1; $attempt -le 5; $attempt += 1) {
    try {
      Move-Item -LiteralPath $tempPath -Destination $scriptPath -Force
      $moved = $true
      break
    } catch {
      if ($attempt -eq 5) { throw }
      Start-Sleep -Seconds 1
    }
  }
  if (-not $moved) { throw 'update script was not moved' }
  Set-AgentVersion $targetVersion
}
function Escape-PsSingle($value) {
  return ([string]$value).Replace("'", "''")
}
function Write-AgentUpdater($targetVersion, $tempPath, $scriptPath, $jobId) {
  $updaterPath = Join-Path $base 'ops-platform-agent-updater.ps1'
  $updaterText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(windowsAgentUpdaterTemplate, 'utf8').toString('base64')}'))
  $updaterText = $updaterText.Replace('__BASE__', (Escape-PsSingle $base))
  $updaterText = $updaterText.Replace('__TEMP_PATH__', (Escape-PsSingle $tempPath))
  $updaterText = $updaterText.Replace('__SCRIPT_PATH__', (Escape-PsSingle $scriptPath))
  $updaterText = $updaterText.Replace('__CONFIG_PATH__', (Escape-PsSingle $configPath))
  $updaterText = $updaterText.Replace('__TARGET_VERSION__', (Escape-PsSingle $targetVersion))
  $updaterText = $updaterText.Replace('__HOST_ID__', (Escape-PsSingle $config.hostId))
  $updaterText = $updaterText.Replace('__AGENT_TOKEN__', (Escape-PsSingle $config.agentToken))
  $updaterText = $updaterText.Replace('__API_BASE_URL__', (Escape-PsSingle $config.apiBaseUrl))
  $updaterText = $updaterText.Replace('__JOB_ID__', (Escape-PsSingle $jobId))
  [System.IO.File]::WriteAllText($updaterPath, $updaterText, [Text.Encoding]::UTF8)
  return $updaterPath
}
function Start-AgentTaskRepair($scriptPath) {
  $repairPath = Join-Path $base 'ops-platform-agent-task-repair.ps1'
  $repairText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(windowsAgentTaskRepairTemplate, 'utf8').toString('base64')}'))
  $repairText = $repairText.Replace('__BASE__', (Escape-PsSingle $base))
  $repairText = $repairText.Replace('__SCRIPT_PATH__', (Escape-PsSingle $scriptPath))
  $repairText = $repairText.Replace('__CONFIG_PATH__', (Escape-PsSingle $configPath))
  [System.IO.File]::WriteAllText($repairPath, $repairText, [Text.Encoding]::UTF8)
  $arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $repairPath + '"'
  Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WindowStyle Hidden
  return $repairPath
}
function Invoke-AgentUpdateJob($job) {
  $success = $false
  $stdout = ''
  $stderr = ''
  $summary = ''
  $targetVersion = [string]$job.targetVersion
  $tempPath = Join-Path $base 'ops-platform-agent.ps1.new'
  $scriptPath = Join-Path $base 'ops-platform-agent.ps1'
  try {
    $package = Get-Json "/api/agent/hosts/$($config.hostId)/update-package?os=Windows"
    if ($package.version) { $targetVersion = [string]$package.version }
    $scriptBase64 = [string]$package.scriptBase64
    if (Is-Blank $targetVersion) { throw 'missing target version' }
    if (Is-Blank $scriptBase64) { throw 'missing update package script' }
    $scriptText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($scriptBase64))
    if ($scriptText.IndexOf('OPS_AGENT_SELF_UPDATE_MARKER') -lt 0) { throw 'update package validation failed' }
    [System.IO.File]::WriteAllText($tempPath, $scriptText, [Text.Encoding]::UTF8)
    try {
      Install-AgentUpdatePackage $targetVersion $tempPath $scriptPath
      $success = $true
      $repairPath = Start-AgentTaskRepair $scriptPath
      $stdout = "script=$scriptPath; mode=direct; taskRepair=$repairPath"
      $summary = "Agent updated to $targetVersion"
    } catch {
      $directError = [string]$_.Exception.Message
      $updaterPath = Write-AgentUpdater $targetVersion $tempPath $scriptPath ([string]$job.id)
      $arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $updaterPath + '"'
      Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WindowStyle Hidden
      $success = $true
      $stdout = "script=$scriptPath; updater=$updaterPath; directError=$directError"
      $summary = "Agent update scheduled to $targetVersion"
    }
  } catch {
    $success = $false
    $stderr = [string]$_.Exception.Message
    $summary = "Agent update failed: $stderr"
  } finally {
    if (-not $success) { Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue }
  }
  Post-Json "/api/agent/hosts/$($config.hostId)/jobs/$($job.id)/result" @{ success = $success; summary = $summary; stdout = $stdout; stderr = $stderr; version = $targetVersion }
}
function Invoke-ServiceControlJob($job) {
  $serviceName = [string]$job.serviceName
  $action = [string]$job.action
  $serviceId = [string]$job.serviceId
  $success = $false
  $stdout = ''
  $stderr = ''
  $summary = ''
  try {
    $svc = Get-Service -Name $serviceName -ErrorAction Stop
    if ($action -eq 'restart') {
      if ($svc.Status -eq 'Running') {
        Stop-Service -Name $serviceName -ErrorAction Stop
        $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
        $svc.Refresh()
      }
      Start-Service -Name $serviceName -ErrorAction Stop
      $svc.WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
      $svc.Refresh()
      if ($svc.Status -ne 'Running') { throw "Service status is $($svc.Status), expected Running" }
    } elseif ($action -eq 'start') {
      if ($svc.Status -ne 'Running') {
        Start-Service -Name $serviceName -ErrorAction Stop
        $svc.WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
      }
      $svc.Refresh()
      if ($svc.Status -ne 'Running') { throw "Service status is $($svc.Status), expected Running" }
    } elseif ($action -eq 'stop') {
      if ($svc.Status -ne 'Stopped') {
        Stop-Service -Name $serviceName -ErrorAction Stop
        $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
      }
      $svc.Refresh()
      if ($svc.Status -ne 'Stopped') { throw "Service status is $($svc.Status), expected Stopped" }
    } else {
      throw "Unsupported service action: $action"
    }
    $success = $true
    $stdout = "STATUS=$($svc.Status)"
    $summary = "Service $serviceName $action succeeded, current status $($svc.Status)"
  } catch {
    $success = $false
    $stderr = [string]$_.Exception.Message
    $summary = "Service $serviceName $action failed: $stderr"
  }
  Post-Json "/api/agent/hosts/$($config.hostId)/jobs/$($job.id)/result" @{ action = $action; serviceId = $serviceId; serviceName = $serviceName; success = $success; summary = $summary; stdout = $stdout; stderr = $stderr }
}
function Process-ServiceJobs {
  for ($index = 0; $index -lt 3; $index++) {
    $response = Get-Json "/api/agent/hosts/$($config.hostId)/jobs/next"
    if (-not $response -or -not $response.job) { return }
    if ($response.job.type -eq 'batch_run_script') {
      Invoke-BatchScriptJob $response.job
    } elseif ($response.job.type -eq 'batch_file_operation') {
      Invoke-BatchFileJob $response.job
    } elseif ($response.job.type -eq 'update_agent') {
      Invoke-AgentUpdateJob $response.job
    } else {
      Invoke-ServiceControlJob $response.job
    }
  }
}
function Get-LogLevel($line) {
  if ($line -match '(?i)error|exception|failed|failure|fatal|panic') { return 'ERROR' }
  if ($line -match '(?i)warn|warning|alert') { return 'WARN' }
  if ($line -match '(?i)debug|trace') { return 'DEBUG' }
  if ($line -match '(?i)info|notice|success|started|connected') { return 'INFO' }
  return 'INFO'
}
function Get-OpsBusinessNow {
  return (Get-Date).ToUniversalTime().AddHours(8)
}
function Expand-DateTemplate($value) {
  $text = [string]$value
  $now = Get-OpsBusinessNow
  $text = $text.Replace('%Y', $now.ToString('yyyy'))
  $text = $text.Replace('%m', $now.ToString('MM'))
  $text = $text.Replace('%d', $now.ToString('dd'))
  return $text
}
function Add-LogFileCandidate($items, $seen, $item) {
  if (-not $item -or $item.PSIsContainer) { return }
  $fullName = [string]$item.FullName
  if (Is-Blank $fullName) { return }
  $key = $fullName.ToLowerInvariant()
  if ($seen.ContainsKey($key)) { return }
  $seen[$key] = $true
  [void]$items.Add($item)
}
function Get-ConfiguredLogFiles($pathValue, $offsets) {
  $pathValue = Expand-DateTemplate $pathValue
  if (Test-Path -LiteralPath $pathValue -PathType Leaf) {
    return @(Get-Item -LiteralPath $pathValue -ErrorAction SilentlyContinue)
  }
  if (-not (Test-Path -LiteralPath $pathValue -PathType Container)) { return @() }
  $extensions = @('.log', '.txt', '.out', '.err')
  $items = New-Object 'System.Collections.ArrayList'
  $seen = @{}
  if ($offsets -and $offsets.PSObject) {
    try {
      $rootPath = [System.IO.Path]::GetFullPath($pathValue)
      if (-not $rootPath.EndsWith('\') -and -not $rootPath.EndsWith('/')) { $rootPath = $rootPath + '\' }
      $rootLower = $rootPath.ToLowerInvariant()
      foreach ($property in $offsets.PSObject.Properties) {
        $name = [string]$property.Name
        if (-not $name.StartsWith('v3:')) { continue }
        $trackedPath = $name.Substring(3)
        try { $trackedFull = [System.IO.Path]::GetFullPath($trackedPath) } catch { continue }
        if (-not $trackedFull.ToLowerInvariant().StartsWith($rootLower)) { continue }
        $trackedItem = Get-Item -LiteralPath $trackedFull -ErrorAction SilentlyContinue
        if ($trackedItem -and -not $trackedItem.PSIsContainer -and $extensions -contains $trackedItem.Extension.ToLowerInvariant()) {
          Add-LogFileCandidate $items $seen $trackedItem
        }
      }
    } catch {}
  }
  $candidates = @(Get-ChildItem -LiteralPath $pathValue -Recurse -ErrorAction SilentlyContinue | Where-Object { -not $_.PSIsContainer -and $extensions -contains $_.Extension.ToLowerInvariant() } | Sort-Object LastWriteTime -Descending | Select-Object -First 200)
  foreach ($candidate in $candidates) { Add-LogFileCandidate $items $seen $candidate }
  return @($items)
}
function Trim-TrailingCr($buffer) {
  if ($buffer.Length -gt 0 -and $buffer[$buffer.Length - 1] -eq 13) {
    if ($buffer.Length -eq 1) { return @() }
    return $buffer[0..($buffer.Length - 2)]
  }
  return $buffer
}
function New-LogReadEntry($offset, $text, $nextOffset, $lineNumber) {
  $entry = New-Object PSObject
  $entry | Add-Member -MemberType NoteProperty -Name Offset -Value $offset -Force
  $entry | Add-Member -MemberType NoteProperty -Name Text -Value $text -Force
  $entry | Add-Member -MemberType NoteProperty -Name NextOffset -Value $nextOffset -Force
  $entry | Add-Member -MemberType NoteProperty -Name LineNumber -Value ([int64]$lineNumber) -Force
  return $entry
}
function New-LogReadResult($lines, $position, $lineNumber) {
  $result = New-Object PSObject
  $result | Add-Member -MemberType NoteProperty -Name Lines -Value @($lines) -Force
  $result | Add-Member -MemberType NoteProperty -Name Position -Value $position -Force
  $result | Add-Member -MemberType NoteProperty -Name LineNumber -Value ([int64]$lineNumber) -Force
  return $result
}
function Get-PhysicalLineCount($pathKey, $offset) {
  if ($offset -le 0) { return [int64]0 }
  $count = [int64]0
  $lastByte = -1
  $share = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
  $stream = [System.IO.File]::Open($pathKey, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)
  try {
    $remaining = [Math]::Min([int64]$offset, [int64]$stream.Length)
    $buffer = New-Object byte[] 65536
    while ($remaining -gt 0) {
      $readSize = [int][Math]::Min([int64]$buffer.Length, $remaining)
      $read = $stream.Read($buffer, 0, $readSize)
      if ($read -le 0) { break }
      for ($index = 0; $index -lt $read; $index++) {
        $lastByte = [int]$buffer[$index]
        if ($lastByte -eq 10) { $count += 1 }
      }
      $remaining -= $read
    }
  } finally { $stream.Close() }
  if ($lastByte -ge 0 -and $lastByte -ne 10) { $count += 1 }
  return $count
}
function Read-LastLines($pathKey, $count) {
  $buffer = New-Object 'System.Collections.ArrayList'
  try {
    $share = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
    $stream = [System.IO.File]::Open($pathKey, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)
    try {
      $maxBytes = [Math]::Min([int64]1048576, [int64]$stream.Length)
      $stream.Seek(-1 * $maxBytes, [System.IO.SeekOrigin]::End) | Out-Null
      $reader = New-Object System.IO.StreamReader($stream, [Text.Encoding]::UTF8)
      try {
        if ($maxBytes -lt $stream.Length) { $reader.ReadLine() | Out-Null }
        while (($line = $reader.ReadLine()) -ne $null) {
          [void]$buffer.Add($line)
          if ($buffer.Count -gt $count) { $buffer.RemoveAt(0) }
        }
      } finally { $reader.Close() }
    } finally { $stream.Close() }
  } catch {}
  $buffer
}
function Read-ConfiguredLogFile($pathKey, $last, $maxLines, $lastLineNumber) {
  $lines = @()
  $position = $last
  $lineNumber = [int64]$lastLineNumber
  $share = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
  try {
    $stream = [System.IO.File]::Open($pathKey, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)
    try {
      if ($last -gt $stream.Length) { $last = 0; $lineNumber = 0 }
      if ($lineNumber -lt 0) { $lineNumber = Get-PhysicalLineCount $pathKey $last }
      if ($last -eq 0 -and $stream.Length -gt 1048576) {
        $tailLines = @(Read-LastLines $pathKey 200)
        $lineNumber = Get-PhysicalLineCount $pathKey $stream.Length
        $firstTailLineNumber = [Math]::Max([int64]1, $lineNumber - $tailLines.Count + 1)
        $tailIndex = 0
        foreach ($line in $tailLines) {
          if (-not (Is-Blank $line)) {
            $lines += (New-LogReadEntry 0 ([string]$line) $stream.Length ($firstTailLineNumber + $tailIndex))
          }
          $tailIndex += 1
        }
        return New-LogReadResult $lines $stream.Length $lineNumber
      }
      $stream.Seek($last, [System.IO.SeekOrigin]::Begin) | Out-Null
      $position = $stream.Position
      $bytes = New-Object 'System.Collections.Generic.List[byte]'
      $lineStart = $stream.Position
      while ($stream.Position -lt $stream.Length -and $lines.Count -lt $maxLines) {
        $value = $stream.ReadByte()
        if ($value -lt 0) { break }
        if ($value -eq 10) {
          $lineNumber += 1
          $nextOffset = $stream.Position
          $buffer = Trim-TrailingCr $bytes.ToArray()
          $line = [Text.Encoding]::UTF8.GetString([byte[]]$buffer)
          if (-not (Is-Blank $line)) { $lines += (New-LogReadEntry $lineStart $line $nextOffset $lineNumber) }
          $bytes.Clear()
          $lineStart = $stream.Position
          $position = $nextOffset
        } else {
          $bytes.Add([byte]$value)
        }
      }
      if ($bytes.Count -gt 0 -and $stream.Position -eq $stream.Length -and $lines.Count -lt $maxLines) {
        $lineNumber += 1
        $buffer = Trim-TrailingCr $bytes.ToArray()
        $line = [Text.Encoding]::UTF8.GetString([byte[]]$buffer)
        $nextOffset = $stream.Position
        if (-not (Is-Blank $line)) { $lines += (New-LogReadEntry $lineStart $line $nextOffset $lineNumber) }
        $position = $nextOffset
      }
    } finally {
      $stream.Close()
    }
  } catch {
    $item = Get-Item -LiteralPath $pathKey -ErrorAction SilentlyContinue
    if ($item) {
      $position = $item.Length
      $lineNumber = Get-PhysicalLineCount $pathKey $position
      $tailLines = @(Read-LastLines $pathKey 200)
      $firstTailLineNumber = [Math]::Max([int64]1, $lineNumber - $tailLines.Count + 1)
      for ($index = 0; $index -lt $tailLines.Count; $index++) {
        if (-not (Is-Blank $tailLines[$index])) { $lines += (New-LogReadEntry 0 $tailLines[$index] $null ($firstTailLineNumber + $index)) }
      }
    }
  }
  New-LogReadResult $lines $position $lineNumber
}
function Collect-ConfiguredLogs($state, $collectionStatus) {
  $logs = @()
  $configResponse = Get-Json "/api/agent/hosts/$($config.hostId)/log-config"
  $paths = if ($configResponse -and $configResponse.paths) { @($configResponse.paths) } else { @() }
  if ($collectionStatus) { $collectionStatus.configPaths = @($paths) }
  if (-not $state.fileLogOffsets) { $state | Add-Member -MemberType NoteProperty -Name fileLogOffsets -Value (New-Object PSObject) -Force }
  if (-not $state.fileLogLineNumbers) { $state | Add-Member -MemberType NoteProperty -Name fileLogLineNumbers -Value (New-Object PSObject) -Force }
  foreach ($pathValue in $paths | Select-Object -First 20) {
    $expandedPath = Expand-DateTemplate $pathValue
    $pathReadLines = 0
    $pathUploadedLines = 0
    $pathError = ''
    $files = @()
    $exists = (Test-Path -LiteralPath $expandedPath)
    $items = @()
    try {
      $items = @(Get-ConfiguredLogFiles $pathValue $state.fileLogOffsets)
      foreach ($item in $items) {
        $pathKey = $item.FullName
        if (Is-Blank $pathKey) { continue }
        $files += ([string]$pathKey)
        $key = 'v3:' + $pathKey
        $last = Get-StateInt64 $state.fileLogOffsets $key 0
        $lastLineNumber = Get-StateInt64 $state.fileLogLineNumbers $key -1
        if ($last -gt $item.Length) { $last = 0; $lastLineNumber = 0 }
        $result = Read-ConfiguredLogFile $pathKey $last 500 $lastLineNumber
        foreach ($entry in @($result.Lines)) {
          $line = [string]$entry.Text
          if (Is-Blank $line) { continue }
          $level = Get-LogLevel $line
          $hashInput = $key + ':' + $entry.Offset + ':' + $line
          $hash = (Get-Sha1Hex $hashInput).Substring(0, 16)
          $serviceName = [System.IO.Path]::GetFileNameWithoutExtension($item.Name)
          if (Is-Blank $serviceName) { $serviceName = if ($item.Name) { [string]$item.Name } else { 'file' } }
          $logs += @{ timestamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); service = $serviceName; level = $level; traceId = "file:$hash"; message = (Compact-Text $line 2000); source = $pathKey; labels = @{ logPath = $pathKey; offset = $entry.Offset } }
          $pathReadLines += 1
          $pathUploadedLines += 1
        }
        Set-StateInt64 $state.fileLogOffsets $key $result.Position
        Set-StateInt64 $state.fileLogLineNumbers $key $result.LineNumber
      }
    } catch {
      $pathError = [string]$_.Exception.Message
      Set-LogCollectionError $collectionStatus $pathError
    }
    if ($collectionStatus) {
      $matchedCount = @($items).Count
      $collectionStatus.matchedFiles = [int]$collectionStatus.matchedFiles + $matchedCount
      $collectionStatus.readLines = [int]$collectionStatus.readLines + $pathReadLines
      $pathStatus = New-PathCollectionStatus $pathValue $expandedPath $exists $matchedCount $pathReadLines $pathUploadedLines $pathError ($files | Select-Object -First 20)
      $collectionStatus.paths += $pathStatus
    }
  }
  $logs
}
function Decode-Base64Utf8($value) {
  if (Is-Blank $value) { return '' }
  try { return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$value)) } catch { return '' }
}
function New-LocalMonitorRule($id, $threshold, $level, $source, $service, $keywords) {
  $rule = New-Object PSObject
  $rule | Add-Member -MemberType NoteProperty -Name Id -Value ([string]$id) -Force
  $rule | Add-Member -MemberType NoteProperty -Name Threshold -Value ([int][Math]::Max(1, [int]$threshold)) -Force
  $rule | Add-Member -MemberType NoteProperty -Name Level -Value ([string]$level) -Force
  $rule | Add-Member -MemberType NoteProperty -Name Source -Value ([string]$source) -Force
  $rule | Add-Member -MemberType NoteProperty -Name Service -Value ([string]$service) -Force
  $rule | Add-Member -MemberType NoteProperty -Name Keywords -Value @($keywords) -Force
  return $rule
}
function Parse-LocalMonitorRules($rulesText) {
  $rules = @()
  if (Is-Blank $rulesText) { return $rules }
  foreach ($line in ([string]$rulesText -split ([string][char]10))) {
    $text = ([string]$line).Trim()
    if (Is-Blank $text) { continue }
    $parts = $text -split ([string][char]9)
    if ($parts.Count -lt 6) { continue }
    if (Is-Blank $parts[0]) { continue }
    $keywords = @()
    foreach ($item in ([string]$parts[5] -split ',')) {
      $keyword = Decode-Base64Utf8 $item
      if (-not (Is-Blank $keyword)) { $keywords += $keyword }
    }
    $rules += (New-LocalMonitorRule $parts[0] $parts[1] $parts[2] (Decode-Base64Utf8 $parts[3]) (Decode-Base64Utf8 $parts[4]) $keywords)
  }
  return $rules
}
function Test-LocalSourceMatch($ruleSource, $pathKey) {
  if (Is-Blank $ruleSource) { return $true }
  $source = (Expand-DateTemplate $ruleSource).ToLowerInvariant().Replace('/', '\')
  if ($source -eq 'file') { return $true }
  $path = ([string]$pathKey).ToLowerInvariant().Replace('/', '\')
  if ($path -eq $source) { return $true }
  if ($source.EndsWith('\')) { return $path.StartsWith($source) }
  return $path.StartsWith($source + '\')
}
function Get-LocalMonitorResult($results, $rule) {
  if (-not $results -or -not $rule) { return $null }
  $ruleId = ''
  try { $ruleId = [string]$rule.Id } catch {}
  if (Is-Blank $ruleId) { return $null }
  if ($results.ContainsKey($ruleId)) { return $results[$ruleId] }
  $item = New-Object PSObject
  $item | Add-Member -MemberType NoteProperty -Name ruleId -Value $ruleId -Force
  $item | Add-Member -MemberType NoteProperty -Name matchedCount -Value 0 -Force
  $item | Add-Member -MemberType NoteProperty -Name matchedKeywords -Value @() -Force
  $item | Add-Member -MemberType NoteProperty -Name matchedSources -Value @() -Force
  $item | Add-Member -MemberType NoteProperty -Name matchedFiles -Value @() -Force
  $item | Add-Member -MemberType NoteProperty -Name matches -Value @() -Force
  $item | Add-Member -MemberType NoteProperty -Name readLines -Value 0 -Force
  $results[$ruleId] = $item
  return $item
}
function Add-UniqueText($items, $value, $maxItems) {
  $text = [string]$value
  if (Is-Blank $text) { return @($items) }
  if (@($items) -contains $text) { return @($items) }
  if (@($items).Count -ge $maxItems) { return @($items) }
  return @($items) + $text
}
function Test-LocalRuleMatch($rule, $pathKey, $serviceName, $level, $line, $result) {
  if (-not (Test-LocalSourceMatch $rule.Source $pathKey)) { return $false }
  if (-not (Is-Blank $rule.Service) -and ([string]$serviceName).ToLowerInvariant() -ne ([string]$rule.Service).ToLowerInvariant()) { return $false }
  if (-not (Is-Blank $rule.Level) -and ([string]$level).ToUpperInvariant() -ne ([string]$rule.Level).ToUpperInvariant()) { return $false }
  $keywords = @($rule.Keywords)
  if ($keywords.Count -le 0) { return $true }
  $matched = $false
  foreach ($keyword in $keywords) {
    if (([string]$line).IndexOf([string]$keyword, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      $matched = $true
      $result.matchedKeywords = Add-UniqueText $result.matchedKeywords $keyword 20
    }
  }
  return $matched
}
function Add-LocalMatchEvidence($result, $rule, $pathKey, $lineNumber, $line) {
  if (@($result.matches).Count -ge 20) { return }
  $lineKeywords = @()
  foreach ($keyword in @($rule.Keywords)) {
    if (([string]$line).IndexOf([string]$keyword, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      $lineKeywords = Add-UniqueText $lineKeywords $keyword 20
    }
  }
  $evidence = New-Object PSObject
  $evidence | Add-Member -MemberType NoteProperty -Name file -Value (Compact-Text $pathKey 1024) -Force
  $evidence | Add-Member -MemberType NoteProperty -Name lineNumber -Value ([int64]$lineNumber) -Force
  $evidence | Add-Member -MemberType NoteProperty -Name line -Value (Compact-Text $line 2000) -Force
  $evidence | Add-Member -MemberType NoteProperty -Name matchedKeywords -Value @($lineKeywords) -Force
  $result.matches = @($result.matches) + $evidence
}
function Collect-LocalLogMonitor($state, $collectionStatus) {
  $configResponse = Get-Json "/api/agent/hosts/$($config.hostId)/log-monitor-config"
  $paths = if ($configResponse -and $configResponse.paths) { @($configResponse.paths) } else { @() }
  $rulesText = ''
  if ($configResponse) { $rulesText = [string]$configResponse.rulesText }
  $rules = Parse-LocalMonitorRules $rulesText
  if ($collectionStatus) { $collectionStatus.configPaths = @($paths) }
  if (-not $state.fileLogOffsets) { $state | Add-Member -MemberType NoteProperty -Name fileLogOffsets -Value (New-Object PSObject) -Force }
  if (-not $state.fileLogLineNumbers) { $state | Add-Member -MemberType NoteProperty -Name fileLogLineNumbers -Value (New-Object PSObject) -Force }
  $results = @{}
  foreach ($rule in $rules) { [void](Get-LocalMonitorResult $results $rule) }
  foreach ($pathValue in $paths | Select-Object -First 20) {
    $expandedPath = Expand-DateTemplate $pathValue
    $pathReadLines = 0
    $pathError = ''
    $files = @()
    $exists = (Test-Path -LiteralPath $expandedPath)
    $items = @()
    try {
      $items = @(Get-ConfiguredLogFiles $pathValue $state.fileLogOffsets)
      foreach ($item in $items) {
        $pathKey = $item.FullName
        if (Is-Blank $pathKey) { continue }
        $files += ([string]$pathKey)
        $key = 'v3:' + $pathKey
        $last = Get-StateInt64 $state.fileLogOffsets $key 0
        $lastLineNumber = Get-StateInt64 $state.fileLogLineNumbers $key -1
        if ($last -gt $item.Length) { $last = 0; $lastLineNumber = 0 }
        $result = Read-ConfiguredLogFile $pathKey $last 1000 $lastLineNumber
        $serviceName = [System.IO.Path]::GetFileNameWithoutExtension($item.Name)
        if (Is-Blank $serviceName) { $serviceName = if ($item.Name) { [string]$item.Name } else { 'file' } }
        foreach ($entry in @($result.Lines)) {
          $line = [string]$entry.Text
          if (Is-Blank $line) { continue }
          $pathReadLines += 1
          $level = Get-LogLevel $line
          foreach ($rule in $rules) {
            $monitorResult = Get-LocalMonitorResult $results $rule
            if (-not $monitorResult) { continue }
            $monitorResult.readLines = [int]$monitorResult.readLines + 1
            if (Test-LocalRuleMatch $rule $pathKey $serviceName $level $line $monitorResult) {
              $monitorResult.matchedCount = [int]$monitorResult.matchedCount + 1
              $monitorResult.matchedSources = Add-UniqueText $monitorResult.matchedSources $pathKey 20
              $monitorResult.matchedFiles = Add-UniqueText $monitorResult.matchedFiles $pathKey 20
              Add-LocalMatchEvidence $monitorResult $rule $pathKey $entry.LineNumber $line
            }
          }
        }
        Set-StateInt64 $state.fileLogOffsets $key $result.Position
        Set-StateInt64 $state.fileLogLineNumbers $key $result.LineNumber
      }
    } catch {
      $pathError = [string]$_.Exception.Message
      Set-LogCollectionError $collectionStatus $pathError
    }
    if ($collectionStatus) {
      $matchedCount = @($items).Count
      $collectionStatus.matchedFiles = [int]$collectionStatus.matchedFiles + $matchedCount
      $collectionStatus.readLines = [int]$collectionStatus.readLines + $pathReadLines
      $pathStatus = New-PathCollectionStatus $pathValue $expandedPath $exists $matchedCount $pathReadLines 0 $pathError ($files | Select-Object -First 20)
      $collectionStatus.paths += $pathStatus
    }
  }
  if ($results.Count -gt 0) {
    Post-Json "/api/agent/hosts/$($config.hostId)/log-monitor-results" @{ mode = 'local_monitor'; rawLogUpload = $false; sampledAt = NowIso; results = @($results.Values) }
  }
}
function Get-EventLogLevel($event) {
  switch ([int]$event.Level) {
    1 { return 'ERROR' }
    2 { return 'ERROR' }
    3 { return 'WARN' }
    4 { return 'INFO' }
    5 { return 'DEBUG' }
    default { return 'INFO' }
  }
}
function Get-LegacyEventLogLevel($event) {
  $entryType = [string]$event.EntryType
  if ($entryType -match 'Error|FailureAudit') { return 'ERROR' }
  if ($entryType -match 'Warning') { return 'WARN' }
  return 'INFO'
}
function Collect-Logs($state, $collectionStatus) {
  $logs = @()
  if (-not $state.eventRecordIds) { $state | Add-Member -MemberType NoteProperty -Name eventRecordIds -Value (New-Object PSObject) -Force }
  foreach ($logName in @('System', 'Application')) {
    $usedModern = $false
    if (Get-Command Get-WinEvent -ErrorAction SilentlyContinue) {
      try {
        $events = @(Get-WinEvent -LogName $logName -MaxEvents 500 -ErrorAction Stop | Sort-Object RecordId)
        $last = Get-StateInt64 $state.eventRecordIds $logName 0
        $maxRecordId = $last
        foreach ($event in $events | Where-Object { $_.RecordId -gt $last }) {
          if ($event.RecordId -gt $maxRecordId) { $maxRecordId = $event.RecordId }
          $provider = if ($event.ProviderName) { $event.ProviderName } else { $logName }
          $level = Get-EventLogLevel $event
          $levelDisplayName = if ($event.LevelDisplayName) { $event.LevelDisplayName } else { $level }
          $logs += @{ timestamp = $event.TimeCreated.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); service = $provider; level = $level; traceId = "eventlog:$($logName):$($event.RecordId)"; message = (Compact-Text $event.Message 2000); source = "eventlog:$logName"; labels = @{ recordId = $event.RecordId; eventId = $event.Id; provider = $provider; logName = $logName; level = $event.Level; levelDisplayName = $levelDisplayName; machineName = $event.MachineName } }
        }
        Set-StateInt64 $state.eventRecordIds $logName $maxRecordId
        $usedModern = $true
      } catch {}
    }
    if ((-not $usedModern) -and (Get-Command Get-EventLog -ErrorAction SilentlyContinue)) {
      $stateKey = 'legacy:' + $logName
      $events = @(Get-EventLog -LogName $logName -Newest 500 -ErrorAction SilentlyContinue | Sort-Object Index)
      $last = Get-StateInt64 $state.eventRecordIds $stateKey 0
      $maxRecordId = $last
      foreach ($event in $events | Where-Object { $_.Index -gt $last }) {
        if ($event.Index -gt $maxRecordId) { $maxRecordId = $event.Index }
        $provider = if ($event.Source) { $event.Source } else { $logName }
        $level = Get-LegacyEventLogLevel $event
        $logs += @{ timestamp = $event.TimeGenerated.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); service = $provider; level = $level; traceId = "eventlog:$($logName):$($event.Index)"; message = (Compact-Text $event.Message 2000); source = "eventlog:$logName"; labels = @{ recordId = $event.Index; eventId = $event.EventID; provider = $provider; logName = $logName; levelDisplayName = [string]$event.EntryType; machineName = $event.MachineName } }
      }
      Set-StateInt64 $state.eventRecordIds $stateKey $maxRecordId
    }
  }
  $logs = @($logs | Sort-Object { $_['timestamp'] } | Select-Object -Last 1000)
  if ($collectionStatus) { $collectionStatus.eventLogs = $logs.Count }
  $logs
}
function Collect-Once {
  Ensure-AgentWatchdog
  $state = Load-State
  $services = @()
  try {
    Process-ServiceJobs
  } catch {
    Write-Output "service jobs skipped: $($_.Exception.Message)"
  }
  try {
    $metrics = Collect-Metrics
    Post-Json "/api/agent/hosts/$($config.hostId)/metrics" $metrics
  } catch {
    Write-Output "metrics upload skipped: $($_.Exception.Message)"
  }
  try {
    Post-Json "/api/agent/hosts/$($config.hostId)/protection-report" (Collect-Protection)
  } catch {
    Write-Output "protection upload skipped: $($_.Exception.Message)"
  }
  try {
    $services = @(Collect-Services)
    if ($services.Count -gt 0) { Post-Json "/api/agent/hosts/$($config.hostId)/services" @{ services = $services } }
  } catch {
    Write-Output "services upload skipped: $($_.Exception.Message)"
  }
  try {
    $events = @(Collect-ServiceEvents $state $services)
    if ($events.Count -gt 0) { Post-Json "/api/agent/hosts/$($config.hostId)/service-events" @{ events = $events } }
  } catch {
    Write-Output "service events upload skipped: $($_.Exception.Message)"
  }
  $eventRecordIdsBefore = ConvertTo-OpsJson $state.eventRecordIds
  $fileLogOffsetsBefore = ConvertTo-OpsJson $state.fileLogOffsets
  $fileLogLineNumbersBefore = ConvertTo-OpsJson $state.fileLogLineNumbers
  $logCollectionStatus = New-LogCollectionStatus
  try {
    Collect-LocalLogMonitor $state $logCollectionStatus
  } catch {
    $state.eventRecordIds = ConvertFrom-OpsJson $eventRecordIdsBefore
    $state.fileLogOffsets = ConvertFrom-OpsJson $fileLogOffsetsBefore
    $state.fileLogLineNumbers = ConvertFrom-OpsJson $fileLogLineNumbersBefore
    Set-LogCollectionError $logCollectionStatus ([string]$_.Exception.Message)
    Write-Output "logs upload skipped: $($_.Exception.Message)"
  }
  try {
    Post-LogCollectionStatus $logCollectionStatus
  } catch {
    Write-Output "log status upload skipped: $($_.Exception.Message)"
  }
  Save-State $state
  Get-Date -Format 'yyyy-MM-dd HH:mm:ss' | Set-Content -Encoding UTF8 -Path (Join-Path $base 'heartbeat')
}
if ($args.Count -gt 0 -and $args[0] -eq 'once') { Collect-Once } else { while ($true) { Collect-Once; Start-Sleep -Seconds ([int]$config.intervalSeconds) } }
'@ | Set-Content -Encoding UTF8 -Path (Join-Path $base 'ops-platform-agent.ps1')
    icacls $base /inheritance:r /grant 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' | Out-Null
    $agentScript = 'C:\\ProgramData\\OpsPlatformAgent\\ops-platform-agent.ps1'
    $taskCommand = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $agentScript + '" once'
    $intervalMinutes = [Math]::Max(1, [Math]::Ceiling([double]${options.intervalSeconds} / 60))
    cmd.exe /c "schtasks.exe /End /TN OpsPlatformAgent >nul 2>nul" | Out-Null
    cmd.exe /c "schtasks.exe /Delete /TN OpsPlatformAgent /F >nul 2>nul" | Out-Null
    schtasks /Create /TN OpsPlatformAgent /SC MINUTE /MO $intervalMinutes /RU SYSTEM /RL HIGHEST /TR $taskCommand /F | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "scheduled task create failed: $LASTEXITCODE" }
    schtasks /Run /TN OpsPlatformAgent | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "scheduled task start failed: $LASTEXITCODE" }
    Write-Output 'Ops Platform Agent ${AGENT_VERSION} installed via ops-platform-agent.ps1'
  `
}

const windowsRestartScript = `
    cmd.exe /c "schtasks.exe /End /TN OpsPlatformAgent >nul 2>nul" | Out-Null
    schtasks /Run /TN OpsPlatformAgent | Out-Null
    Get-Date -Format 'yyyy-MM-dd HH:mm:ss' | Set-Content -Encoding UTF8 -Path 'C:\\ProgramData\\OpsPlatformAgent\\heartbeat'
    Write-Output 'Ops Platform Agent restarted'
`

export async function testRemoteConnection(input: RemoteConnectionInput) {
  return input.os === 'Windows' ? testWinrmConnection(input) : testSshConnection(input)
}

function windowsAgentScript(hostIp: string, options: AgentInstallOptions) {
  const installScript = windowsInstallScript(hostIp, options)
  const match = installScript.match(/@'\n([\s\S]*?)\n'@ \| Set-Content/)
  if (!match?.[1]) throw new Error('Windows Agent 脚本生成失败')
  return match[1]
}

function linuxAgentScript() {
  const installCommand = linuxInstallCommand('0.0.0.0', {
    hostId: '__HOST_ID__',
    agentToken: '__AGENT_TOKEN__',
    apiBaseUrl: 'http://127.0.0.1:3001',
    intervalSeconds: 60,
  })
  const match = installCommand.match(/cat >\/usr\/local\/bin\/ops-platform-agent <<'PY'\n([\s\S]*?)\nPY/)
  if (!match?.[1]) throw new Error('Linux Agent 脚本生成失败')
  return match[1]
}

export function buildAgentUpdatePackage(os: 'Linux' | 'Windows') {
  const script = os === 'Windows'
    ? windowsAgentScript('0.0.0.0', {
        hostId: '__HOST_ID__',
        agentToken: '',
        apiBaseUrl: 'http://127.0.0.1:3001',
        intervalSeconds: 60,
      })
    : linuxAgentScript()
  return {
    os,
    version: AGENT_VERSION,
    script,
    scriptBase64: Buffer.from(script, 'utf8').toString('base64'),
  }
}

export function buildWindowsOfflineAgentInstaller(hostIp: string, options: Omit<AgentInstallOptions, 'agentToken'> & { installerToken: string }) {
  const base = 'C:/ProgramData/OpsPlatformAgent'
  const info = JSON.stringify({ version: AGENT_VERSION, hostIp, hostId: options.hostId, installedBy: 'ops-platform-offline' })
  const apiBaseUrl = options.apiBaseUrl.replace(/\/$/, '')
  const configTemplate = JSON.stringify({ hostId: options.hostId, agentVersion: AGENT_VERSION, agentToken: '__AGENT_TOKEN__', apiBaseUrl, intervalSeconds: options.intervalSeconds })
  const enrollPayload = JSON.stringify({ installerToken: options.installerToken })
  const script = windowsAgentScript(hostIp, { ...options, agentToken: '' })
  const filename = `install-ops-agent-${hostIp.replace(/[^0-9A-Za-z_.-]/g, '-')}.ps1`
  const content = `# Ops Platform Windows Agent offline installer
# Run this file in an elevated PowerShell window.
$ErrorActionPreference = 'Stop'

Write-Output 'Checking Administrator privileges...'
& net session >$null 2>&1
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine('Please run this installer as Administrator.')
  exit 10
}

$base = ${psSingle(base)}
Write-Output "Preparing Agent directory: $base"
New-Item -ItemType Directory -Force -Path $base | Out-Null

Write-Output 'Stopping existing OpsPlatformAgent task and process...'
cmd.exe /c "schtasks.exe /End /TN OpsPlatformAgent >nul 2>nul" | Out-Null
try {
  $agentProcesses = @(Get-WmiObject -Class Win32_Process -Filter "name = 'powershell.exe'" -ErrorAction SilentlyContinue)
  foreach ($process in $agentProcesses) {
    if (([string]$process.CommandLine) -like '*OpsPlatformAgent*') { $process.Terminate() | Out-Null }
  }
} catch {}
Start-Sleep -Seconds 2

function Invoke-AgentEnrollment {
  $url = ${psSingle(`${apiBaseUrl}/api/agent/hosts/${options.hostId}/offline-enroll`)}
  $payload = ${psSingle(enrollPayload)}
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
  $request = [System.Net.HttpWebRequest]::Create($url)
  $request.Method = 'POST'
  $request.Timeout = 10000
  $request.ReadWriteTimeout = 10000
  $request.KeepAlive = $false
  $request.Proxy = $null
  $request.ContentType = 'application/json; charset=utf-8'
  $request.ContentLength = $bytes.Length
  $stream = $request.GetRequestStream()
  try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Close() }
  $response = $request.GetResponse()
  try {
    $reader = New-Object -TypeName System.IO.StreamReader -ArgumentList @($response.GetResponseStream(), [System.Text.Encoding]::UTF8)
    try { $text = $reader.ReadToEnd() } finally { $reader.Close() }
  } finally {
    $response.Close()
  }
  if ($text -match '"agentToken"\\s*:\\s*"([^"]+)"') { return $matches[1] }
  throw 'Enrollment succeeded but no agent token was returned.'
}

Write-Output 'Enrolling Agent with Ops Platform...'
try {
  $agentToken = Invoke-AgentEnrollment
} catch {
  [Console]::Error.WriteLine("Agent enrollment failed: $($_.Exception.Message)")
  exit 11
}
$configJson = ${psSingle(configTemplate)}.Replace('__AGENT_TOKEN__', $agentToken)
Write-Output 'Writing Agent files...'
${psSingle(info)} | Set-Content -Encoding UTF8 -Path (Join-Path $base 'agent-info.json')
$configJson | Set-Content -Encoding UTF8 -Path (Join-Path $base 'agent-config.json')
@'
${script}
'@ | Set-Content -Encoding UTF8 -Path (Join-Path $base 'ops-platform-agent.ps1')

Write-Output 'Hardening Agent directory ACL...'
icacls $base /inheritance:r /grant 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' | Out-Null
$scriptPath = Join-Path $base 'ops-platform-agent.ps1'
$taskAction = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" once'
$intervalMinutes = [Math]::Max(1, [Math]::Ceiling([double]${options.intervalSeconds} / 60))
Write-Output 'Creating and starting OpsPlatformAgent scheduled task...'
cmd.exe /c "schtasks.exe /Delete /TN OpsPlatformAgent /F >nul 2>nul" | Out-Null
& schtasks.exe /Create /TN OpsPlatformAgent /SC MINUTE /MO $intervalMinutes /RU SYSTEM /RL HIGHEST /TR $taskAction /F | Out-Null
if ($LASTEXITCODE -ne 0) { throw "scheduled task create failed: $LASTEXITCODE" }
& schtasks.exe /Run /TN OpsPlatformAgent | Out-Null
if ($LASTEXITCODE -ne 0) { throw "scheduled task start failed: $LASTEXITCODE" }

Write-Output 'Ops Platform Agent ${AGENT_VERSION} installed. HostId=${options.hostId}; ApiBaseUrl=${apiBaseUrl}'
`
  return { filename, content }
}

async function installWindowsAgent(input: RemoteConnectionInput, options: AgentInstallOptions) {
  const base = 'C:/ProgramData/OpsPlatformAgent'
  const info = JSON.stringify({ version: AGENT_VERSION, hostIp: input.host, hostId: options.hostId, installedBy: 'ops-platform' })
  const config = JSON.stringify({ hostId: options.hostId, agentVersion: AGENT_VERSION, agentToken: options.agentToken, apiBaseUrl: options.apiBaseUrl.replace(/\/$/, ''), intervalSeconds: options.intervalSeconds })
  const script = windowsAgentScript(input.host, options)
  const uploads = [
    await uploadWinrmFile(input, `${base}/agent-info.json`, Buffer.from(info, 'utf8')),
    await uploadWinrmFile(input, `${base}/agent-config.json`, Buffer.from(config, 'utf8')),
    await uploadWinrmFile(input, `${base}/ops-platform-agent.ps1`, Buffer.from(`﻿${script}`, 'utf8')),
  ]
  const failedUpload = uploads.find((result) => !result.success)
  if (failedUpload) return failedUpload

  return runWinrmCommand(input, `
    $base = ${psSingle(base)}
    $scriptPath = Join-Path $base 'ops-platform-agent.ps1'
    $configPath = Join-Path $base 'agent-config.json'
    cmd.exe /c "schtasks.exe /End /TN OpsPlatformAgent >nul 2>nul" | Out-Null
    try {
      $agentProcesses = @(Get-WmiObject -Class Win32_Process -Filter "name = 'powershell.exe'" -ErrorAction SilentlyContinue)
      foreach ($process in $agentProcesses) {
        if (([string]$process.CommandLine) -like '*OpsPlatformAgent*') { $process.Terminate() | Out-Null }
      }
    } catch {}
    Start-Sleep -Seconds 2
    if (!(Test-Path -LiteralPath $scriptPath)) { throw 'Agent 脚本文件未写入' }
    if (!(Test-Path -LiteralPath $configPath)) { throw 'Agent 配置文件未写入' }
    $configText = [System.IO.File]::ReadAllText($configPath)
    if ($configText -notlike '*${options.hostId}*') { throw 'Agent 配置主机 ID 校验失败' }
    if ($configText -notlike '*${options.agentToken.slice(0, 12)}*') { throw 'Agent 配置 Token 校验失败' }
    icacls $base /inheritance:r /grant 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' | Out-Null
    $taskAction = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" once'
    $intervalMinutes = [Math]::Max(1, [Math]::Ceiling([double]${options.intervalSeconds} / 60))
    cmd.exe /c "schtasks.exe /Delete /TN OpsPlatformAgent /F >nul 2>nul" | Out-Null
    & schtasks.exe /Create /TN OpsPlatformAgent /SC MINUTE /MO $intervalMinutes /RU SYSTEM /RL HIGHEST /TR $taskAction /F | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "scheduled task create failed: $LASTEXITCODE" }
    & schtasks.exe /Run /TN OpsPlatformAgent | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "scheduled task start failed: $LASTEXITCODE" }
    Write-Output 'Ops Platform Agent ${AGENT_VERSION} installed via ops-platform-agent.ps1'
  `)
}

export async function installRemoteAgent(input: RemoteConnectionInput, options?: AgentInstallOptions) {
  if (!options) return toOperationResult({ success: false, stdout: '', stderr: '缺少 Agent 安装配置', summary: '缺少 Agent 安装配置' })
  const result = input.os === 'Windows'
    ? await installWindowsAgent(input, options)
    : await runSshCommand(input, linuxInstallCommand(input.host, options))
  return toOperationResult({ ...result, summary: result.success ? 'Agent 安装成功' : result.summary })
}

function windowsBackendDiagnosticCommand(baseUrls: string[]) {
  const urls = baseUrls.map((url) => psSingle(url)).join(', ')
  return `
    foreach ($baseUrl in @(${urls})) {
      $healthUrl = $baseUrl.TrimEnd('/') + '/api/health'
      $reachable = 'false'
      $httpCode = 0
      $exitCode = 0
      $message = ''
      try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $healthUrl -TimeoutSec 6
        $httpCode = [int]$response.StatusCode
        $message = ($response.Content -replace "``r|``n", ' ')
        if ($httpCode -eq 200) { $reachable = 'true' }
      } catch {
        $exitCode = 1
        $message = $_.Exception.Message
        if ($_.Exception.Response) { $httpCode = [int]$_.Exception.Response.StatusCode }
      }
      if ($message.Length -gt 240) { $message = $message.Substring(0, 240) }
      Write-Output "$baseUrl``t$reachable``t$httpCode``t$exitCode``t$message"
    }
  `
}

export async function diagnoseRemoteAgentBackends(input: RemoteConnectionInput, baseUrls: string[]) {
  const result = input.os === 'Windows'
    ? await runWinrmCommand(input, windowsBackendDiagnosticCommand(baseUrls))
    : await runSshCommand(input, backendDiagnosticCommand(baseUrls))
  const candidates = result.success ? parseDiagnosticOutput(result.stdout) : []
  return { ...result, candidates, summary: result.success ? 'Agent 回连诊断完成' : result.summary }
}

export async function repairRemoteAgentBackendRoutes(input: RemoteConnectionInput, baseUrls: string[]) {
  return runSshCommand(input, backendRouteRepairCommand(baseUrls))
}

export async function collectRemoteMetrics(input: RemoteConnectionInput) {
  const result = input.os === 'Windows'
    ? await runWinrmCommand(input, windowsMetricsCommand)
    : await runSshCommand(input, linuxMetricsCommand)
  return parseMetricsOutput(result)
}

export async function restartRemoteAgent(input: RemoteConnectionInput) {
  const result = input.os === 'Windows'
    ? await runWinrmCommand(input, windowsRestartScript)
    : await runSshCommand(input, linuxRestartCommand)
  return toOperationResult({ ...result, summary: result.success ? 'Agent 重启成功' : result.summary })
}
