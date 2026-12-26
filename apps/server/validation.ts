import { Ajv, type ValidateFunction } from 'ajv'
import { isDeepStrictEqual } from 'node:util'
import addFormats from 'ajv-formats'
import { COLUMNS, defaults, intersects, MAX_ROWS, MAX_WIDGETS, active, sameSize, sameSlot } from '@pc/protocol'
import type { Field, Instance, JobEvent, SearchItem, Manifest, Options, PluginInfo } from '@pc/protocol'
import vaultSchema from '../../packages/protocol/vault.schema.json' with { type: 'json' }
import type { AccessUpdate, VaultUpdate } from '@pc/protocol'
import accessSchema from '../../packages/protocol/access.schema.json' with { type: 'json' }
import schema from '../../packages/protocol/manifest.schema.json' with { type: 'json' }
import { ensure, messageOf } from './errors.ts'
import { checkNetwork } from './network.ts'
import { filePath } from './private-store.ts'
import type { ReminderChange } from '@pc/protocol'

const ajv = new Ajv({ ownProperties: true, strict: true })
addFormats(ajv)
export const validVault = ajv.compile<VaultUpdate>(vaultSchema)
export const validAccess = ajv.compile<AccessUpdate>(accessSchema)
const validateManifest = ajv.compile<Manifest>(schema)
export const validateEvents = ajv.compile<JobEvent[]>({
  type: 'array', maxItems: 32,
  items: {
    type: 'object', additionalProperties: false, required: ['type', 'title'],
    properties: {
      type: schema.definitions.id, page:schema.definitions.id, title: { type: 'string', minLength: 1, maxLength: 200 },
      body: { type: 'string', maxLength: 512 }, ref: { type: 'string', maxLength: 128 }
    }
  }
})
const validDate=ajv.compile({type:'string',format:'date-time'})
export function validTarget(m:Manifest,event:JobEvent) {
  return !event.page || m.contributes.pages?.some(p=>p.id===event.page)
}
export function checkReminders(m:Manifest,changes:unknown,snapshot=false):asserts changes is ReminderChange[] {
  ensure(Array.isArray(changes) && changes.length<=(snapshot?256:32) &&
    (!changes.length || m.permissions.includes('reminders')),'提醒超限或未授权')
  for (const entry of changes) {
    ensure(entry && typeof entry==='object' && typeof entry.id==='string' && /^[\w.-]{1,100}$/.test(entry.id),'提醒编号无效')
    if (!snapshot && entry.at===null && Object.keys(entry).length===2) continue
    ensure(Object.keys(entry).length===3 && validDate(entry.at) && Number.isFinite(Date.parse(entry.at)) &&
      validateEvents([entry.event]) && validTarget(m,entry.event),'提醒时间、内容或目标页面无效')
  }
  if (snapshot) ensure(new Set(changes.map(r=>r.id)).size===changes.length,'提醒编号重复')
}
export const validSearch = ajv.compile<SearchItem[]>({
  type:'array', maxItems:51, items:{
    type:'object', additionalProperties:false, required:['ref','title'],
    properties:{
      ref:{type:'string',minLength:1,maxLength:256,pattern:'\\S'},
      title:{type:'string',minLength:1,maxLength:200,pattern:'\\S'},
      detail:{type:'string',maxLength:512}
    }
  }
})
const adjustment = {
  hidden: { type: 'boolean' }, collapsed: { type: 'boolean' },
  rows: { type: 'integer', minimum: 2, maximum: 48 }
}
const validateInstances = ajv.compile<Instance[]>({
  type: 'array', maxItems: MAX_WIDGETS,
  items: {
    type: 'object', additionalProperties: false,
    properties: {
      id: { type: 'string', format: 'uuid' },
      stackId: { type: 'string', format: 'uuid' },
      responsive: {
        type: 'object', additionalProperties: false,
        properties: {
          compact: { type: 'object', additionalProperties: false, properties: adjustment },
          medium: { type: 'object', additionalProperties: false, properties: { ...adjustment, full: { type: 'boolean' } } }
        }
      },
      compactOrder: { type: 'integer', minimum: 0, maximum: MAX_WIDGETS - 1 },
      pluginId: schema.properties.id,
      type: schema.definitions.id,
      title: { type: 'string', minLength: 1, maxLength: 40, pattern: '\\S' },
      config: { type: 'object' },
      x: { type: 'integer', minimum: 0 }, y: { type: 'integer', minimum: 0 },
      w: { type: 'integer', minimum: 1 }, h: { type: 'integer', minimum: 2 }
    },
    required: ['id', 'pluginId', 'type', 'config', 'x', 'y', 'w', 'h']
  }
})

