import { http } from './http'
import type { InspectionScheduleInput } from '../types/operationsAssurance'
import type { ConfigBaseline, ConfigBaselineCheck, ConfigBaselineInput, InspectionRun, InspectionTemplate, NetworkProbeHistory, NetworkProbeInput, NetworkProbeRule } from '../types/operationsAssurance'

export async function listInspectionTemplates() { return (await http.get<{ data: InspectionTemplate[] }>('/inspections/templates')).data.data }
export async function updateInspectionSchedule(id: string, input: InspectionScheduleInput) { await http.put(`/inspections/templates/${id}/schedule`, input) }
export async function listInspectionRuns() { return (await http.get<{ data: InspectionRun[] }>('/inspections/runs')).data.data }
export async function runInspection(templateId: string) { return (await http.post<{ data: InspectionRun }>('/inspections/runs', { templateId })).data.data }

export async function listConfigBaselines() { return (await http.get<{ data: ConfigBaseline[] }>('/config-baselines')).data.data }
export async function listConfigBaselineChecks(baselineId?: string) { return (await http.get<{ data: ConfigBaselineCheck[] }>('/config-baselines/checks', { params: { baselineId } })).data.data }
export async function createConfigBaseline(input: ConfigBaselineInput) { return (await http.post<{ data: ConfigBaseline[] }>('/config-baselines', input)).data.data }
export async function updateConfigBaseline(id: string, input: ConfigBaselineInput) { return (await http.put<{ data: ConfigBaseline }>(`/config-baselines/${id}`, input)).data.data }
export async function deleteConfigBaseline(id: string) { await http.delete(`/config-baselines/${id}`) }
export async function checkConfigBaseline(id: string) { return (await http.post<{ data: ConfigBaselineCheck }>(`/config-baselines/${id}/check`)).data.data }

export async function listNetworkProbeRules() { return (await http.get<{ data: NetworkProbeRule[] }>('/network-probes')).data.data }
export async function listNetworkProbeHistories(ruleId?: string) { return (await http.get<{ data: NetworkProbeHistory[] }>('/network-probes/histories', { params: { ruleId } })).data.data }
export async function createNetworkProbeRule(input: NetworkProbeInput) { return (await http.post<{ data: NetworkProbeRule }>('/network-probes', input)).data.data }
export async function updateNetworkProbeRule(id: string, input: NetworkProbeInput) { return (await http.put<{ data: NetworkProbeRule }>(`/network-probes/${id}`, input)).data.data }
export async function deleteNetworkProbeRule(id: string) { await http.delete(`/network-probes/${id}`) }
export async function evaluateNetworkProbeRule(id: string) { return (await http.post(`/network-probes/${id}/evaluate`)).data }
