import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { MAX_FILE, STORAGE_QUOTA, type Manifest, type StorageUsage } from '@pc/protocol'
import { ensure } from './errors.ts'

const MiB=1024*1024
const fileBucket='@files'
const cacheBucket='@cache'
const collection=/^[a-z][a-z0-9-]{0,47}$/
const text=(v:unknown,max:number):v is string=>typeof v==='string' && v.length<=max && !v.includes('\0')
const natural=(v:unknown,max:number):v is number=>Number.isSafeInteger(v) && Number(v)>=0 && Number(v)<=max
const object=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==='object' && !Array.isArray(v)

export function filePath(key:unknown):asserts key is string {
  ensure(text(key,320) && !/[\\:\x00-\x1f\x7f]/.test(key) && key.split('/').every(part=>part && part!=='.' && part!=='..' && part.length<=128),
    '文件名无效，请使用相对路径')
}
function fileArea(path:string) { return path.startsWith('cache/')?cacheBucket:fileBucket }

export interface Item {
  bucket:string
  key:string
  value:string
  idx:string
  content:string
  size:number
  updatedAt:string
}
const columns='bucket,key,value,idx,content,size,updatedAt'
const recordSize=(r:Pick<Item,'value'|'idx'|'content'>)=>Buffer.byteLength(r.value)+Buffer.byteLength(r.idx)+Buffer.byteLength(r.content)
const maxRows=50000
export function checkItems(items:Item[]|undefined) {
  if (!items) return
  const keys=new Set<string>()
  let bytes=0
  ensure(Array.isArray(items) && items.length<=maxRows,'备份记录过多')
  for (const r of items) {
    ensure(object(r) && Object.keys(r).length===7 && text(r.bucket,48) && text(r.key,320) && r.key.length &&
      text(r.idx,256) && text(r.content,16384) && typeof r.value==='string' && natural(r.size,MAX_FILE) &&
      text(r.updatedAt,32) && Number.isFinite(Date.parse(r.updatedAt)),'无效的私有数据')
    const id=r.bucket+'/'+r.key
    ensure(!keys.has(id),'备份包含重复记录')
    keys.add(id)
    if (r.bucket===fileBucket) {
      filePath(r.key)
      const value=Buffer.from(r.value,'base64')
      ensure(!r.idx && !r.content && fileArea(r.key)===fileBucket && value.length===r.size && value.toString('base64')===r.value,'备份附件无效')
    } else {
      ensure(collection.test(r.bucket) && r.size===recordSize(r) && r.size<=256*1024,'备份数据集合无效')
      let data:unknown
      try {data=JSON.parse(r.value)} catch {ensure(false,'记录格式错误')}
      ensure(object(data),'记录必须是对象')
    }
    bytes+=r.size
  }
  ensure(bytes<=STORAGE_QUOTA,'备份超过插件空间限制')
}

// The main database is never exposed to plugins. A connection-local overlay
// allows read-your-writes without holding a database lock while awaiting a VM.
export class PrivateStore {
  private db:DatabaseSync
  private suffix:string
  constructor(db:DatabaseSync,runId?:string) {
    this.db=db
    this.suffix=runId ? '#'+runId : ''
    if (runId) return
    db.exec('CREATE TABLE IF NOT EXISTS items(plugin TEXT NOT NULL,bucket TEXT NOT NULL,key TEXT NOT NULL,'+
      'value TEXT NOT NULL,idx TEXT NOT NULL,content TEXT NOT NULL,size INTEGER NOT NULL,updatedAt TEXT NOT NULL,UNIQUE(plugin,bucket,key));'+
      'CREATE INDEX IF NOT EXISTS item_order ON items(plugin,bucket,idx,key);'+
      'CREATE VIRTUAL TABLE IF NOT EXISTS item_text USING fts5(content,tokenize=trigram);'+
      "CREATE TRIGGER IF NOT EXISTS items_ai AFTER INSERT ON items WHEN new.content<>'' BEGIN INSERT INTO item_text(rowid,content) VALUES(new.rowid,new.content); END;"+
      "CREATE TRIGGER IF NOT EXISTS items_ad AFTER DELETE ON items WHEN old.content<>'' BEGIN DELETE FROM item_text WHERE rowid=old.rowid; END;"+
      'CREATE TEMP TABLE pending(plugin TEXT,bucket TEXT,key TEXT,value TEXT,idx TEXT,content TEXT,size INTEGER,updatedAt TEXT,PRIMARY KEY(plugin,bucket,key));')
  }

