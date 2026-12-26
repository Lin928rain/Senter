import { AutomationStore, type Delivery } from './automation.ts'
import { defaultAccess, type PluginAccess, type AutomationRule } from '@pc/protocol'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Dashboard, Data, Instance, JobEvent, Notification, Snapshot } from '@pc/protocol'
import { encodeBackup, type Archive, type SavedPlugin } from './backup.ts'
import type { Bundle } from './packages.ts'
import { ensure } from './errors.ts'
import type { Retention } from './retention.ts'
import { Vault } from './vault.ts'
import { PrivateStore } from './private-store.ts'
import type { Reminder, ReminderChange } from '@pc/protocol'

export class Store {
  vault:Vault
  privateData:PrivateStore
  flows:AutomationStore
  private db: DatabaseSync
  private lease: DatabaseSync
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true })
    // Registry state and workers live in memory. Only one process can own them for
    // a data directory. SQLite releases this file lock even after a hard shutdown.
    this.lease = new DatabaseSync(join(dir, 'lease.sqlite'))
    try { this.lease.exec('BEGIN EXCLUSIVE') }
    catch (error) {
      this.lease.close()
      throw new Error('无法锁定数据目录，请确认没有其他 Senter 实例在使用 ' + dir, { cause: error })
    }
    try {
      this.db = new DatabaseSync(join(dir, 'center.sqlite'))
      this.migrate()
      this.vault=new Vault(this.db)
      this.privateData=new PrivateStore(this.db)
      this.flows=new AutomationStore(this.db)
    } catch (error) {
      this.lease.close()
      throw error
    }
  }

  private migrate() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS plugin_access (
        id TEXT PRIMARY KEY, policy TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS recovery (
        id INTEGER PRIMARY KEY CHECK(id=1), createdAt TEXT NOT NULL, reason TEXT NOT NULL, content BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reminders (
        plugin TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(plugin,id)
      );
      CREATE INDEX IF NOT EXISTS reminder_time ON reminders(at);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, pluginId TEXT NOT NULL, jobId TEXT NOT NULL,
        createdAt TEXT NOT NULL, payload TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS dashboards (
        id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, widgets TEXT NOT NULL DEFAULT '[]'
      );
      INSERT OR IGNORE INTO dashboards (id) VALUES ('home');
      CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY, bundle TEXT, enabled INTEGER NOT NULL,
        settings TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', revision INTEGER NOT NULL DEFAULT 1
      );
    `)
    const pluginColumns = this.db.prepare('PRAGMA table_info(plugins)').all().map(row=>row.name)
    if (!pluginColumns.includes('dataVersion')) this.db.exec('ALTER TABLE plugins ADD COLUMN dataVersion INTEGER NOT NULL DEFAULT 1')
    if (!pluginColumns.includes('previous')) this.db.exec('ALTER TABLE plugins ADD COLUMN previous TEXT')
    // Existing databases have a single home row. Preserve the serialized layout and its revision.
    const columns = this.db.prepare('PRAGMA table_info(dashboards)').all().map(row=>row.name)
    if (!columns.includes('name')) this.db.exec("ALTER TABLE dashboards ADD COLUMN name TEXT NOT NULL DEFAULT '首页'")
    if (!columns.includes('sort')) this.db.exec("ALTER TABLE dashboards ADD COLUMN sort INTEGER NOT NULL DEFAULT 0")
  }

  dashboards(): Dashboard[] {
    return this.db.prepare('SELECT * FROM dashboards ORDER BY sort, rowid').all().map(row=>({
      id:String(row.id),name:String(row.name),revision:Number(row.revision),widgets:JSON.parse(String(row.widgets))
    }))
  }

  changeBoard(id:string, action:'create'|'rename'|'up'|'down'|'delete', revision?:number, raw?:string) {
    const boards=this.dashboards()
    const index=boards.findIndex(b=>b.id===id)
    if (action==='create') {
      ensure(index<0,'主页 ID 已存在',409,'CONFLICT')
    } else {
      ensure(index>=0,'主页不存在',404,'NOT_FOUND')
      ensure(boards[index].revision===revision,'主页已更改，请刷新后重试',409,'CONFLICT')
    }
    if (action==='create'||action==='rename') {
      const name=typeof raw==='string' ? raw.trim() : ''
      ensure(name && name.length<=40,'主页名称为 1 至 40 个字符')
      ensure(!boards.some(b=>b.name===name && b.id!==id),'已有同名主页',409,'CONFLICT')
      if (action==='create') this.db.prepare('INSERT INTO dashboards (id,name,sort) SELECT ?,?,COALESCE(MAX(sort),0)+1 FROM dashboards').run(id,name)
      else this.db.prepare('UPDATE dashboards SET name=?,revision=revision+1 WHERE id=?').run(name,id)
    } else if (action==='delete') {
      ensure(id!=='home','默认主页不能删除')
      this.db.prepare('DELETE FROM dashboards WHERE id=?').run(id)
    } else {
      ensure(action==='up'||action==='down','无效的排序操作')
      const neighbour=boards[index+(action==='up'?-1:1)]
      ensure(neighbour,'主页已在边界')
      const order=this.db.prepare('SELECT sort FROM dashboards WHERE id=?')
      this.db.prepare('UPDATE dashboards SET sort=CASE id WHEN ? THEN ? ELSE ? END, revision=revision+1 WHERE id IN (?,?)')
        .run(id,order.get(neighbour.id)!.sort,order.get(id)!.sort,id,neighbour.id)
    }
  }

  saveDashboard(id:string, widgets: Instance[], revision: number) {
    const result = this.db.prepare("UPDATE dashboards SET widgets=?, revision=revision+1 WHERE id=? AND revision=?")
      .run(JSON.stringify(widgets), id, revision)
    ensure(result.changes === 1, '首页已在其他地方修改，请重新加载后再编辑', 409, 'CONFLICT')
  }

  private records(id?: string): SavedPlugin[] {
    const query = this.db.prepare('SELECT * FROM plugins' + (id ? ' WHERE id=?' : '') + ' ORDER BY rowid')
    return query.all(...(id ? [id] : [])).map(row => ({
      id:String(row.id), enabled:!!row.enabled, revision:Number(row.revision), dataVersion:Number(row.dataVersion),
      settings:JSON.parse(String(row.settings)), data:JSON.parse(String(row.data)),
      bundle:row.bundle ? JSON.parse(String(row.bundle)) : null,
      previous:row.previous ? JSON.parse(String(row.previous)) : null
    }))
  }

  installed() {
    return this.records().filter((p): p is SavedPlugin & {bundle:Bundle} => !!p.bundle)
  }

  saved(id: string): SavedPlugin | undefined {
    const record=this.records(id)[0]
    if (record) record.items=this.privateData.snapshot(id)
    if (record) record.reminders=this.reminders(id)
    return record
  }

  private transaction(run: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try { run(); this.db.exec('COMMIT') }
    catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  backup() {
    const plugins=this.records().map(p=>({...p,items:this.privateData.snapshot(p.id),reminders:this.reminders(p.id)}))
    return encodeBackup({createdAt:new Date().toISOString(), dashboards:this.dashboards(), plugins, events:this.events(), rules:this.flows.rules()})
  }

  recovery(): Snapshot['recovery'] {
    return this.db.prepare('SELECT createdAt,reason FROM recovery WHERE id=1').get() as Snapshot['recovery']
  }

  recoveryBytes() {
    const row = this.db.prepare('SELECT content FROM recovery WHERE id=1').get()
    ensure(row,'还没有自动备份',404,'NOT_FOUND')
    return Buffer.from(row.content as Uint8Array)
  }

  private checkpoint(reason: NonNullable<Snapshot['recovery']>['reason']) {
    this.db.prepare('INSERT OR REPLACE INTO recovery VALUES (1,?,?,?)').run(new Date().toISOString(),reason,this.backup())
  }

  private putPlugin(p: SavedPlugin) {
    this.db.prepare('DELETE FROM reminders WHERE plugin=?').run(p.id)
    this.applyReminders(p.id,p.reminders)
    this.db.prepare(`INSERT INTO plugins(id,bundle,enabled,settings,data,revision,dataVersion,previous) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET bundle=excluded.bundle,enabled=excluded.enabled,settings=excluded.settings,
      data=excluded.data,revision=excluded.revision,dataVersion=excluded.dataVersion,previous=excluded.previous`)
      .run(p.id,p.bundle && JSON.stringify(p.bundle),Number(p.enabled),JSON.stringify(p.settings),JSON.stringify(p.data),
        p.revision,p.dataVersion,p.previous && JSON.stringify(p.previous))
  }

  // Bindings are local grants. Removing either package must also invalidate a
  // grant when that exact package is reinstalled or restored by rollback.
  private updateGrants(id:string,next?:string,keep?:Retention) {
    const digest=this.db.prepare("SELECT json_extract(bundle,'$.digest') digest FROM plugins WHERE id=?").get(id)?.digest
    if (!digest) return
    const rows=this.db.prepare("SELECT id,policy FROM plugin_access WHERE id=? OR json_type(policy,'$.links')='array'").all(id)
    for (const row of rows) {
      const policy:PluginAccess=JSON.parse(String(row.policy))
      const links=policy.links?.flatMap(link=>{
        if(link.provider!==digest && link.consumer!==digest)return [link]
        if(!next || !keep?.links.has(row.id+'/'+link.id))return []
        return [{...link,consumer:link.consumer===digest?next:link.consumer,provider:link.provider===digest?next:link.provider}]
      })
      if(row.id!==id && !policy.links?.some(link=>link.provider===digest || link.consumer===digest))continue
      delete policy.trustedQueries
      if (links?.length) policy.links=links
      else delete policy.links
      this.db.prepare('UPDATE plugin_access SET policy=? WHERE id=?').run(JSON.stringify(policy),row.id)
    }
  }

  replace(plugin: SavedPlugin, boards: Dashboard[], reason?: 'rollback' | 'reinstall',keep?:Retention,installAccess?:PluginAccess) {
    this.transaction(() => {
      if (reason) this.checkpoint(reason)
      const digest=plugin.bundle!.digest
      this.flows.reconcile(plugin.id,digest,keep?.rules)
      if (!keep || !keep.keepSessions && !keep.credentials.size) this.vault.remove(plugin.id)
      else if (!keep.keepSessions) {
        const state=this.vault.load(plugin.id)
        for (const key of Object.keys(state.secrets)) if(!keep.credentials.has(key)){
          delete state.secrets[key]
          if(state.expires)delete state.expires[key]
        }
        state.jars={}
        this.vault.save(plugin.id,state)
      }
      this.updateGrants(plugin.id,digest,keep)
      if(installAccess?.links?.length)
        this.db.prepare('INSERT OR IGNORE INTO plugin_access VALUES (?,?)').run(plugin.id,JSON.stringify(installAccess))
      this.putPlugin(plugin)
      if (reason==='rollback') this.privateData.restore(plugin.id,plugin.items)
      else {
        this.privateData.commit(plugin.id)
        this.privateData.clearCache(plugin.id)
      }
      for (const board of boards) this.saveDashboard(board.id,board.widgets,board.revision)
    })
  }

  restore(archive: Archive) {
    this.transaction(() => {
      this.checkpoint('restore')
      this.flows.restore(archive.rules??[])
      this.vault.removeAll()
      this.db.exec("UPDATE plugin_access SET policy=json_remove(policy,'$.links','$.trustedQueries')")
      this.db.exec('DELETE FROM plugins; DELETE FROM dashboards; DELETE FROM events; DELETE FROM items; DELETE FROM reminders')
      for (const p of archive.plugins) { this.putPlugin(p); this.privateData.restore(p.id,p.items) }
      const board = this.db.prepare('INSERT INTO dashboards(id,name,sort,revision,widgets) VALUES (?,?,?,?,?)')
      archive.dashboards.forEach((b,i) => board.run(b.id,b.name,i,b.revision,JSON.stringify(b.widgets)))
      const event = this.db.prepare('INSERT INTO events(id,pluginId,jobId,createdAt,seen,payload) VALUES (?,?,?,?,?,?)')
      for (const {id,pluginId,jobId,createdAt,read,...payload} of archive.events) {
        event.run(id,pluginId,jobId,createdAt,Number(read),JSON.stringify(payload))
      }
    })
  }

  saveRule(rule:AutomationRule,remove=false) {
    this.transaction(()=>this.flows.put(rule,remove))
  }

  // Local policy lives outside archives so importing a backup cannot undo a revocation.
  access(id:string, initialLinks?:PluginAccess['links']):PluginAccess {
    const row = this.db.prepare('SELECT policy FROM plugin_access WHERE id=?').get(id)
    // Never re-grant a service the user has already disabled, even on reinstall.
    if(!row)return {...defaultAccess(),...(initialLinks?.length?{links:initialLinks}:{})}
    const policy:PluginAccess=JSON.parse(String(row.policy))
    delete policy.trustedQueries
    return policy
  }

  setAccess(id:string, access:PluginAccess, enabled:boolean, revision:number) {
    this.transaction(()=>{
      this.db.prepare('INSERT OR REPLACE INTO plugin_access VALUES (?,?)').run(id,JSON.stringify(access))
      if (!enabled) this.flows.pauseFor(id)
      this.change(id,'enabled',Number(enabled),revision)
    })
  }

  setEnabled(id:string,enabled:boolean,revision:number) {
    this.transaction(()=>{
      if(!enabled) this.flows.pauseFor(id)
      this.change(id,'enabled',Number(enabled),revision)
    })
  }

  uninstall(id:string, revision:number) {
    this.transaction(()=>{
      this.updateGrants(id)
      this.flows.pauseFor(id)
      this.removePlugin(id,revision)
      this.db.prepare('DELETE FROM reminders WHERE plugin=?').run(id)
      this.privateData.clearCache(id)
      this.vault.remove(id)
    })
  }

  saveVault(id:string, revision:number, value:Parameters<Vault['save']>[1]) {
    this.transaction(()=>{
      this.vault.save(id,value)
      this.touch(id,revision)
    })
  }

  clearCache(id:string,revision:number) {
    this.transaction(()=>{
      this.privateData.clearCache(id)
      this.touch(id,revision)
    })
  }

  private removePlugin(id:string, revision:number) {
    const result = this.db.prepare('UPDATE plugins SET bundle=NULL,previous=NULL,enabled=0,revision=revision+1 WHERE id=? AND revision=?')
      .run(id,revision)
    ensure(result.changes === 1,'插件已更改',409,'CONFLICT')
  }

  change(id: string, column: 'settings' | 'data' | 'enabled', value: number | string | null, revision: number) {
    const result = this.db.prepare('UPDATE plugins SET ' + column + '=?, revision=revision+1 WHERE id=? AND revision=?')
      .run(value, id, revision)
    ensure(result.changes === 1, '插件数据已经改变，请刷新后重试', 409, 'CONFLICT')
  }

  touch(id: string, revision: number) {
    const result = this.db.prepare('UPDATE plugins SET revision=revision+1 WHERE id=? AND revision=?').run(id, revision)
    ensure(result.changes === 1, '插件数据已经改变，请刷新后重试', 409, 'CONFLICT')
  }

  data(id: string): Data {
    const row = this.db.prepare('SELECT data FROM plugins WHERE id=?').get(id)!
    return JSON.parse(String(row.data))
  }

  reminders(id:string):Reminder[] {
    return this.db.prepare('SELECT id,at,payload FROM reminders WHERE plugin=? ORDER BY at,id').all(id)
      .map(r=>({id:String(r.id),at:new Date(Number(r.at)).toISOString(),event:JSON.parse(String(r.payload))}))
  }

  private applyReminders(id:string,changes:ReminderChange[]=[]) {
    if (!changes.length) return
    for (const item of changes) {
      if (item.at===null) this.db.prepare('DELETE FROM reminders WHERE plugin=? AND id=?').run(id,item.id)
      else this.db.prepare('INSERT OR REPLACE INTO reminders VALUES (?,?,?,?)').run(id,item.id,Date.parse(item.at),JSON.stringify(item.event))
    }
    ensure(Number(this.db.prepare('SELECT count(*) n FROM reminders WHERE plugin=?').get(id)!.n)<=256,'最多保留 256 个提醒')
  }

  deliverDue(id:string) {
    const due=this.db.prepare('SELECT id,payload FROM reminders WHERE plugin=? AND at<=? ORDER BY at,id LIMIT 32').all(id,Date.now())
    if (!due.length) return false
    this.transaction(()=>{
      const insert=this.db.prepare('INSERT INTO events(pluginId,jobId,createdAt,payload) VALUES (?,?,?,?)')
      for (const row of due) {
        insert.run(id,'@reminder',new Date().toISOString(),row.payload)
        this.db.prepare('DELETE FROM reminders WHERE plugin=? AND id=?').run(id,row.id)
      }
      this.db.exec('DELETE FROM events WHERE id <= (SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET 500)')
    })
    return true
  }

  commitAction(id:string,revision:number,data:string|undefined,events:JobEvent[],delivery?:Delivery,reminders?:ReminderChange[]) {
    this.transaction(()=>{
      this.applyReminders(id,reminders)
      this.privateData.commit(id)
      if(data!==undefined) this.change(id,'data',data,revision)
      else this.touch(id,revision)
      if(delivery) this.flows.finish(delivery.id)
      this.flows.enqueue(id,events,delivery?.path)
    })
  }

  commitJob(id: string, job: string, events: JobEvent[], revision: number, triggers:JobEvent[], data?: string, storage=this.privateData,reminders:ReminderChange[]=[]) {
    this.transaction(() => {
      this.applyReminders(id,reminders)
      if (data===undefined && (storage.dirty(id)||reminders.length)) this.touch(id,revision)
      storage.commit(id)
      if (data !== undefined) this.change(id, 'data', data, revision)
      this.flows.enqueue(id,triggers)
      if (events.length) {
        const insert = this.db.prepare('INSERT INTO events(pluginId,jobId,createdAt,payload) VALUES (?,?,?,?)')
        const now = new Date().toISOString()
        for (const event of events) insert.run(id, job, now, JSON.stringify(event))
        this.db.exec('DELETE FROM events WHERE id <= (SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET 500)')
      }
    })
  }

  events(unread = false): Notification[] {
    return this.db.prepare('SELECT * FROM events ' + (unread ? 'WHERE seen=0 ' : '') + 'ORDER BY id DESC').all()
      .map(row => ({ ...JSON.parse(String(row.payload)), id: Number(row.id), pluginId: row.pluginId,
        jobId: row.jobId, createdAt: row.createdAt, read: !!row.seen }))
  }

  acknowledge(id: number) {
    ensure(Number.isSafeInteger(id) && id > 0, '无效事件 ID')
    ensure(this.db.prepare('UPDATE events SET seen=1 WHERE id=?').run(id).changes, '未找到事件', 404, 'NOT_FOUND')
  }

  close() {
    this.db.close()
    this.lease.close()
  }
}