function details(check: ValidateFunction) {
  return ajv.errorsText(check.errors, { dataVar: '' }).trim()
}

function unique(items: { id: string }[], name: string) {
  ensure(new Set(items.map(item => item.id)).size === items.length, name + ' 中有重复 ID')
  ensure(!items.some(item => item.id === 'constructor' || item.id === 'prototype'), name + ' 中包含保留字段')
}

function checkFields(fields: Field[] = []) {
  unique(fields, '设置')
  for (const field of fields) {
    if (field.type !== 'choice') continue
    const values = new Set(field.choices.map(option => option.value))
    ensure(values.size === field.choices.length && values.has(field.default), field.id + ' 的选项有重复或默认值无效')
  }
}

export function validateOptions(fields: Field[] = [], options: unknown): asserts options is Options {
  ensure(options && typeof options === 'object' && !Array.isArray(options), '配置须为对象')
  ensure(Object.keys(options).length === fields.length, '配置字段与定义不符')
  for (const field of fields) {
    const value = (options as Options)[field.id]
    ensure(Object.hasOwn(options, field.id) && (field.type === 'toggle' ? typeof value === 'boolean' :
      typeof value === 'string' && (field.type === 'text' ? value.length <= 512 :
        field.choices.some(choice => choice.value === value))), '无效配置项 ' + field.id)
  }
}

export interface Checks {
  input: ValidateFunction
  output: ValidateFunction
}

export function parseManifest(raw: unknown) {
  ensure(validateManifest(raw), '插件清单不符合规范 ' + details(validateManifest))
  const { pages = [], widgets = [], settings = [], resources = [], actions = [] } = raw.contributes
  checkNetwork(raw)
  for(const a of actions) if(a.networkReadOnly) ensure(raw.network && a.risk==='external','只读联网查询必须声明 network 并使用 external 风险')
  unique(raw.network?.secrets ?? [],'凭据')
  ensure(pages.length + widgets.length + settings.length + resources.length + actions.length + (raw.contributes.jobs?.length ?? 0), '插件未提供任何功能')
  for (const [name, entries] of Object.entries(raw.contributes)) unique(entries, name)
  checkFields(settings)
  for (const service of raw.contributes.services??[]) {
    ensure(!!service.resource!==!!service.file,'服务须指定一项资源或文件')
    if (service.resource) ensure(resources.some(r=>r.id===service.resource),'服务引用了未声明的资源')
    if (service.file) {
      filePath(service.file)
      ensure(raw.permissions.includes('files') && !service.file.startsWith('cache/'),'文件服务需要 files 权限且不能共享缓存')
    }
  }
  for (const entry of raw.contributes.imports??[]) ensure(entry.plugin!==raw.id,'不能引用自己的服务')
  const checks = new Map<string, Checks>()
  // Each manifest gets its own schema namespace. Plugins cannot replace another plugin's schema.
  const compiler = new Ajv({ ownProperties: true, strict: true, addUsedSchema: false })
  addFormats(compiler)
  for (const [kind, definitions] of [['resources', resources], ['actions', actions]] as const) {
    for (const def of definitions) {
      try {
        const input = compiler.compile(def.inputSchema)
        const output = compiler.compile(def.outputSchema)
        ensure(!('$async' in input || '$async' in output), '不能使用异步 Schema')
        if (def.example) ensure(input(def.example), '示例输入无效 ' + details(input))
        checks.set(kind + '/' + def.id, { input, output })
      } catch (error) {
        ensure(false, def.id + ' 的 Schema 不可用 ' + messageOf(error))
      }
    }
  }
  ensure(!raw.contributes.events?.length || actions.length || raw.contributes.jobs?.length,'事件源需要操作或后台任务')
  for (const source of raw.contributes.search ?? []) {
    ensure(pages.some(p=>p.id === source.page),source.id+' 引用了未声明的搜索目标页面')
  }
  for (const command of raw.contributes.commands ?? []) {
    const action = actions.find(a=>a.id===command.action)
    ensure(action,command.id+' 引用了未声明的操作')
    ensure(!command.automatable || action.risk==='write','自动化只支持本地写入操作')
    const fields = command.fields ?? []
    unique(fields,'快捷操作参数')
    const {properties,required} = action.inputSchema
    for (const field of fields) {
      const prop = properties && typeof properties==='object' && !Array.isArray(properties) && Object.hasOwn(properties,field.id) && properties[field.id]
      ensure(prop && typeof prop==='object' && !Array.isArray(prop) && typeof prop.type==='string' && ['string','boolean','integer','number'].includes(prop.type)
        && (!field.multiline || prop.type==='string'),field.id+' 不是可用的快捷操作参数')
    }
    if (Array.isArray(required)) ensure(required.every(name=>fields.some(f=>f.id===name)),command.id+' 缺少必填参数')
    if (!fields.length) ensure(checks.get('actions/'+action.id)!.input({}),command.id+' 无法使用空参数调用')
  }
  for (const widget of widgets) {
    ensure(widget.size.every((n, i) => n >= widget.minSize[i]), widget.id + ' 的尺寸小于最小尺寸')
    checkFields(widget.config)
  }
  for (const view of [...widgets, ...pages]) {
    if (view.resource) {
      const check = checks.get('resources/' + view.resource)
      ensure(check, view.id + ' 引用了未声明的资源')
      ensure(check.input(defaults('config' in view ? (view as typeof widgets[number]).config : [])), view.id + ' 的默认配置与资源输入不兼容')
    }
  }
  return { manifest: raw, checks }
}

