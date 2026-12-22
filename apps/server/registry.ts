import { renderInput,validDraft,type Delivery } from './automation.ts'
import type { AgentPreview, AutomationRule, RulePreview, RuleSpec } from '@pc/protocol'
import { createHash,randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { checkMigration, type Archive, type SavedPlugin } from './backup.ts'
import { active, missingAccess, type AgentGrant, defaults, newerVersion, type MigrationState, type PackagePreview } from '@pc/protocol'
import type { Data, Json, JobStatus, PluginInfo, Snapshot } from '@pc/protocol'
import type { Bundle, inspect } from './packages.ts'
import { type Checks, parseManifest, validAccess, validSearch, validateEvents, validateOptions, validatePayload, validateWidgets } from './validation.ts'
import { AppError, ensure, messageOf } from './errors.ts'
import { Runtime } from './runtime.ts'
import { search, type SearchRequest } from './search.ts'
import { Store } from './store.ts'

interface InvocationOptions {
  confirmRisk?:string
  digest?:string
  delivery?:Delivery
  version?:string
  agent?:boolean
}

interface Installed {
  info: PluginInfo
  bundle: Bundle
  checks: Map<string, Checks>
  runtime?: Runtime
  jobs?: Map<string, { timer?: NodeJS.Timeout; status: JobStatus }>
}

function rollbackInfo(previous: SavedPlugin['previous']) {
  if (!previous) return
  const { version,permissions } = previous.bundle.manifest
  return {version,permissions,createdAt:previous.createdAt}
}

function candidate(bundle: Bundle, p: SavedPlugin): Installed {
  const {manifest,digest} = bundle
  const {enabled,settings,revision,previous} = p
  const info: PluginInfo = {manifest,digest,enabled,settings,revision,rollback:rollbackInfo(previous)}
  return {info,bundle,checks:parseManifest(manifest).checks}
}

export class Registry {
  private restoring = false
  private store: Store
  private installed = new Map<string, Installed>()
  private queues = new Map<string, Promise<void>>()
  private closing = false
  version = randomUUID()

  constructor(dir: string) { this.store = new Store(dir) }

  private changed() { this.version = randomUUID() }

  private async start(plugin: Installed) {
    ensure(!missingAccess(plugin.info),'请先恢复插件所需的权限',403,'PERMISSION_DENIED')
    plugin.runtime = await Runtime.start(plugin.bundle, message => {
      this.unschedule(plugin)
      plugin.info.error = message
      if (this.installed.get(plugin.info.manifest.id) === plugin) this.changed()
    })
  }

  private unschedule(plugin: Installed) {
    for (const job of plugin.jobs?.values() ?? []) clearTimeout(job.timer)
    plugin.jobs = undefined
  }

  private schedule(plugin: Installed) {
    this.unschedule(plugin)
    const { manifest } = plugin.info
    if (this.closing || !active(plugin.info) || !manifest.contributes.jobs?.length) return
    const jobs = plugin.jobs = new Map<string, { timer?: NodeJS.Timeout; status: JobStatus }>()
    for (const spec of manifest.contributes.jobs) {
      const status: JobStatus = { ...spec, pluginId: manifest.id, runs: 0 }
      const job = { status, timer: undefined as NodeJS.Timeout | undefined }
      jobs.set(spec.id, job)
      // Reschedule after completion. Queued work from a previous activation must never run.
      const tick = async () => {
        try {
          await this.serial(manifest.id, async () => {
            if (plugin.jobs !== jobs || this.closing) return
            await this.runJob(plugin, spec.id)
            delete status.error
          })
        } catch (error) { status.error = messageOf(error) }
        if (plugin.jobs !== jobs || this.closing) return
        status.runs++
        status.lastRun = new Date().toISOString()
        job.timer = setTimeout(tick, spec.intervalSeconds * 1000).unref()
      }
      job.timer = setTimeout(tick, 0).unref()
    }
  }

  private async runJob({ runtime, info }: Installed, key: string) {
    const id = info.manifest.id
    const writable = info.manifest.permissions.includes('storage')
    const data = writable ? this.store.data(id) : {}
    const reply = await runtime!.call('jobs', key, {}, { data, settings: info.settings })
    const events: unknown = JSON.parse(reply.output)
    ensure(validateEvents(events), '无效的后台事件')
    const changed = reply.data !== JSON.stringify(data)
    if (!changed && !events.length) return
    if (changed) {
      ensure(writable, '插件未声明 storage 权限')
      const updated = JSON.parse(reply.data!)
      ensure(updated && typeof updated === 'object' && !Array.isArray(updated), '插件存储须为对象')
    }
    const triggers=events.filter(e=>info.manifest.contributes.events?.some(t=>t.id===e.type))
    this.store.commitJob(id, key, events, info.revision, triggers, changed ? reply.data : undefined)
    if(triggers.length) this.dispatch()
    if (changed) info.revision++
    this.changed()
  }

  jobs() {
    return [...this.installed.values()].flatMap(p => Array.from(p.jobs?.values() ?? [], j => j.status))
  }
  events() { return this.store.events() }
  acknowledge(id: number) { this.writable(); this.store.acknowledge(id); this.changed() }

  async load() {
    await Promise.all(this.store.installed().map(async ({ bundle, enabled, settings, revision, previous }) => {
      const { manifest, digest } = bundle
      const info: PluginInfo = { manifest, digest, enabled, settings, revision, access:this.store.access(manifest.id), rollback:rollbackInfo(previous) }
      const plugin: Installed = { info, bundle, checks: new Map() }
      this.installed.set(manifest.id, plugin)
      try {
        plugin.checks = parseManifest(manifest).checks
        if (enabled) { await this.start(plugin); this.schedule(plugin) }
      } catch (error) { info.error = messageOf(error) }
    }))
    this.dispatch()
  }

  // Preserve call order within a plugin, but an unrelated slow plugin must not block the shell.
  private async serial<T>(id: string, run: () => Promise<T> | T): Promise<T> {
    this.writable()
    const before = this.queues.get(id) ?? Promise.resolve()
    const result = before.then(run)
    const tail = result.then(() => {}, () => {})
    this.queues.set(id, tail)
    try { return await result }
    finally { if (this.queues.get(id) === tail) this.queues.delete(id) }
  }

  allows(id:string, grant:AgentGrant='read') {
    const access=this.installed.get(id)?.info.access ?? this.store.access(id)
    return access.agent.includes(grant)
  }

  requireAgent(id:string, grant:AgentGrant='read') {
    ensure(this.allows(id,grant),'该插件未开放所需的 Agent 权限',403,'AGENT_DENIED')
  }

  snapshot(agent=false): Snapshot {
    const dashboards = this.store.dashboards()
    if (agent) for (const board of dashboards) board.widgets=board.widgets.filter(w=>this.allows(w.pluginId))
    return { version: this.version, recovery:this.store.recovery(), dashboards, dashboard: dashboards.find(b => b.id === 'home')!, notifications: this.store.events(true).filter(e=>!agent || this.allows(e.pluginId)),
      plugins: Array.from(this.installed.values(), plugin => plugin.info).filter(p=>!agent || this.allows(p.manifest.id)) }
  }

  get(id: string, enabled = true) {
    const plugin = this.installed.get(id)
    ensure(plugin, '未安装该插件', 404, 'NOT_INSTALLED')
    ensure(!enabled || active(plugin.info), '插件未启用或发生错误', 409, 'INACTIVE')
    return plugin
  }

  inspect(bundle: Bundle): PackagePreview {
    const { manifest, digest } = bundle
    const saved = this.store.saved(manifest.id)
    const current = saved?.bundle?.manifest
    return { manifest, digest, dataVersion:saved?.dataVersion,
      current:current && {version:current.version, revision:saved!.revision, permissions:current.permissions} }
  }

  backup(recovery = false) {
    return recovery ? this.store.recoveryBytes() : this.store.backup()
  }

  private writable() {
    ensure(!this.restoring && !this.closing, '服务正在恢复或关闭，请稍后重试',409,'BUSY')
  }

  private unchanged(version: unknown) {
    ensure(version === this.version, '工作台已更改，请重新预览',409,'CONFLICT')
  }

  async restore(archive: Archive, version: unknown) {
    this.writable()
    this.unchanged(version)
    this.restoring = true
    const ready = new Map<string,Installed>()
    try {
      await Promise.all([...this.queues.values(),this.delivering])
      this.unchanged(version)
      // Keep existing workers live until all replacement workers and the SQL transaction succeed.
      const boards = this.store.dashboards()
      for (const b of archive.dashboards) b.revision = Math.max(b.revision,boards.find(a=>a.id===b.id)?.revision ?? 0)+1
      for (const p of archive.plugins) {
        p.revision = Math.max(p.revision,this.store.saved(p.id)?.revision ?? 0)+1
        if (!p.bundle) continue
        const plugin = candidate(p.bundle,p)
        plugin.info.access=this.store.access(p.id)
        if (missingAccess(plugin.info)) plugin.info.enabled=p.enabled=false
        ready.set(p.id,plugin)
        if (p.enabled) await this.start(plugin)
      }
      this.unchanged(version)
      for (const {info} of ready.values()) ensure(!info.error,info.error ?? '启动失败',422,'PLUGIN_ERROR')
      this.store.restore(archive)
    } catch (error) {
      for (const p of ready.values()) p.runtime?.stop()
      throw error
    } finally { this.restoring = false; setImmediate(()=>this.dispatch()) }
    for (const p of this.installed.values()) { this.unschedule(p); p.runtime?.stop() }
    this.installed = ready
    for (const p of ready.values()) this.schedule(p)
    this.changed()
  }

  async install({ bundle }: Awaited<ReturnType<typeof inspect>>) {
    const id = bundle.manifest.id
    await this.serial(id, async () => {
      ensure(!this.installed.has(id), '已安装同名插件',409,'ALREADY_INSTALLED')
      await this.replace(bundle, this.store.saved(id), 'install')
    })
  }

  async update(bundle: Bundle, revision: number) {
    const id = bundle.manifest.id
    await this.serial(id,async () => {
      const { info } = this.get(id,false)
      ensure(info.revision === revision, '插件已经改变，请重新预览',409,'CONFLICT')
      ensure(newerVersion(bundle.manifest.version,info.manifest.version),'更新包版本必须高于当前版本',409,'NOT_NEWER')
      await this.replace(bundle,this.store.saved(id)!, 'update')
    })
  }

  async rollback(id: string, revision: unknown, version: unknown) {
    await this.serial(id,async () => {
      this.unchanged(version)
      const {info} = this.get(id,false)
      ensure(info.revision === revision, '插件已经改变，请重新预览',409,'CONFLICT')
      const saved = this.store.saved(id)!
      ensure(saved.previous,'没有可用的回滚点',404,'NOT_FOUND')
      await this.replace(saved.previous.bundle,saved,'rollback')
    })
  }

  private async replace(bundle: Bundle, saved: SavedPlugin | undefined, action: 'install'|'update'|'rollback') {
    const {manifest:m} = bundle
    const id = m.id
    const version = this.version
    const rollback = action === 'rollback' ? saved!.previous! : undefined
    const from = saved?.dataVersion ?? 1, to = m.dataVersion ?? 1
    ensure(rollback || to >= from, '不能用较旧的数据格式打开现有数据',409,'DATA_VERSION')
    const boards = this.store.dashboards()
    const widgets = boards.flatMap(b => b.widgets.filter(w=>w.pluginId===id).map(({id,type,config})=>({id,type,config})))
    const initial: MigrationState = {data:saved?.data ?? {},settings:saved?.settings ?? {},widgets}
    const next: SavedPlugin = {
      id,bundle,enabled:action === 'install' || !!saved?.enabled,revision:(saved?.revision ?? 0)+1,dataVersion:to,
      data:rollback?.data ?? initial.data,settings:rollback?.settings ?? initial.settings,
      previous:action === 'update' ? {...initial,bundle:saved!.bundle!,createdAt:new Date().toISOString()} : null
    }
    const plugin = candidate(bundle,next)
    plugin.info.access=this.store.access(id)
    const blocked=missingAccess(plugin.info)
    if (blocked) plugin.info.enabled=next.enabled=false
    try {
      ensure(m.permissions.includes('storage') || !Object.keys(next.data).length, '新版本缺少已有数据所需的 storage 权限')
      if (!blocked) await this.start(plugin)
      else ensure(rollback || to===from,'数据迁移需要先恢复插件权限',403,'PERMISSION_DENIED')
      let configs = rollback?.widgets ?? widgets
      if (saved && !rollback && to > from) {
        ensure(plugin.runtime, '缺少迁移处理器')
        const reply = await plugin.runtime.migrate({...initial,from,to})
        const migrated:unknown = JSON.parse(reply.output)
        checkMigration(migrated,initial)
        ensure(m.permissions.includes('storage') || !Object.keys(migrated.data).length, '迁移写入数据需要 storage 权限')
        next.data = migrated.data
        next.settings = migrated.settings
        configs = migrated.widgets
      }
      // Layout edits can occur while the worker starts. Never publish a migration based on stale inputs.
      if (rollback) this.unchanged(version)
      const latest = this.store.dashboards()
      const current = latest.flatMap(b=>b.widgets.filter(w=>w.pluginId===id).map(({id,type,config})=>({id,type,config})))
      ensure(isDeepStrictEqual(current,widgets), '磁贴已更改，请重新预览',409,'CONFLICT')
      next.settings = {...defaults(m.contributes.settings),...next.settings}
      validateOptions(m.contributes.settings,next.settings)
      plugin.info.settings = next.settings
      const byId = new Map(configs.map(w=>[w.id,w]))
      const changed: typeof latest = []
      const infos = [...this.snapshot().plugins.filter(p=>p.manifest.id!==id),{...plugin.info,enabled:true}]
      for (const b of latest) {
        let dirty = false
        for (const w of b.widgets) {
          if (w.pluginId !== id) continue
          const type = m.contributes.widgets?.find(t=>t.id === w.type)
          ensure(type, '目标版本不支持磁贴「'+w.type+'」，请先移除相关实例',409,'INCOMPATIBLE_WIDGET')
          const entry = byId.get(w.id)
          ensure(!entry || entry.type === w.type,'磁贴类型已变更')
          const config = {...defaults(type.config),...(entry?.config ?? w.config)}
          validateOptions(type.config,config)
          if (!isDeepStrictEqual(w.config,config)) { w.config=config; dirty=true }
        }
        validateWidgets(b.widgets,b.widgets,infos)
        if (dirty) changed.push(b)
      }
      ensure(!plugin.info.error,plugin.info.error ?? '启动失败',422,'PLUGIN_ERROR')
      if (!next.enabled) { plugin.runtime?.stop(); plugin.runtime=undefined }
      this.store.replace(next,changed,rollback ? 'rollback' : action==='install' && saved ? 'reinstall' : undefined)
    } catch (error) {
      plugin.runtime?.stop()
      throw error
    }
    const old = this.installed.get(id)
    if (old) { this.unschedule(old); old.runtime?.stop() }
    this.installed.set(id,plugin)
    this.schedule(plugin)
    this.changed()
  }

  access(id:string) {
    const {info}=this.get(id,false)
    return {revision:info.revision,...info.access!}
  }

  async setAccess(id:string,input:unknown) {
    ensure(validAccess(input),'无效的权限设置')
    await this.serial(id,()=>{
      const plugin=this.get(id,false)
      const {info}=plugin
      const {revision,revoked,agent}=input
      ensure(info.revision===revision,'插件已更改，请重新打开权限设置',409,'CONFLICT')
      ensure(!agent.length || agent.includes('read'),'开放操作前需要允许读取')
      ensure(revoked.every(key=>info.manifest.permissions.includes(key) || info.access!.revoked.includes(key)),
        '只能撤销已声明的权限')
      const access={revoked,agent}
      const enabled=info.enabled && !missingAccess({...info,access})
      this.store.setAccess(id,access,enabled,revision)
      if (!enabled) {
        this.unschedule(plugin)
        plugin.runtime?.stop()
        delete plugin.runtime
        delete info.error
      }
      info.enabled=enabled
      info.access=access
      info.revision++
      this.changed()
    })
  }

  async setEnabled(id: string, enabled: boolean) {
    ensure(typeof enabled === 'boolean', '缺少 enabled')
    await this.serial(id, async () => {
      const plugin = this.get(id, false)
      const info = plugin.info
      if (info.enabled === enabled && !info.error) return
      if (enabled) {
        plugin.checks = parseManifest(info.manifest).checks
        await this.start(plugin)
      }
      try { this.store.setEnabled(id,enabled,info.revision) }
      catch (err) { if (enabled) plugin.runtime?.stop(); throw err }
      if (!enabled) { this.unschedule(plugin); plugin.runtime?.stop() }
      info.enabled = enabled
      delete info.error
      if (enabled) this.schedule(plugin)
      info.revision++
      this.changed()
    })
  }

  async uninstall(id: string) {
    await this.serial(id, () => {
      const plugin = this.get(id, false)
      this.store.uninstall(id,plugin.info.revision)
      this.unschedule(plugin)
      plugin.runtime?.stop()
      this.installed.delete(id)
      this.changed()
    })
  }

  async updateSettings(id: string, settings: unknown, revision: number, agent=false) {
    await this.serial(id, () => {
      const { info } = this.get(id)
      if (agent) this.requireAgent(id,'write')
      validateOptions(info.manifest.contributes.settings, settings)
      ensure(revision === info.revision, '插件数据已改变，请重新打开设置', 409, 'CONFLICT')
      this.store.change(id, 'settings', JSON.stringify(settings), revision)
      info.settings = settings
      info.revision++
      this.changed()
    })
  }

  board(...args: Parameters<Store['changeBoard']>) {
    this.writable()
    this.store.changeBoard(...args)
    this.changed()
  }

  layout(widgets: unknown, revision: number, id = 'home', agent=false) {
    this.writable()
    ensure(Number.isInteger(revision), '缺少布局版本')
    const current = this.snapshot()
    const board = current.dashboards.find(b => b.id === id)
    ensure(board, '主页不存在', 404, 'NOT_FOUND')
    validateWidgets(widgets, board.widgets, current.plugins)
    // A filtered layout cannot safely be submitted as a full replacement.
    if (agent) for (const w of [...board.widgets,...widgets]) this.requireAgent(w.pluginId)
    const ids = new Set(widgets.map(item => item.id))
    ensure(!current.dashboards.some(b => b !== board && b.widgets.some(w => ids.has(w.id))), '磁贴实例已在其他主页使用')
    this.store.saveDashboard(id, widgets, revision)
    this.changed()
  }

  automations(agent=false) {
    const state=this.store.flows.list()
    if (!agent) return state
    const rules=state.rules.filter(r=>this.allows(r.source) && this.allows(r.target))
    const visible=new Set(rules.map(r=>r.id))
    return {rules,runs:state.runs.filter(r=>visible.has(String(r.ruleId)))}
  }

  private checkAgentRule(rule:RuleSpec) {
    this.requireAgent(rule.source,'write')
    this.requireAgent(rule.target,'write')
  }

  private prepare(spec:RuleSpec) {
    ensure(spec.source!==spec.target,'请选择两个不同的插件')
    const source=this.get(spec.source),target=this.get(spec.target)
    const event=source.info.manifest.contributes.events?.find(e=>e.id===spec.event)
    const command=target.info.manifest.contributes.commands?.find(c=>c.id===spec.command)
    ensure(event,'没有找到该事件')
    ensure(command?.automatable && target.info.manifest.contributes.actions?.some(a=>a.id===command.action && a.risk==='write'),
      '目标没有开放该自动化操作',403,'NOT_AUTOMATABLE')
    ensure(Object.keys(spec.input).every(k=>command.fields?.some(f=>f.id===k)),'规则含未声明的参数')
    const sample={type:event.id,title:'示例标题',body:'示例正文',ref:'sample-1'}
    const input=renderInput(spec,sample)
    validatePayload(target.checks.get('actions/'+command.action)!.input,input)
    const sourceDigest=source.info.digest,targetDigest=target.info.digest
    return {sourceDigest,targetDigest,sample,input}
  }

  previewRule(draft:unknown,agent=false):RulePreview {
    ensure(validDraft(draft),'规则格式不正确，请检查名称、触发条件和操作参数')
    if (agent) this.checkAgentRule(draft)
    if (draft.id) {
      const previous=this.store.flows.check(draft.id,draft.revision!)
      if (agent) this.checkAgentRule(previous)
    }
    const preview=this.prepare(draft)
    const ticket=createHash('sha256').update(JSON.stringify([draft,preview])).digest('hex')
    return {...preview,ticket}
  }

  saveRule(draft:unknown,ticket:unknown,agent=false) {
    this.writable()
    ensure(validDraft(draft),'规则格式不正确')
    const preview=this.previewRule(draft,agent)
    ensure(ticket===preview.ticket,'规则或插件已变化，请重新预览',409,'CONFLICT')
    ensure(draft.id || this.store.flows.rules().length<64,'最多保留 64 条规则')
    const rule:AutomationRule={...draft,name:draft.name.trim(),contains:draft.contains?.trim(),
      id:draft.id??randomUUID(),revision:(draft.revision??0)+1,enabled:true,
      sourceDigest:preview.sourceDigest,targetDigest:preview.targetDigest}
    this.store.saveRule(rule)
    this.changed()
    return rule
  }

  changeRule(id:string,revision:number,mode:'pause'|'resume'|'remove',agent=false) {
    this.writable()
    const current=this.store.flows.check(id,revision)
    if (agent) this.checkAgentRule(current)
    if(mode==='resume') {
      const {sourceDigest,targetDigest}=this.prepare(current)
      ensure(current.sourceDigest===sourceDigest && current.targetDigest===targetDigest,
        '插件版本已变更，请编辑规则并重新预览',409,'CONFLICT')
    }
    const rule={...current,enabled:mode==='resume',revision:revision+1}
    this.store.saveRule(rule,mode==='remove')
    this.changed()
    return mode==='remove'?{removed:id}:rule
  }

  private delivering?:Promise<void>
  private dispatch() {
    if(this.closing || this.restoring || this.delivering) return
    const next=this.store.flows.next()
    if(!next) return
    // Do not await a target while holding the source plugin queue.
    this.delivering=this.deliver(next).finally(()=>{
      this.delivering=undefined
      setImmediate(()=>this.dispatch())
    })
  }

  private checkDelivery({rule}:Delivery) {
    const current=this.store.flows.check(rule.id,rule.revision)
    ensure(current.enabled && this.get(rule.source).info.digest===rule.sourceDigest &&
      this.get(rule.target).info.digest===rule.targetDigest,'关联插件已变更',409,'CONFLICT')
    this.prepare(current)
  }

  private async deliver(next:Delivery) {
    const {rule,event}=next
    try {
      await this.invoke(rule.target,'commands',rule.command,renderInput(rule,event),{digest:rule.targetDigest,delivery:next})
    } catch (err) {
      const code=err instanceof AppError ? err.code : ''
      const reason=code==='INVALID_INPUT'?'事件内容不符合目标参数要求':
        ['NOT_INSTALLED','INACTIVE','CONFLICT'].includes(code)?'插件不可用或规则已更改':'目标操作执行失败'
      this.store.flows.finish(next.id,reason)
      this.changed()
    }
  }

  async search(request: SearchRequest, agent=false) {
    const snapshot = this.snapshot(agent)
    const result = await search(snapshot,(!request?.scope || request.scope==='all') ? this.events() : [], request,
      (id,source,query,limit,signal)=>this.serial(id,async ()=>{
        const {info,runtime} = this.get(id)
        if (agent) this.requireAgent(id)
        ensure(!signal.aborted && runtime && snapshot.plugins.includes(info),'搜索已失效')
        const data = info.manifest.permissions.includes('storage') ? this.store.data(id) : {}
        const reply = await runtime.call('search',source,{query,limit},{data,settings:info.settings})
        const items:unknown = JSON.parse(reply.output)
        ensure(validSearch(items) && items.length<=limit && new Set(items.map(i=>i.ref)).size===items.length,'搜索结果不符合规范')
        return items
      }))
    if (agent) result.results=result.results.filter(h=>h.kind!=='command' || this.allows(h.pluginId!,h.risk))
    if (agent) result.issues=result.issues.filter(issue=>this.allows(issue.pluginId))
    result.results = result.results.filter(hit=>!hit.pluginId || snapshot.plugins.some(p=>
      p.manifest.id===hit.pluginId && (!agent || this.allows(hit.pluginId)) && active(p) && this.installed.get(hit.pluginId!)?.info===p))
    return result
  }

  private commandAction(info:PluginInfo,key:string,input:Data) {
    const command=info.manifest.contributes.commands?.find(c=>c.id===key)
    ensure(command,'没有注册该快捷操作',404,'UNKNOWN_COMMAND')
    ensure(input && typeof input==='object' && !Array.isArray(input) &&
      Object.keys(input).every(k=>command.fields?.some(f=>f.id===k)), '快捷操作含未声明的参数')
    return command.action
  }

  previewAction(id:string,kind:'actions'|'commands',key:string,input:Data,agent=false):AgentPreview {
    if (agent) this.requireAgent(id)
    const {info,checks}=this.get(id)
    const action=kind==='actions'?key:this.commandAction(info,key,input)
    const def=info.manifest.contributes.actions?.find(a=>a.id===action)
    ensure(def,'没有注册该操作',404,'UNKNOWN_CAPABILITY')
    validatePayload(checks.get('actions/'+action)!.input,input)
    // An action may emit any declared event. Include possible downstream steps, never their input templates.
    const rules=this.store.flows.rules().filter(r=>r.enabled)
    const reachable=new Set<string>()
    let sources=new Set([id])
    for(let depth=0;depth<3 && sources.size;depth++) {
      const next=new Set<string>()
      for(const r of rules) if(sources.has(r.source) && (!depth || r.acceptAutomated)) {
        reachable.add(r.id)
        next.add(r.target)
      }
      sources=next
    }
    const automations=rules.filter(r=>reachable.has(r.id)).map(({id,name,source,event,target,command})=>({id,name,source,event,target,command}))
    if (agent) {
      this.requireAgent(id,def.risk)
      for (const rule of automations) this.requireAgent(rule.target,'write')
    }
    return {pluginId:id,kind,key,action,title:def.title,description:def.description,risk:def.risk,input,
      revision:info.revision,digest:info.digest,version:this.version,automations}
  }

  async invoke(id: string, kind: 'resources' | 'actions' | 'commands', key: string, input: Data, options:InvocationOptions={}) {
    const {confirmRisk,digest,delivery,version,agent}=options
    return this.serial(id, async () => {
      if (agent) {
        if (kind==='resources') this.requireAgent(id)
        else this.previewAction(id,kind,key,input,true)
      }
      const { info, runtime, checks } = this.get(id)
      if(delivery) this.checkDelivery(delivery)
      if(version!==undefined) this.unchanged(version)
      if(digest!==undefined || kind==='commands') ensure(digest===info.digest,'插件已变化，请重新预览',409,'CONFLICT')
      if(kind==='commands') {
        key=this.commandAction(info,key,input)
        kind='actions'
      }
      const check = checks.get(kind + '/' + key)
      ensure(runtime && check, '没有注册该能力', 404, 'UNKNOWN_CAPABILITY')
      if (kind === 'actions') {
        const action = info.manifest.contributes.actions!.find(action => action.id === key)!
        ensure(action.risk === 'write' || confirmRisk === action.risk,
          '该操作需要确认风险等级 ' + action.risk, 403, 'CONFIRM_REQUIRED')
      }
      validatePayload(check.input, input)
      const writable = info.manifest.permissions.includes('storage')
      const reply = await runtime.call(kind, key, input, {
        data: writable ? this.store.data(id) : {}, settings: info.settings
      })
      const output: Json = JSON.parse(reply.output)
      validatePayload(check.output, output, true)
      if (kind === 'actions') {
        const updated = JSON.parse(reply.data!)
        ensure(updated && typeof updated === 'object' && !Array.isArray(updated), '插件存储须为对象', 502, 'INVALID_OUTPUT')
        ensure(writable || reply.data === '{}', '插件未声明 storage 权限', 403, 'PERMISSION_DENIED')
        const events:unknown=reply.emitted ? JSON.parse(reply.emitted) : []
        ensure(validateEvents(events) && events.every(e=>info.manifest.contributes.events?.some(t=>t.id===e.type)),
          '插件发布了未声明或无效的事件',502,'INVALID_OUTPUT')
        if(delivery) this.checkDelivery(delivery)
        if (agent) this.previewAction(id,'actions',key,input,true)
        this.store.commitAction(id,info.revision,writable?reply.data:undefined,events,delivery)
        if(events.length && !delivery) this.dispatch()
        info.revision++
        this.changed()
      }
      return output
    })
  }

  async close() {
    this.closing = true
    for (const plugin of this.installed.values()) this.unschedule(plugin)
    await Promise.all([...this.queues.values(),this.delivering])
    for (const plugin of this.installed.values()) plugin.runtime?.stop()
    this.store.close()
  }
}
