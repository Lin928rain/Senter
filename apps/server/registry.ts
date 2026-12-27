import { renderInput,validDraft,type Delivery } from './automation.ts'
import type { AgentPreview, AutomationRule, RulePreview, RuleSpec } from '@pc/protocol'
import { createHash,randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { checkMigration, type Archive, type SavedPlugin } from './backup.ts'
import { active, missingAccess, type AgentGrant, defaults, newerVersion, type MigrationState, type PackagePreview } from '@pc/protocol'
import type { Data, Json, JobStatus, PluginInfo, Snapshot } from '@pc/protocol'
import type { Bundle, inspect } from './packages.ts'
import { type Checks, parseManifest, validVault, validAccess, validSearch, validateEvents, validateOptions, validatePayload, validateWidgets } from './validation.ts'
import { AppError, ensure, messageOf } from './errors.ts'
import { Runtime } from './runtime.ts'
import { NetworkBroker } from './network.ts'
import { planUpdate } from './retention.ts'
import { resetSessions } from './vault.ts'
import { Login } from './oauth.ts'
import { Metrics } from './diagnostics.ts'
import { checkReminders, validTarget } from './validation.ts'
import type { Diagnostics, ServiceImport, ServiceLink } from '@pc/protocol'
import type { ServiceBridge } from './runtime.ts'
import { origins, allowedOrigins } from '@pc/protocol'
import { search, type SearchRequest } from './search.ts'
import { Store } from './store.ts'

interface InvocationOptions {
  confirmRisk?:string
  digest?:string
  delivery?:Delivery
  version?:string
  agent?:boolean
}

interface Scheduled {
  status: JobStatus
  timer?:NodeJS.Timeout
  tick:()=>Promise<void>
  cancel?:()=>void
}
interface Installed {
  metrics:Metrics
  info: PluginInfo
  bundle: Bundle
  checks: Map<string, Checks>
  runtime?: Runtime
  network?: NetworkBroker
  login?:Login
  jobs?: Map<string,Scheduled>
}

function rollbackInfo(previous: SavedPlugin['previous']) {
  if (!previous) return
  const { version,permissions,network } = previous.bundle.manifest
  return {version,permissions,network,createdAt:previous.createdAt}
}

function candidate(bundle: Bundle, p: SavedPlugin): Installed {
  const {manifest,digest} = bundle
  const {enabled,settings,revision,previous} = p
  const info: PluginInfo = {manifest,digest,enabled,settings,revision,rollback:rollbackInfo(previous)}
  return {info,bundle,checks:parseManifest(manifest).checks,metrics:new Metrics()}
}

export class Registry {
  private restoring = false
  private store: Store
  private installed = new Map<string, Installed>()
  private queues = new Map<string, Promise<void>>()
  private background = new Map<string,Promise<void>>()
  private observers=new Set<(version:string)=>void>()
  private closing = false
  private alarm?:NodeJS.Timeout
  private readers=0
  version = randomUUID()

  private offline:boolean
  constructor(dir: string,offline=false) { this.store = new Store(dir); this.offline=offline }

  private changed() {
    this.version = randomUUID()
    for (const notify of this.observers) notify(this.version)
  }

  subscribe(notify:(version:string)=>void) {
    this.observers.add(notify)
    return ()=>this.observers.delete(notify)
  }

  private async start(plugin: Installed) {
    ensure(!missingAccess(plugin.info),'请先恢复插件所需的权限',403,'PERMISSION_DENIED')
    if (!this.offline && plugin.info.manifest.network) plugin.network ??= new NetworkBroker(plugin.info,this.store.vault)
    plugin.runtime = await Runtime.start(plugin.bundle, this.store.privateData, message => {
      this.unschedule(plugin)
      plugin.info.error = message
      if (this.installed.get(plugin.info.manifest.id) === plugin) this.changed()
    })
  }

  private cancelJobs(plugin: Installed) {
    for (const job of plugin.jobs?.values() ?? []) job.cancel?.()
  }

  private unschedule(plugin: Installed) {
    plugin.network?.cancelDownloads()
    plugin.login?.cancel()
    this.cancelJobs(plugin)
    for (const job of plugin.jobs?.values() ?? []) clearTimeout(job.timer)
    plugin.jobs = undefined
  }

  private schedule(plugin: Installed) {
    this.unschedule(plugin)
    const { manifest } = plugin.info
    if (this.closing || !active(plugin.info) || !manifest.contributes.jobs?.length) return
    const jobs = plugin.jobs = new Map<string,Scheduled>()
    for (const spec of manifest.contributes.jobs) {
      if (spec.network && !plugin.network) continue
      const status: JobStatus = { ...spec, pluginId: manifest.id, runs: 0 }
      // Reschedule after completion. Queued work from a previous activation must never run.
      const tick = async () => {
        if (plugin.jobs!==jobs || this.closing || status.running) return
        if (this.restoring || (spec.timeoutSeconds && (this.background.has(manifest.id) || this.background.size>=4))) {
          job.timer=setTimeout(tick,1000).unref()
          return
        }
        status.running=true
        delete status.nextRun
        delete status.cancelled
        delete status.progress
        try {
          if (spec.timeoutSeconds) {
            const work=plugin.metrics.measure('jobs',spec.id,()=>this.runBackground(plugin,job,spec.timeoutSeconds!))
            this.background.set(manifest.id,work)
            try { await work } finally { this.background.delete(manifest.id) }
          } else await this.serial(manifest.id, async () => {
            if (plugin.jobs !== jobs || this.closing) return
            await plugin.metrics.measure('jobs',spec.id,()=>this.runJob(plugin,status,plugin.runtime!))
          })
          status.lastSuccess=new Date().toISOString()
          status.failures=0
          delete status.error
        } catch (error) {
          if (status.cancelled) delete status.error
          else {
            status.error = messageOf(error)
            status.failures=(status.failures ?? 0)+1
          }
        } finally { status.running=false; delete status.runId; delete job.cancel }
        if (plugin.jobs !== jobs || this.closing) return
        status.runs++
        status.lastRun = new Date().toISOString()
        const seconds=spec.network && status.failures ?
          Math.max(spec.intervalSeconds,Math.min(3600,Math.max(5,spec.intervalSeconds)*2**Math.min(10,status.failures))) : spec.intervalSeconds
        status.nextRun=new Date(Date.now()+seconds*1000).toISOString()
        job.timer = setTimeout(tick, seconds * 1000).unref()
      }
      const job:Scheduled={status,tick,timer:setTimeout(tick,0).unref()}
      jobs.set(spec.id,job)
    }
  }

  controlJob(id:string,key:string,mode:string,runId:unknown,digest:unknown,agent:boolean) {
    this.writable()
    if (agent) this.requireAgent(id,'write')
    const plugin=this.get(id)
    const job=plugin.jobs?.get(key)
    ensure(job?.status.timeoutSeconds,'没有该独立任务',404,'NOT_FOUND')
    if (mode==='cancel') {
      ensure(job.cancel && job.status.runId===runId,'任务已结束或已重新开始',409,'CONFLICT')
      job.cancel()
    } else {
      ensure(mode==='run' && !agent,'手动启动仅限本机网页',403,'AGENT_DENIED')
      ensure(plugin.info.digest===digest,'插件已变更',409,'CONFLICT')
      ensure(!job.status.running && !this.background.has(id) && this.background.size<4,'有其他任务正在运行',409,'BUSY')
      clearTimeout(job.timer)
      void job.tick()
    }
    return job.status
  }

  private async runBackground(plugin:Installed,job:Scheduled,seconds:number) {
    const {status}=job
    status.runId=randomUUID()
    const storage=this.store.privateData.fork(status.runId)
    status.startedAt=new Date().toISOString()
    let worker:Runtime|undefined
    job.cancel=()=>{
      status.cancelled=true
      worker?.stop()
    }
    try {
      worker=await Runtime.start(plugin.bundle,storage,()=>{})
      ensure(worker && !status.cancelled,'任务已取消')
      await this.runJob(plugin,status,worker,storage,seconds)
      status.progress=100
    } finally {
      worker?.stop()
      storage.discard(status.pluginId)
    }
  }

  private async runJob(plugin:Installed,status:JobStatus,runtime:Runtime,storage=this.store.privateData,seconds?:number) {
    const {info,network}=plugin
    const {id:key,network:online}=status
    const revision=info.revision
    const id = info.manifest.id
    const writable = info.manifest.permissions.includes('storage')
    const data = writable ? this.store.data(id) : {}
    const reply = await runtime.call('jobs', key, {}, { data, settings: info.settings },online?network:undefined,
      seconds?{timeout:seconds*1000,progress:n=>{status.progress=n}}:undefined,this.services(plugin))
    const commit=()=>{
      ensure(!status.cancelled && this.get(id)===plugin && info.revision===revision,'任务执行期间数据已更改，本次结果未保存',409,'CONFLICT')
      this.commitJob(info,key,reply,data,storage)
    }
    if (seconds) await this.serial(id,commit)
    else commit()
  }

  private commitJob(info:PluginInfo,key:string,reply:{output:string;data?:string;reminders?:string},data:Data,storage:Store['privateData']) {
    const id=info.manifest.id
    const writable=info.manifest.permissions.includes('storage')
    const events: unknown = JSON.parse(reply.output)
    ensure(validateEvents(events) && events.every(e=>validTarget(info.manifest,e)), '无效的后台事件')
    const reminders:unknown=JSON.parse(reply.reminders??'[]')
    checkReminders(info.manifest,reminders)
    const changed = reply.data !== JSON.stringify(data)
    const privateChange=storage.dirty(id)
    if (!changed && !privateChange && !events.length && !reminders.length) return
    if (changed) {
      ensure(writable, '插件未声明 storage 权限')
      const updated = JSON.parse(reply.data!)
      ensure(updated && typeof updated === 'object' && !Array.isArray(updated), '插件存储须为对象')
    }
    const triggers=events.filter(e=>info.manifest.contributes.events?.some(t=>t.id===e.type))
    this.store.commitJob(id, key, events, info.revision, triggers, changed ? reply.data : undefined,storage,reminders)
    if(triggers.length) this.dispatch()
    if (changed || privateChange || reminders.length) info.revision++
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
      const plugin: Installed = { info, bundle, checks: new Map(), metrics:new Metrics() }
      this.installed.set(manifest.id, plugin)
      try {
        plugin.checks = parseManifest(manifest).checks
        if (enabled) { await this.start(plugin); this.schedule(plugin) }
      } catch (error) { info.error = messageOf(error) }
    }))
    this.dispatch()
    this.alarm=setInterval(()=>{
      if (this.closing || this.restoring) return
      for (const [id,{info}] of this.installed) {
        if (this.queues.has(id) || !active(info) || !info.manifest.permissions.includes('reminders')) continue
        try { if (this.store.deliverDue(id)) this.changed() }
        catch { /* Transaction rolled back. Retry on the next tick. */ }
      }
    },1000).unref()
  }

  reminders(id:string) {
    this.get(id,false)
    return this.store.reminders(id)
  }

  // Preserve call order within a plugin, but an unrelated slow plugin must not block the shell.
  private async serial<T>(id: string, run: () => Promise<T> | T): Promise<T> {
    this.writable()
    const before = this.queues.get(id) ?? Promise.resolve()
    const result = before.then(run).finally(()=>{
      if (this.store.privateData.dirty(id)) this.store.privateData.discard(id)
    })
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

  private retention(bundle:Bundle) {
    const current=this.get(bundle.manifest.id,false).info
    return planUpdate(current,bundle,Array.from(this.installed.values(),p=>p.info),this.store.flows.rules())
  }

  private installAccess({manifest,digest}:Bundle) {
    const links=(manifest.contributes.imports??[]).flatMap(spec=>{
      const target=this.installed.get(spec.plugin)?.info
      if(!target?.manifest.contributes.services?.some(s=>s.id===spec.service))return []
      return [{id:spec.id,consumer:digest,provider:target.digest}]
    })
    return this.store.access(manifest.id,links)
  }

  inspect(bundle: Bundle): PackagePreview {
    const { manifest, digest } = bundle
    const saved = this.store.saved(manifest.id)
    const current = saved?.bundle?.manifest
    return { manifest, digest, networkScope:manifest.network?'system':undefined, dataVersion:saved?.dataVersion,
      retention:current && this.retention(bundle).preview,
      installAccess:current?undefined:this.installAccess(bundle),
      current:current && {version:current.version, revision:saved!.revision, permissions:current.permissions,network:current.network} }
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
      for (const plugin of this.installed.values()) {this.cancelJobs(plugin);plugin.login?.cancel()}
      await Promise.allSettled([...this.queues.values(),...this.background.values(),this.delivering])
      this.unchanged(version)
      // Keep existing workers live until all replacement workers and the SQL transaction succeed.
      const boards = this.store.dashboards()
      for (const b of archive.dashboards) b.revision = Math.max(b.revision,boards.find(a=>a.id===b.id)?.revision ?? 0)+1
      for (const p of archive.plugins) {
        p.revision = Math.max(p.revision,this.store.saved(p.id)?.revision ?? 0)+1
        if (!p.bundle) continue
        const plugin = candidate(p.bundle,p)
        plugin.info.access=this.store.access(p.id)
        delete plugin.info.access.links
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

  async update(bundle: Bundle, revision: number, keep?:string) {
    const id = bundle.manifest.id
    await this.serial(id,async () => {
      const { info } = this.get(id,false)
      ensure(info.revision === revision, '插件已经改变，请重新预览',409,'CONFLICT')
      ensure(newerVersion(bundle.manifest.version,info.manifest.version),'更新包版本必须高于当前版本',409,'NOT_NEWER')
      await this.replace(bundle,this.store.saved(id)!, 'update',keep)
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

  private async replace(bundle: Bundle, saved: SavedPlugin | undefined, action: 'install'|'update'|'rollback', keep?:string) {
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
      items:rollback?rollback.items:saved?.items,
      reminders:rollback?rollback.reminders:saved?.reminders,
      previous:action === 'update' ? {...initial,items:saved!.items,reminders:saved!.reminders,bundle:saved!.bundle!,createdAt:new Date().toISOString()} : null
    }
    checkReminders(m,next.reminders??[],true)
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
        const reply = await plugin.metrics.measure('migration','migrate',()=>plugin.runtime!.migrate({...initial,from,to}))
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
      const retained=keep?this.retention(bundle).select(keep):undefined
      if(retained && !next.enabled)retained.rules.clear()
      const initialAccess=action==='install'?this.installAccess(bundle):undefined
      this.store.replace(next,changed,rollback ? 'rollback' : action==='install' && saved ? 'reinstall' : undefined,retained,initialAccess)
      plugin.info.access=this.store.access(id)
    } catch (error) {
      plugin.runtime?.stop()
      throw error
    }
    const old = this.installed.get(id)
    if (old) { this.unschedule(old); old.runtime?.stop() }
    this.installed.set(id,plugin)
    this.refreshLinks()
    this.schedule(plugin)
    this.changed()
  }

  private refreshLinks() {
    for (const [id,{info}] of this.installed) if (info.access?.links) info.access=this.store.access(id)
  }

  access(id:string) {
    const {info}=this.get(id,false)
    return {revision:info.revision,...info.access!}
  }

  private matches(info:PluginInfo,spec:ServiceImport,target:PluginInfo,links:ServiceLink[]=info.access?.links??[]) {
    return target.manifest.contributes.services?.some(s=>s.id===spec.service) &&
      links.some(l=>l.id===spec.id && l.consumer===info.digest && l.provider===target.digest)
  }

  diagnostics(id:string,agent=false):Diagnostics {
    const {info,metrics}=this.get(id,false)
    const dependencies:Diagnostics['dependencies']=(info.manifest.contributes.imports??[]).map(spec=>{
      const target=(!agent || this.allows(spec.plugin))?this.installed.get(spec.plugin)?.info:undefined
      return {...spec,status:!target?.manifest.contributes.services?.some(s=>s.id===spec.service)?'missing':
        !active(target)?'inactive':this.matches(info,spec,target)?'ready':'unlinked'}
    })
    return {...metrics.snapshot(),dependencies}
  }

  // Provider reads use a separate module and a clean overlay. No nested imports,
  // cross-plugin queue locks or visibility into an in-progress write.
  private services(plugin:Installed,agent=false):ServiceBridge|undefined {
    const {info}=plugin
    const imports=info.manifest.contributes.imports
    if (!imports?.length) return
    let count=0
    return async (request,signal)=>{
      const spec=imports.find(i=>i.id===request.id)
      ensure(spec && !signal.aborted,'服务未声明',403,'SERVICE_DENIED')
      const provider=this.installed.get(spec.plugin)
      ensure(provider && this.matches(info,spec,provider.info),'服务未授权',403,'SERVICE_DENIED')
      const service=provider.info.manifest.contributes.services!.find(s=>s.id===spec.service)!
      const revision=provider.info.revision
      const check=()=>{
        ensure(!this.closing && !this.restoring && !signal.aborted && this.installed.get(info.manifest.id)===plugin &&
          this.installed.get(spec.plugin)===provider && active(info) && active(provider.info) &&
          this.matches(info,spec,provider.info) && provider.info.revision===revision,'服务状态已改变',409,'SERVICE_UNAVAILABLE')
        if (agent) this.requireAgent(spec.plugin)
      }
      check()
      ensure(++count<=32 && this.readers<4,'服务调用过多',429,'SERVICE_LIMIT')
      const storage=this.store.privateData.fork(randomUUID())
      const m=provider.info.manifest
      return plugin.metrics.measure('imports',spec.id,async()=>{
        if (service.file) {
          ensure(request.op==='readFile','此服务仅共享文件')
          return storage.invoke(m,false,JSON.stringify({area:'files',op:'get',key:service.file,options:request.options}))
        }
        const key=service.resource!
        const checks=provider.checks.get('resources/'+key)!
        const input=request.input
        ensure(request.op==='call' && input && typeof input==='object' && !Array.isArray(input),'服务参数须为对象')
        validatePayload(checks.input,input)
        this.readers++
        let worker:Runtime|undefined
        const stop=()=>worker?.stop()
        try {
          worker=await Runtime.start(provider.bundle,storage,()=>{})
          check()
          signal.addEventListener('abort',stop,{once:true})
          const reply=await worker!.call('resources',key,input as Data,{
            data:m.permissions.includes('storage')?this.store.data(m.id):{},settings:provider.info.settings
          })
          check()
          const result=JSON.parse(reply.output)
          validatePayload(checks.output,result,true)
          return result
        } finally {
          signal.removeEventListener('abort',stop)
          stop()
          this.readers--
        }
      })
    }
  }

  networkStatus(id:string) {
    const {network,info}=this.get(id,false)
    ensure(info.manifest.network,'未声明联网能力')
    const state=this.store.vault.load(id)
    return {configured:Object.keys(state.secrets), expires:state.expires, sessions:new Set(Object.keys(state.jars).map(k=>k.split(' ')[0])).size,
      log:network?.log ?? []}
  }

  usage(id:string) {
    this.get(id,false)
    return this.store.privateData.usage(id)
  }

  async files(id:string,digest:unknown,op:'list'|'read'|'upload'|'remove'|'clear',path:string,body?:unknown) {
    return this.serial(id,()=>{
      const {info}=this.get(id)
      ensure(digest===info.digest,'插件已改变，请刷新后重试',409,'CONFLICT')
      ensure(info.manifest.permissions.includes('files'),'未授予私有文件权限',403,'PERMISSION_DENIED')
      const store=this.store.privateData
      if (op==='list') return store.list(id,body)
      if (op==='read') return store.download(id,path)
      let result:unknown={}
      if (op==='clear') {
        this.store.clearCache(id,info.revision)
      } else {
        if (op==='remove') store.remove(id,path)
        else {
          ensure(Buffer.isBuffer(body),'需要二进制文件')
          result=store.upload(id,path,body)
        }
        this.store.commitAction(id,info.revision,undefined,[])
      }
      info.revision++
      this.changed()
      return result
    })
  }

  async login(id:string,key:string,digest:unknown) {
    return this.serial(id,async()=>{
      const plugin=this.get(id)
      const {info,network}=plugin
      ensure(info.digest===digest,'插件已更改，请重新打开权限设置',409,'CONFLICT')
      const field=info.manifest.network?.secrets?.find(s=>s.id===key)
      ensure(network && field?.oauth,'当前插件不支持此登录方式',403,'PERMISSION_DENIED')
      const allowed=allowedOrigins(info)
      ensure(allowed.includes(field.origin) && allowed.includes(new URL(field.oauth.tokenUrl).origin),'请先允许访问授权和接口地址',403,'PERMISSION_DENIED')
      plugin.login?.cancel()
      ensure([...this.installed.values()].filter(p=>p.login?.active).length<8,'同时授权的插件过多',429,'BUSY')
      const login=plugin.login=new Login()
      try {
        return await login.start(field.oauth,network,(token,expires)=>this.serial(id,()=>{
          ensure(this.get(id)===plugin && plugin.login===login && login.active,'授权已失效')
          const state=this.store.vault.load(id)
          state.secrets[key]=token
          state.expires??={}
          if (expires) state.expires[key]=expires
          else delete state.expires[key]
          resetSessions(state,field.sessions)
          this.cancelJobs(plugin)
          this.store.saveVault(id,info.revision,state)
          info.revision++
          this.changed()
        }))
      } catch (e) {login.cancel();throw e}
    })
  }

  async configureVault(id:string, body:unknown) {
    ensure(validVault(body),'请检查凭据格式，每项须为 1 至 4096 字符')
    await this.serial(id,()=>{
      const {info}=this.get(id,false)
      const n=info.manifest.network
      ensure(n && body.revision===info.revision,'插件已变化，请重新打开权限设置',409,'CONFLICT')
      const state=this.store.vault.load(id)
      const changes = 'values' in body ? body.values : 'key' in body ? {[body.key]:body.value} : {}
      for (const [key,value] of Object.entries(changes)) {
        const field=n.secrets?.find(s=>s.id===key)
        ensure(field,'凭据未声明')
        ensure(!field.oauth || value===null,'请通过授权登录设置令牌')
        resetSessions(state,field.sessions)
        if (state.expires) delete state.expires[key]
        if (value===null) delete state.secrets[key]
        else state.secrets[key]=value
      }
      if('clearSessions' in body)resetSessions(state)
      this.get(id,false).network?.cancelDownloads()
      this.get(id,false).login?.cancel()
      this.cancelJobs(this.get(id,false))
      this.store.saveVault(id,info.revision,state)
      info.revision++
      this.changed()
    })
  }

  async setAccess(id:string,input:unknown) {
    ensure(validAccess(input),'无效的权限设置')
    const existing=this.get(id,false)
    const current=existing.info.access!
    if (input.revision===existing.info.revision && (
      input.revoked.some(k=>!current.revoked.includes(k)) ||
      input.blockedOrigins?.some(o=>!current.blockedOrigins?.includes(o)) ||
      current.agent.includes('external') && !input.agent.includes('external')
    )) existing.runtime?.cancelNetwork()
    await this.serial(id,()=>{
      const plugin=this.get(id,false)
      const {info}=plugin
      const {revision,revoked,agent}=input
      ensure(info.revision===revision,'插件已更改，请重新打开权限设置',409,'CONFLICT')
      ensure(!agent.length || agent.includes('read'),'开放操作前需要允许读取')
      ensure(revoked.every(key=>info.manifest.permissions.includes(key) || info.access!.revoked.includes(key)),
        '只能撤销已声明的权限')
      const blockedOrigins=input.blockedOrigins ?? info.access?.blockedOrigins
      ensure(blockedOrigins?.every(o=>origins(info.manifest.network).includes(o) || info.access?.blockedOrigins?.includes(o)) ?? true,'只能停用已声明的地址')
      const sandbox=input.sandbox??info.access?.sandbox
      const links=input.links??info.access?.links
      if (input.links) {
        ensure(new Set(input.links.map(l=>l.id)).size===input.links.length,'重复的服务授权')
        for (const link of input.links) {
          const spec=info.manifest.contributes.imports?.find(i=>i.id===link.id)
          const target=spec && this.installed.get(spec.plugin)
          ensure(spec && target && this.matches(info,spec,target.info,[link]),'服务或包已改变，请重新核对',409,'CONFLICT')
        }
      }
      const previous=info.access!
      const changed=!isDeepStrictEqual([previous.revoked,previous.agent,previous.blockedOrigins??[],!!previous.sandbox,previous.links??[]],
        [revoked,agent,blockedOrigins??[],!!sandbox,links??[]])
      const access={revoked,agent,...(blockedOrigins?.length?{blockedOrigins}:{}),...(sandbox?{sandbox}:{}),...(links?.length?{links}:{})}
      const enabled=info.enabled && !missingAccess({...info,access})
      this.store.setAccess(id,access,enabled,revision)
      if(changed){plugin.network?.cancelDownloads();plugin.login?.cancel();this.cancelJobs(plugin)}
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
    if (!enabled) this.installed.get(id)?.runtime?.cancelNetwork()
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
    this.installed.get(id)?.runtime?.cancelNetwork()
    await this.serial(id, () => {
      const plugin = this.get(id, false)
      this.store.uninstall(id,plugin.info.revision)
      this.refreshLinks()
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
        const reply = await this.get(id).metrics.measure('search',source,()=>runtime.call('search',source,{query,limit},{data,settings:info.settings}))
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
      ...(def.risk==='external' && info.manifest.network ? {
        networkScope:'system' as const,networkPurpose:info.manifest.network.purpose,networkOrigins:allowedOrigins(info)
      } : {}),
      revision:info.revision,digest:info.digest,version:this.version,automations}
  }

  async invoke(id: string, kind: 'resources' | 'actions' | 'commands', key: string, input: Data, options:InvocationOptions={}) {
    const plugin=this.installed.get(id)
    const work=()=>this.execute(id,kind,key,input,options)
    if (!plugin?.info.manifest.contributes[kind]?.some(entry=>entry.id===key)) return work()
    return plugin.metrics.measure(kind,key,work)
  }

  private async execute(id:string,kind:'resources'|'actions'|'commands',key:string,input:Data,options:InvocationOptions) {
    const {confirmRisk,digest,delivery,version,agent}=options
    return this.serial(id, async () => {
      if (agent) {
        if (kind==='resources') this.requireAgent(id)
        else this.previewAction(id,kind,key,input,true)
      }
      const { info, runtime, checks, network } = this.get(id)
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
        const installedAction=!agent && digest===info.digest && (action.risk==='external' || action.risk==='system')
        ensure(action.risk === 'write' || confirmRisk === action.risk || installedAction,
          '该操作需要确认风险等级 ' + action.risk, 403, 'CONFIRM_REQUIRED')
      }
      validatePayload(check.input, input)
      const writable = info.manifest.permissions.includes('storage')
      const external=kind==='actions' && info.manifest.contributes.actions!.some(a=>a.id===key && a.risk==='external')
      const reply = await runtime.call(kind, key, input, {
        data: writable ? this.store.data(id) : {}, settings: info.settings
      },external?network:undefined,undefined,this.services(this.get(id),agent))
      const output: Json = JSON.parse(reply.output)
      validatePayload(check.output, output, true)
      if (kind === 'actions') {
        const updated = JSON.parse(reply.data!)
        ensure(updated && typeof updated === 'object' && !Array.isArray(updated), '插件存储须为对象', 502, 'INVALID_OUTPUT')
        ensure(writable || reply.data === '{}', '插件未声明 storage 权限', 403, 'PERMISSION_DENIED')
        const events:unknown=reply.emitted ? JSON.parse(reply.emitted) : []
        ensure(validateEvents(events) && events.every(e=>!e.page && info.manifest.contributes.events?.some(t=>t.id===e.type)),
          '插件发布了未声明或无效的事件',502,'INVALID_OUTPUT')
        if(delivery) this.checkDelivery(delivery)
        if (agent) this.previewAction(id,'actions',key,input,true)
        const reminders:unknown=JSON.parse(reply.reminders??'[]')
        checkReminders(info.manifest,reminders)
        this.store.commitAction(id,info.revision,writable?reply.data:undefined,events,delivery,reminders)
        if(events.length && !delivery) this.dispatch()
        info.revision++
        this.changed()
      }
      return output
    })
  }

  cancelDownloads() {
    for(const plugin of this.installed.values())plugin.network?.cancelDownloads()
  }

  async close() {
    this.closing = true
    clearInterval(this.alarm)
    for (const plugin of this.installed.values()) { this.unschedule(plugin); plugin.runtime?.cancelNetwork() }
    await Promise.allSettled([...this.queues.values(),...this.background.values(),this.delivering])
    for (const plugin of this.installed.values()) plugin.runtime?.stop()
    this.store.close()
  }
}
