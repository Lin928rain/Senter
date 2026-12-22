// The JSON contract is shared by the host, SDK and Agent client. No Node or DOM dependency.
export const API = '/api/v1'
export const COLUMNS = 24
export const MAX_ROWS = 500
export const MAX_WIDGETS = 100
export const icons = ['blocks', 'sticky-note', 'check', 'chart', 'clock', 'rss', 'folder', 'book', 'terminal', 'globe', 'image', 'music'] as const
export type IconName = (typeof icons)[number]
export type Json = null | string | number | boolean | Json[] | { [key: string]: Json }
export type Data = Record<string, Json>
export type Options = Record<string, string | boolean>
export type Field = { id: string; title: string; description?: string } & (
  | { type: 'choice'; default: string; choices: { value: string; label: string }[] }
  | { type: 'toggle'; default: boolean }
  | { type: 'text'; default: string }
)

export interface Capability {
  id: string
  title: string
  description: string
  inputSchema: Data
  outputSchema: Data
  example?: Data
}
export type AgentMode='read'|'write'|'confirm'
export interface McpConfig {
  mcpServers:{'personal-center':{command:string;args:string[];env:{PC_PORT:string}}}
}
export interface AgentPreview {
  pluginId:string
  kind:'actions'|'commands'
  key:string
  action:string
  title:string
  description:string
  risk:Action['risk']
  input:Data
  digest:string
  version:string
  revision:number
  automations:Pick<AutomationRule,'id'|'name'|'source'|'event'|'target'|'command'>[]
}
export interface Action extends Capability {
  risk: 'write' | 'destructive' | 'external' | 'system'
}
export interface Page {
  id: string
  title: string
  navigation?: boolean
  resource?: string
}
export interface WidgetLayout {
  compactRows?:number
  mediumRows?:number
  preferWidth?:number
}
export interface Widget {
  responsive?:WidgetLayout
  id: string
  title: string
  description: string
  size: [number, number]
  minSize: [number, number]
  config?: Field[]
  resource?: string
}
export interface Job { id: string; title: string; intervalSeconds: number }
export interface JobStatus extends Job {
  pluginId: string
  runs: number
  lastRun?: string
  error?: string
}
export interface JobEvent { type: string; title: string; body?: string; ref?: string }
export interface EventType { id:string; title:string }
export interface RuleSpec {
  name:string
  source:string
  event:string
  contains?:string
  acceptAutomated?:boolean
  target:string
  command:string
  input: Record<string,string|boolean|number>
}
export interface AutomationRule extends RuleSpec {
  id:string
  revision:number
  enabled:boolean
  sourceDigest:string
  targetDigest:string
}
export interface RulePreview {
  ticket:string
  sourceDigest:string
  targetDigest:string
  sample:JobEvent
  input:Data
}
export interface AutomationRun {
  id:number
  ruleId:string
  name:string
  createdAt:string
  status:'pending'|'success'|'failed'|'cancelled'
  reason?:string
}
export interface AutomationState { rules:AutomationRule[]; runs:AutomationRun[] }
export interface Notification extends JobEvent {
  id: number; pluginId: string; jobId: string; createdAt: string; read: boolean
}
export function newerVersion(next: string, current: string) {
  const old = current.split('.')
  for (const [i,n] of next.split('.').entries()) {
    if (n !== old[i]) return n.length === old[i].length ? n > old[i] : n.length > old[i].length
  }
  return false
}

