import { savedRulesSchema } from './automation.ts'
import type { AutomationRule, Reminder } from '@pc/protocol'
import { checkReminders } from './validation.ts'
import { createHash } from 'node:crypto'
import { Ajv } from 'ajv'
import addFormats from 'ajv-formats'
import type { BackupPreview, Dashboard, Data, MigrationState, Notification, Options, PluginInfo } from '@pc/protocol'
import { AppError, ensure } from './errors.ts'
import { maxModule, validateAssets, type Bundle } from './packages.ts'
import { checkItems, type Item } from './private-store.ts'
import { parseManifest, validateEvents, validateOptions, validateWidgets } from './validation.ts'
import schema from '../../packages/protocol/manifest.schema.json' with { type: 'json' }

export interface Previous extends MigrationState { bundle: Bundle; createdAt: string; items?:Item[]; reminders?:Reminder[] }
export interface SavedPlugin {
  reminders?:Reminder[]
  items?:Item[]
  id: string
  revision: number
  dataVersion: number
  enabled: boolean
  settings: Options
  data: Data
  bundle: Bundle | null
  previous: Previous | null
}
export interface Archive {
  rules?:AutomationRule[]
  createdAt: string
  plugins: SavedPlugin[]
  dashboards: Dashboard[]
  events: Notification[]
}
export const maxBackup = 128 * 1024 * 1024
const header = 'PersonalCenter/1 '
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const ajv = new Ajv({ ownProperties:true, strict:true })
addFormats(ajv)
const object = (properties: Record<string,unknown>) => ({
  type:'object', properties, additionalProperties:false, required:Object.keys(properties)
})
const list = (items: object) => ({ type:'array', items })
const options = { type:'object', additionalProperties:{anyOf:[{type:'string'},{type:'boolean'}]} }
const revision = { type:'integer', minimum:0, maximum:Number.MAX_SAFE_INTEGER-1 }
const date = { type:'string', format:'date-time' }
const uuid = { type:'string', format:'uuid' }
function optional(required:Record<string,unknown>,extra:Record<string,unknown>) {
  return {...object(required),properties:{...required,...extra}}
}
const privateItems={items:{type:'array',maxItems:50000,items:{type:'object'}},reminders:{type:'array',maxItems:256,items:{type:'object'}}}
const bundle = optional({
  manifest:{type:'object'}, digest:{type:'string',pattern:'^[a-f0-9]{64}$'},
  frontend:{type:'string'}, backend:{type:'string'}
},{assets:{type:'object',maxProperties:256,additionalProperties:{type:'string'}}})
const migration = {
  data:{type:'object'}, settings:options,
  widgets:list(object({id:uuid,type:schema.definitions.id,config:options}))
}
const validMigration = ajv.compile<MigrationState>(object(migration))
const baseArchive=object({
  createdAt:date,
  dashboards:list(object({ id:{anyOf:[uuid,{const:'home'}]}, name:{type:'string',minLength:1,maxLength:40}, revision, widgets:{type:'array'} })),
  plugins:list(optional({
    id:schema.properties.id, revision, dataVersion:schema.properties.dataVersion, enabled:{type:'boolean'},
    settings:options, data:{type:'object'}, bundle:{anyOf:[bundle,{type:'null'}]},
    previous:{anyOf:[optional({...migration,createdAt:date,bundle},privateItems),{type:'null'}]}
  },privateItems)),
  events:{type:'array',maxItems:500}
})
const valid=ajv.compile<Archive>({...baseArchive,properties:{...baseArchive.properties,rules:savedRulesSchema}})

function checkData(data: Data) {
  ensure(Buffer.byteLength(JSON.stringify(data)) <= 8 * 1024 * 1024, '插件数据超过 8 MiB')
}

export function checkMigration(value: unknown, original: MigrationState): asserts value is MigrationState {
  ensure(validMigration(value), '迁移结果必须包含 data、settings 和 widgets')
  checkData(value.data)
  const ids = new Map(value.widgets.map(w => [w.id,w.type]))
  ensure(ids.size === original.widgets.length && value.widgets.length === ids.size &&
    original.widgets.every(w => ids.get(w.id) === w.type), '迁移不能增删磁贴或变更实例 ID 和类型')
}

function checkBundle(id: string, pack: Bundle, settings: Options, data: Data) {
  const {manifest:m,frontend,backend} = pack
  parseManifest(m)
  ensure(m.id === id && Buffer.byteLength(frontend) <= maxModule && Buffer.byteLength(backend) <= maxModule, '备份插件 ID 或大小异常')
  validateAssets(pack)
  const c = m.contributes
  ensure(frontend.trim() || !(c.pages?.length || c.widgets?.length), '备份缺少前端入口')
  ensure(backend.trim() || !(c.actions?.length || c.search?.length || c.resources?.length || c.jobs?.length || (m.dataVersion ?? 1)>1), '备份缺少后端入口')
  ensure(m.permissions.includes('storage') || !Object.keys(data).length, '有数据的插件须保留 storage 权限')
  validateOptions(c.settings,settings)
}