  usage(id:string):StorageUsage {
    const row=this.db.prepare("SELECT count(*) FILTER(WHERE bucket='@files') files,"+
      "coalesce(sum(size) FILTER(WHERE bucket='@files'),0) fileBytes,coalesce(sum(size) FILTER(WHERE bucket='@cache'),0) cacheBytes,"+
      "count(*) FILTER(WHERE bucket NOT IN ('@files','@cache')) records,coalesce(sum(size) FILTER(WHERE bucket NOT IN ('@files','@cache')),0) recordBytes FROM items WHERE plugin=?").get(id)!
    return {...row,quota:STORAGE_QUOTA} as unknown as StorageUsage
  }

  snapshot(id:string) {
    const rows=this.db.prepare('SELECT '+columns+' FROM items WHERE plugin=? AND bucket<>? ORDER BY bucket,key').all(id,cacheBucket)
    return rows.length?rows as unknown as Item[]:undefined
  }

  restore(id:string,items:Item[]=[]) {
    this.db.prepare('DELETE FROM items WHERE plugin=?').run(id)
    const insert=this.db.prepare('INSERT INTO items VALUES(?,?,?,?,?,?,?,?)')
    for (const r of items) insert.run(id,r.bucket,r.key,r.value,r.idx,r.content,r.size,r.updatedAt)
  }

  clearCache(id:string) { this.db.prepare('DELETE FROM items WHERE plugin=? AND bucket=?').run(id,cacheBucket) }
  // Background workers share committed rows, never another invocation's overlay.
  fork(runId:string) { return new PrivateStore(this.db,runId) }
  dirty(id:string) { return !!this.db.prepare('SELECT 1 FROM pending WHERE plugin=? LIMIT 1').get(id+this.suffix) }
  discard(id:string) { this.db.prepare('DELETE FROM pending WHERE plugin=?').run(id+this.suffix) }

  remove(id:string,path:string) {
    filePath(path)
    const bucket=fileArea(path)
    ensure(this.row(id,bucket,path)!=null,'文件不存在',404,'NOT_FOUND')
    this.stage(id,bucket,path,null,0)
  }

  // Called from the same transaction that validates the revision and commits data/events.
  commit(id:string) {
    if (!this.dirty(id)) return
    this.db.prepare('DELETE FROM items WHERE plugin=? AND (bucket,key) IN (SELECT bucket,key FROM pending WHERE plugin=?)').run(id,id+this.suffix)
    this.db.prepare('INSERT INTO items SELECT ?,'+columns+' FROM pending WHERE plugin=? AND value IS NOT NULL').run(id,id+this.suffix)
    const {bytes,count}=this.db.prepare('SELECT sum(size) bytes,count(*) count FROM items WHERE plugin=?').get(id)!
    ensure(Number(bytes)<=STORAGE_QUOTA && Number(count)<=maxRows,'插件私有空间已满',413,'QUOTA')
    this.discard(id)
  }

  private row(id:string,bucket:string,key:string) {
    const find=(table:'pending'|'items')=>this.db.prepare('SELECT value FROM '+table+' WHERE plugin=? AND bucket=? AND key=?').get(table==='pending'?id+this.suffix:id,bucket,key)
    return (find('pending') ?? find('items'))?.value as string|null|undefined
  }

  private stage(id:string,bucket:string,key:string,value:string|null,size:number,idx='',content='') {
    id+=this.suffix
    const bytes=this.db.prepare('SELECT coalesce(sum(size),0) AS bytes FROM pending WHERE plugin=? AND NOT (bucket=? AND key=?)').get(id,bucket,key)!.bytes
    ensure(Number(bytes)+size<=STORAGE_QUOTA,'本次写入超过空间上限',413,'QUOTA')
    const updatedAt=new Date().toISOString()
    this.db.prepare('INSERT OR REPLACE INTO pending VALUES(?,?,?,?,?,?,?,?)').run(id,bucket,key,value,idx,content,size,updatedAt)
    return {path:key,size,updatedAt}
  }

  upload(id:string,path:string,data:Buffer,replace=false) {
    filePath(path)
    const bucket=fileArea(path)
    ensure(data.length<=MAX_FILE,'单个文件不能超过 16 MiB',413)
    ensure(replace || this.row(id,bucket,path)==null,'同名文件已存在',409,'CONFLICT')
    return this.stage(id,bucket,path,data.toString('base64'),data.length)
  }

  download(id:string,path:string) {
    filePath(path)
    const value=this.row(id,fileArea(path),path)
    ensure(value!=null,'文件不存在',404,'NOT_FOUND')
    return Buffer.from(value,'base64')
  }

  list(id:string,options:unknown) { return this.query(id,null,options) }

