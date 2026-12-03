export type ProtectionSignalKey = 'firewall' | 'antivirus' | 'backup' | 'baseline'
export type ProtectionSignalState = 'unconfigured' | 'pending' | 'healthy' | 'warning' | 'error' | 'stale'
export type ProtectionHostState = 'offline' | 'attention' | 'partial' | 'covered' | 'unconfigured'
export type ProtectionConfig = Record<'firewall' | 'antivirus' | 'backup', boolean>

export interface ProtectionSignal {
  key: ProtectionSignalKey
  label: string
  state: ProtectionSignalState
  summary: string
  lastObservedAt?: string
  source?: string
  details?: string[]
}

export interface ProtectionHost {
  hostId: string
  hostname: string
  ip: string
  os: string
  group: string
  hostStatus: string
  agentStatus: string
  maintenanceActive: boolean
  state: ProtectionHostState
  signals: ProtectionSignal[]
  config: ProtectionConfig
}