export function encodeBackup(archive: Archive) {
  const content = Buffer.from(JSON.stringify(archive))
  const bytes = Buffer.concat([Buffer.from(header + hash(content) + '\n'),content])
  ensure(bytes.length <= maxBackup, '备份超过 128 MiB，请停服备份数据目录',413,'BACKUP_SIZE')
  return bytes
}

// No module import, worker startup or write during preview.
export function decodeBackup(bytes: Buffer, version: string) {
  ensure(Buffer.isBuffer(bytes) && bytes.length <= maxBackup, '请选择有效的备份文件')
  const offset = header.length + 65
  const content = bytes.subarray(offset)
  const digest = hash(content)
  ensure(bytes.subarray(0,offset).equals(Buffer.from(header+digest+'\n')), '备份版本不支持或校验失败')
  let archive: unknown
  try { archive = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(content)) }
  catch { throw new AppError(400,'BAD_BACKUP','备份内容无法解析') }
  ensure(valid(archive), '备份格式无效 ' + ajv.errorsText(valid.errors))
  const { dashboards, plugins, events, createdAt } = archive
  const distinct = (values: string[]) => new Set(values).size === values.length
  ensure(distinct(plugins.map(p=>p.id)), '备份含重复插件')
  ensure(distinct((archive.rules??[]).map(r=>r.id)),'备份含重复规则')
  const infos: PluginInfo[] = []
  for (const p of plugins) {
    checkItems(p.items)
    checkData(p.data)
    ensure(p.bundle || !p.previous, '已卸载插件不能保留回滚代码')
    if (!p.bundle) {ensure(!p.reminders?.length,'已卸载插件不能保留提醒');continue}
    checkBundle(p.id,p.bundle,p.settings,p.data)
    checkReminders(p.bundle.manifest,p.reminders??[],true)
    const {manifest,digest} = p.bundle
    ensure(p.dataVersion === (manifest.dataVersion ?? 1), '插件数据版本不匹配')
    infos.push({manifest,digest,settings:p.settings,revision:p.revision,enabled:p.enabled})
    if (p.previous) {
      const old = p.previous
      checkItems(old.items)
      checkData(old.data)
      checkBundle(p.id,old.bundle,old.settings,old.data)
      checkReminders(old.bundle.manifest,old.reminders??[],true)
      ensure(distinct(old.widgets.map(w=>w.id)), '回滚点含重复磁贴')
      for (const w of old.widgets) {
        const type = old.bundle.manifest.contributes.widgets?.find(t=>t.id===w.type)
        ensure(type, '回滚点缺少磁贴类型')
        validateOptions(type.config,w.config)
      }
    }
  }
  ensure(dashboards.some(b=>b.id==='home') && distinct(dashboards.map(b=>b.id)) &&
    distinct(dashboards.map(b=>b.name)) && dashboards.every(b=>b.name.trim() && b.name === b.name.trim()), '备份主页缺失或重复')
  const schemas = infos.map(p=>({...p,enabled:true}))
  for (const {widgets} of dashboards) {
    validateWidgets(widgets,widgets,schemas)
    for (const w of widgets) {
      const plugin = infos.find(p=>p.manifest.id===w.pluginId)
      ensure(!plugin || plugin.manifest.contributes.widgets?.some(t=>t.id===w.type), '备份缺少磁贴类型')
    }
  }
  const ids = dashboards.flatMap(b=>b.widgets.map(w=>w.id))
  ensure(distinct(ids), '备份含重复磁贴')
  let last = Infinity
  for (const e of events) {
    ensure(e && typeof e === 'object','事件格式无效')
    const { id,pluginId,jobId,createdAt,read,...payload } = e
    ensure(Number.isSafeInteger(id) && id>0 && id<last && typeof read === 'boolean' &&
      typeof createdAt === 'string' && Number.isFinite(Date.parse(createdAt)) &&
      typeof pluginId === 'string' && typeof jobId === 'string' && validateEvents([payload]), '事件格式无效')
    last = id
  }
  const preview: BackupPreview = { digest,version,createdAt,widgets:ids.length,events:events.length,automations:archive.rules?.length??0,
    dashboards:dashboards.map(b=>b.name), retained:plugins.length-infos.length,
    plugins:infos.map(({manifest:{id,name,version,permissions,network},enabled})=>({id,name,version,permissions,network,enabled})) }
  return {archive,preview}
}