  private query(id:string,bucket:string|null,options:unknown={}) {
    ensure(object(options),'无效的查询参数')
    const {prefix='',index,search='',offset=0,limit=50,descending=false}=options
    ensure(text(prefix,320) && (index===undefined||text(index,256)) && text(search,256) && natural(offset,maxRows) &&
      natural(limit,200) && limit>0 && typeof descending==='boolean','无效的查询条件')
    const args:SQLInputValue[]=[id]
    let where='plugin=?'
    if (bucket) {where+=' AND bucket=?';args.push(bucket)}
    else where+=" AND bucket IN ('@files','@cache')"
    if (prefix) {where+=' AND instr(key,?)=1';args.push(prefix)}
    if (index!==undefined) {where+=' AND idx=?';args.push(index)}
    const projection=bucket?'key,value,idx AS "index",updatedAt':'key AS path,size,updatedAt'
    let base='SELECT '+projection+' FROM items i WHERE '+where
    const pending=this.dirty(id)
    const bindings=[...args]
    if (pending) {
      base+=' AND NOT EXISTS (SELECT 1 FROM pending p WHERE p.plugin=? AND p.bucket=i.bucket AND p.key=i.key)'
      bindings.push(id+this.suffix)
    }
    if (search) {
      if (Array.from(search).length>=3) {
        base+=' AND rowid IN (SELECT rowid FROM item_text WHERE item_text MATCH ?)'
        bindings.push('"'+search.replaceAll('"','""')+'"')
      } else {base+=' AND instr(lower(content),lower(?))>0';bindings.push(search)}
    }
    if (pending) {
      base+=' UNION ALL SELECT '+projection+' FROM pending WHERE value IS NOT NULL AND '+where
      bindings.push(id+this.suffix,...args.slice(1))
      if (search) {base+=' AND instr(lower(content),lower(?))>0';bindings.push(search)}
    }
    const dir=descending?' DESC':' ASC'
    base+=' ORDER BY '+(bucket?'"index"'+dir+',key':'path')+dir+' LIMIT ? OFFSET ?'
    const out:unknown[]=[]
    let bytes=0
    for (const row of this.db.prepare(base).iterate(...bindings,limit,offset)) {
      if (bucket) {
        bytes+=Buffer.byteLength(String(row.value))
        ensure(bytes<=2*MiB,'查询结果过大，请减少 limit')
        out.push({...row,value:JSON.parse(String(row.value))})
      } else out.push(row)
    }
    return out
  }

  invoke(manifest:Manifest,writable:boolean,raw:string) {
    const {id,permissions}=manifest
    const req=JSON.parse(raw)
    ensure(object(req),'无效的数据请求')
    const {op,key,area,value,options={}}=req
    const files=area==='files'
    ensure(files?permissions.includes('files'):area==='db' && permissions.includes('database'),'未授权存储')
    const bucket=files?fileBucket:req.collection
    ensure(typeof bucket==='string' && (files || collection.test(bucket)),'无效集合名')
    if (op==='query') return this.query(id,files?null:bucket,options)
    ensure(text(key,320) && key.length && object(options),'无效记录参数')
    if (files) filePath(key)
    const target=files?fileArea(key):bucket
    if (op==='get') {
      if (!files) return JSON.parse(this.row(id,target,key) ?? 'null')
      const {offset=0,length=512*1024,encoding='utf8'}=options
      ensure(natural(offset,MAX_FILE) && natural(length,512*1024) && (encoding==='base64'||encoding==='utf8'),'读取范围无效')
      const content=this.download(id,key)
      ensure(options.length!==undefined || content.length-offset<=length,'文件超过 512 KiB，请指定 offset 和 length 分段读取')
      return content.subarray(offset,offset+length).toString(encoding)
    }
    ensure(writable,'只读调用不能写入')
    if (op==='remove') {
      if (this.row(id,target,key)==null) return false
      this.stage(id,target,key,null,0)
      return true
    }
    ensure(op==='put','未知存储操作')
    if (files) {
      const {encoding='utf8'}=options
      ensure(typeof value==='string' && (encoding==='base64'||encoding==='utf8'),'无效文件内容')
      const buf=Buffer.from(value,encoding)
      ensure(encoding!=='base64'||buf.toString('base64')===value,'无效 base64')
      return this.upload(id,key,buf,true)
    }
    const {index='',text:content=''}=options
    ensure(object(value) && text(index,256) && text(content,16384),'记录或索引无效')
    const row={value:JSON.stringify(value),idx:index,content}
    const size=recordSize(row)
    ensure(size<=256*1024,'单条记录不能超过 256 KiB')
    this.stage(id,target,key,row.value,size,index,content)
    return null
  }
}