export function validateWidgets(raw: unknown, current: Instance[], plugins: PluginInfo[]): asserts raw is Instance[] {
  ensure(validateInstances(raw), '磁贴格式无效 ' + details(validateInstances))
  unique(raw, '布局')
  // A legacy layout writer may omit the new overrides. Send {} to explicitly clear them.
  for (const item of raw) {
    const saved = current.find(entry => entry.id === item.id)?.responsive
    if (saved && !item.responsive) item.responsive = saved
  }
  for (const [i, item] of raw.entries()) {
    ensure(item.x + item.w <= COLUMNS && item.y + item.h <= MAX_ROWS, '磁贴超出布局边界')
    if (item.stackId) ensure(raw.some(other => other !== item && sameSlot(item, other)), '叠放组至少需要两张磁贴')
    for (const other of raw.slice(0, i)) {
      if (sameSlot(item, other)) {
        ensure(sameSize(item, other) && item.x === other.x && item.y === other.y &&
          item.compactOrder === other.compactOrder && isDeepStrictEqual(item.responsive ?? {}, other.responsive ?? {}),
          '同组磁贴的位置、尺寸和自适应布局必须一致')
      } else ensure(!intersects(item, other), '未叠放的磁贴不能重叠')
    }
    const old = current.find(entry => entry.id === item.id)
    ensure(!old || (old.pluginId === item.pluginId && old.type === item.type), '不能更改实例所属插件或类型')
    const plugin = plugins.find(p => p.manifest.id === item.pluginId)
    const widget = plugin?.manifest.contributes.widgets?.find(w => w.id === item.type)
    if (widget) ensure(item.w >= widget.minSize[0] && item.h >= widget.minSize[1], '磁贴小于最小尺寸')
    if (active(plugin) && widget) {
      validateOptions(widget.config, item.config)
    } else {
      ensure(old && isDeepStrictEqual(old.config, item.config), '无法为未启用的插件创建或配置磁贴')
    }
  }
}

export function validatePayload(check: ValidateFunction, data: unknown, output = false) {
  ensure(check(data), (output ? '插件返回值' : '输入参数') + '不符合规范 ' + details(check),
    output ? 502 : 400, output ? 'INVALID_OUTPUT' : 'INVALID_INPUT')
}
