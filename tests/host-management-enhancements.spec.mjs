import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const serverData = await readFile(new URL('../server/data/hosts.ts', import.meta.url), 'utf8')
const serverRoutes = await readFile(new URL('../server/routes/hosts.ts', import.meta.url), 'utf8')
const serverTypes = await readFile(new URL('../server/types/host.ts', import.meta.url), 'utf8')
const clientTypes = await readFile(new URL('../src/types/host.ts', import.meta.url), 'utf8')
const hostApi = await readFile(new URL('../src/api/hosts.ts', import.meta.url), 'utf8')
const hostStore = await readFile(new URL('../src/stores/hostStore.ts', import.meta.url), 'utf8')
const hostsPage = await readFile(new URL('../src/pages/Hosts.tsx', import.meta.url), 'utf8')
const addHostModal = await readFile(new URL('../src/components/AddHostModal.tsx', import.meta.url), 'utf8')
const editHostModal = await readFile(new URL('../src/components/hosts/EditHostModal.tsx', import.meta.url), 'utf8')
const editableTags = await readFile(new URL('../src/components/hosts/EditableTagsInput.tsx', import.meta.url), 'utf8')

assert.match(serverTypes, /interface HostFilters[\s\S]*agentVersion\?: string/, 'server host filters should accept an Agent version')
assert.match(clientTypes, /interface HostFilters[\s\S]*agentVersion\?: string/, 'client host filters should accept an Agent version')
assert.match(serverRoutes, /hostFiltersSchema[\s\S]*agentVersion: z\.string\(\)\.optional\(\)/, 'hosts route should validate the Agent version filter')
assert.match(serverData, /agentVersion: filters\.agentVersion/, 'host query should filter by exact Agent version')
assert.match(serverData, /select: \{ group: true, tags: true, agentVersion: true \}/, 'host options should load available Agent versions')
assert.match(hostApi, /agentVersions: string\[\]/, 'host options API should expose Agent versions')
assert.match(hostsPage, /name="agentVersion"[\s\S]*placeholder="Agent 版本"/, 'host list should render the Agent version filter')

assert.match(editableTags, /mode="tags"/, 'editable tags input should preserve free-form tag entry')
assert.match(editableTags, /title="点击编辑标签"/, 'selected tags should expose inline editing')
assert.match(editableTags, /Array\.from\(new Set/, 'edited tags should be normalized and deduplicated')
assert.match(addHostModal, /<EditableTagsInput options=\{tags\}/, 'add host modal should use editable tags')
assert.match(editHostModal, /<EditableTagsInput options=\{tags\}/, 'edit host modal should use editable tags')

assert.match(hostsPage, /rowSelection=\{\{ selectedRowKeys, onChange: setSelectedRowKeys \}\}/, 'host table should support explicit multi-selection')
assert.match(hostsPage, /batchSetMaintenance/, 'host list should support batch maintenance')
assert.match(hostsPage, /batchUpdateTags/, 'host list should support batch tag updates')
assert.match(hostStore, /Promise\.allSettled/, 'batch host actions should retain partial-success results')
assert.match(hostStore, /failed: Array<\{ hostId: string; message: string \}>|BatchHostActionResult/, 'batch host actions should report failed hosts')
assert.doesNotMatch(hostsPage, /batchDeleteHosts|batchRestartAgent|AgentCredentialModal|批量删除/, 'safe batch toolbar should not add deletion or credential-based Agent restart')

console.log('host-management-enhancements-ok')