export interface MigrationState {
  data: Data
  settings: Options
  widgets: { id: string; type: string; config: Options }[]
}
export interface MigrationInput extends MigrationState { from: number; to: number }
export interface BackupPreview {
  digest: string
  version: string
  createdAt: string
  dashboards: string[]
  widgets: number
  events: number
  automations: number
  retained: number
  plugins: (Pick<Manifest,'id'|'name'|'version'|'permissions'> & { enabled: boolean })[]
}
export interface PackagePreview {
  manifest: Manifest
  digest: string
  current?: { version: string; revision: number; permissions: Manifest['permissions'] }
  dataVersion?: number
}
export interface SearchSource { id: string; title: string; page: string }
export interface SearchItem { ref: string; title: string; detail?: string }
export interface SearchTarget { ref: string; source: string }
export interface Command {
  automatable?: boolean
  id: string
  title: string
  action: string
  fields?: { id: string; title: string; multiline?: boolean }[]
}
export interface SearchHit {
  kind: 'board' | 'page' | 'settings' | 'widget' | 'event' | 'content' | 'command' | 'host'
  title: string
  detail?: string
  path?: string
  pluginId?: string
  dashboardId?: string
  ref?: string
  source?: string
  risk?: Action['risk']
  digest?: string
}
export interface SearchResponse {
  results: SearchHit[]
  issues: { pluginId: string; source: string; message: string }[]
  more: boolean
}
export interface Manifest {
  dataVersion?: number
  apiVersion: 1
  id: string
  name: string
  description: string
  version: string
  icon: IconName
  permissions: ('storage' | 'network' | 'filesystem' | 'system')[]
  contributes: {
    pages?: Page[]
    widgets?: Widget[]
    settings?: Field[]
    resources?: Capability[]
    actions?: Action[]
    jobs?: Job[]
    events?: EventType[]
    search?: SearchSource[]
    commands?: Command[]
  }
}
export type AgentGrant = 'read' | Action['risk']
export interface PluginAccess {
  revoked: ('storage' | 'system')[]
  agent: AgentGrant[]
}
export type AccessUpdate = PluginAccess & {revision:number}
export function defaultAccess():PluginAccess {
  return {revoked:[],agent:['read','write','destructive','external','system']}
}
export function missingAccess(info:PluginInfo) {
  return info.access?.revoked.some(key=>info.manifest.permissions.includes(key)) ?? false
}
export interface PluginInfo {
  access?: PluginAccess
  rollback?: { version: string; createdAt: string; permissions: Manifest['permissions'] }
  manifest: Manifest
  digest: string
  enabled: boolean
  error?: string
  settings: Options
  revision: number
}
export interface Position { x: number; y: number; w: number; h: number }
export type ScreenLayout = 'compact' | 'medium' | 'wide'
export interface Adjustment { hidden?:boolean; collapsed?:boolean; rows?:number }
export interface Instance extends Position {
  responsive?:{ compact?:Adjustment; medium?:Adjustment & { full?:boolean } }
  id: string
  stackId?: string
  compactOrder?: number
  pluginId: string
  type: string
  title?: string
  config: Options
}
export interface Dashboard {
  id: string
  name: string
  revision: number
  widgets: Instance[]
}
export interface Snapshot {
  recovery?: { createdAt: string; reason: 'restore' | 'rollback' | 'reinstall' }
  notifications?: Notification[]
  standard?: (Pick<Manifest, 'name' | 'description' | 'id' | 'version' | 'icon'> & { digest: string })[]
  version: string
  dashboard: Dashboard
  dashboards: Dashboard[]
  plugins: PluginInfo[]
  example?: Pick<Manifest, 'name' | 'description' | 'id' | 'version' | 'icon'>
}
export const GAP = 12
export const STEP = 52
export function slots(items: Instance[]) {
  return items.filter((a,i) => !a.stackId || items.findIndex(b => sameSlot(a,b)) === i)
}
export function compact(items: Instance[]) {
  return slots(items).sort((a,b) => (a.compactOrder ?? Infinity) - (b.compactOrder ?? Infinity)
    || a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
}

// Pure projection shared by the web shell and the CLI. Never mutate canonical coordinates.
export function layoutFor(items: Instance[], plugins: PluginInfo[], width: number, edit = false, expanded: string[] = []) {
  const mode: ScreenLayout = width < 652 ? 'compact' : width < 1100 ? 'medium' : 'wide'
  const order = mode === 'wide' ? slots(items) : compact(items)
  const pitch = (width + GAP) / COLUMNS
  const half = (width - GAP) / 2
  let top = 0, rowHeight = 0, second = false, total = 0
  function nextRow() {
    top += rowHeight + GAP
    rowHeight = 0
    second = false
  }
  const boxes = order.map(item => {
    const group = items.filter(other => sameSlot(item,other))
    const ids = group.map(a => a.id)
    if (mode === 'wide') {
      const height = item.h * STEP - GAP
      total = Math.max(total, item.y * STEP + height)
      return { ids, x: item.x * pitch, y: item.y * STEP, width: item.w * pitch - GAP, height, hidden: false, collapsed: false }
    }
    const hints = group.map(a => plugins.find(p => p.manifest.id === a.pluginId)?.manifest.contributes.widgets?.find(w => w.id === a.type)?.responsive)
    const override = item.responsive?.[mode]
    const hidden = !!override?.hidden
    const collapsed = !!override?.collapsed && !expanded.includes(item.stackId ?? item.id)
    const rows = override?.rows ?? Math.max(...hints.map(h => (mode === 'compact' ? h?.compactRows : h?.mediumRows) ?? item.h))
    const full = mode === 'compact' || (item.responsive?.medium?.full ??
      (item.w > COLUMNS / 2 || hints.some(h => (h?.preferWidth ?? 0) > half)))
    const height = !edit && collapsed ? 44 : rows * STEP - GAP
    if (!edit && hidden) return { ids, hidden, collapsed, x: 0, y: 0, width: 0, height: 0 }
    if (full && second) nextRow()
    const box = { ids, hidden, collapsed, x: second ? half + GAP : 0, y: top, width: full ? width : half, height }
    rowHeight = Math.max(rowHeight, height)
    total = top + rowHeight
    if (full || second) nextRow()
    else second = true
    return box
  })
  return { mode, width, total, boxes }
}

export function defaults(fields: Field[] = []): Options {
  return Object.fromEntries(fields.map(field => [field.id, field.default]))
}
export function active(plugin?: PluginInfo): plugin is PluginInfo {
  return !!plugin?.enabled && !plugin.error
}
export function intersects(a: Position, b: Position) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}
export function sameSlot(a: Instance, b: Instance) {
  return a.id === b.id || (!!a.stackId && a.stackId === b.stackId)
}
export function sameSize(a: Position, b: Position) {
  return a.w === b.w && a.h === b.h
}
export function firstSpace(widgets: Instance[], size: [number, number]): Position | undefined {
  const [w, h] = size
  for (let y = 0; y <= MAX_ROWS - h; y++) {
    for (let x = 0; x <= COLUMNS - w; x++) {
      const slot = { x, y, w, h }
      if (!widgets.some(item => intersects(item, slot))) return slot
    }
  }
}
