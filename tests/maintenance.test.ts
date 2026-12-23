import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { strToU8, strFromU8, zipSync, unzipSync } from 'fflate'
import { API, newerVersion, type Instance, type Manifest } from '../packages/protocol/index.ts'
import { buildServer } from '../apps/server/app.ts'
import { decodeBackup, encodeBackup } from '../apps/server/backup.ts'

const example = readFileSync('dist/example.zip')
const initialVersion = JSON.parse(strFromU8(unzipSync(example)['manifest.json'])).version
const route = '/plugins/personal.notes'
const binary = {'content-type':'application/octet-stream'}
const migration = `export function migrate({from,to,data,settings,widgets}) {
  if (from!==1 || to!==2) throw new Error("不支持此版本")
  for (const note of data.notes ?? []) note.body += " 已迁移"
  settings.paper = 'sky'
  for (const w of widgets) w.config.scope='pinned'
  return {data,settings,widgets}
}`
function pack(source=migration,version='1.10.0',dataVersion=2) {
  const files = unzipSync(example)
  const manifest: Manifest = JSON.parse(strFromU8(files['manifest.json']))
  files['manifest.json'] = strToU8(JSON.stringify({...manifest,version,dataVersion}))
  files['backend.mjs'] = strToU8(strFromU8(files['backend.mjs'])+'\n'+source)
  return Buffer.from(zipSync(files))
}
function widget(): Instance {
  return {id:crypto.randomUUID(),pluginId:'personal.notes',type:'list',x:0,y:0,w:9,h:6,config:{scope:'all'},responsive:{medium:{full:true}}}
}

async function setup(t:TestContext) {
  const tmp = mkdtempDisposableSync(join(tmpdir(),'pc-update-'))
  const options = {dataDir:tmp.path}
  let app = await buildServer(options)
  t.after(async()=>{await app.close(); tmp.remove()})
  async function api(method:'GET'|'POST'|'PUT'|'DELETE',path:string,payload?:object|Buffer,status=200,extra:Record<string,string>={}) {
    const result = await app.inject({url:API+path,method,payload,
      headers:{'x-pc-client':'1',...(Buffer.isBuffer(payload)?{'content-type':'application/zip'}:{}),...extra}})
    assert.equal(result.statusCode,status,result.body.slice(0,240))
    return result.headers['content-type'] === 'application/octet-stream' ? result.rawPayload : result.json()
  }
  const inspect = (bytes:Buffer) => api('POST','/packages/inspect',bytes)
  const install = async (bytes=example,status=200) => api('POST','/packages/install',bytes,status,{'x-pc-digest':(await inspect(bytes)).digest})
  const update = async (bytes:Buffer,status=200,extra:Record<string,string>={}) => {
    const {current,digest} = await inspect(bytes)
    return api('POST','/packages/update',bytes,status,{'x-pc-confirm':'update','x-pc-revision':String(current.revision),'x-pc-digest':digest,...extra})
  }
  const preview = (bytes:Buffer,status=200) => api('POST','/backup/inspect',bytes,status,binary)
  const restore = async (bytes:Buffer,status=200,extra:Record<string,string>={}) => {
    const {version,digest} = await preview(bytes)
    return api('POST','/backup/restore',bytes,status,{...binary,'x-pc-confirm':'restore','x-pc-version':version,'x-pc-digest':digest,...extra})
  }
  const read = async () => (await api('POST',route+'/resources/list',{})).result
  const note = async (body='旧数据') => api('POST',route+'/actions/create',{body,pinned:true})
  const restart = async () => {await app.close();app=await buildServer(options)}
  return {api,install,update,inspect,read,note,restart,restore,preview}

}

function library(id='demo.library',version='1.0.0',asset='assets/labels.json',migration='') {
  const cap={id:'items',title:'记录',description:'查询或写入',inputSchema:{type:'object'},outputSchema:{type:'object'}}
  const m:Manifest={apiVersion:1,version,id,name:'资料',description:'临时资料库',icon:'folder',permissions:['files','database'],
    contributes:{resources:[cap],actions:[{...cap,risk:'write'}]}}
  const source=`
    export const resources={async items(input,{db,files}){
      if (input.write) await files.write('bad','invalid')
      if (input.file) return {content:await files.read(input.file,{encoding:'base64'})}
      return {list:await db.query('notes',input.options),files:await files.list()}
    }}
    export const actions={async items({key,title,fail,path},{files,db}){
      await db.put('notes',key,{title},{index:'book',text:title})
      await files.write(path??'docs/'+key,title)
      await files.write('cache/tmp','discard')
      if (fail) return false
      return {latest:await db.get('notes',key),list:await db.query('notes',{search:title}),files:await files.list('docs/')}
    }}
  `
  if (migration) m.dataVersion=2
  return Buffer.from(zipSync({'manifest.json':strToU8(JSON.stringify(m)),'backend.mjs':strToU8(source+migration),[asset]:strToU8('{"title":"示例"}')}))
}

test('迁移时对集合和附件的写入随整次更新提交或回滚',async t=>{
  const {api,install,update}=await setup(t)
  await install(library())
  const base='/plugins/demo.library'
  const migrate=(end:string)=>library('demo.library','2.0.0','assets/labels.json',`
    export async function migrate({data,settings,widgets},{db,files}){
      await db.put('notes','v2',{title:'已升级'})
      await files.write('docs/version','2')
      ${end}
    }`)
  await update(migrate('throw new Error("失败")'),422)
  assert.equal((await api('GET',base+'/usage')).records,0)
  await update(migrate('return {data,settings,widgets}'))
  assert.equal((await api('GET',base+'/usage')).files,1)
  const state=await api('GET','/state')
  await api('POST',base+'/rollback',{revision:state.plugins[0].revision,version:state.version},200,{'x-pc-confirm':'rollback'})
  assert.equal((await api('GET',base+'/usage')).records,0)
  assert.equal((await api('GET',base+'/usage')).files,0)
})

test('私有文件和数据库按插件隔离，读写事务、全文搜索、分页、备份及回滚',async t=>{
  const {api,install,restart,restore,preview,update}=await setup(t)
  const path='/plugins/demo.library'
  const read=async(options={},plugin=path)=>(await api('POST',plugin+'/resources/items',{options})).result
  const put=async(key:string,title:string,status=200,extra={})=>(await api('POST',path+'/actions/items',{key,title,...extra},status)).result
  await install(library())
  await install(library('demo.sibling'))
  const first=await put('a','无穷级数')
  assert.equal(first.latest.title,'无穷级数')
  assert.equal(first.files.length,1)
  assert.equal(first.list.length,1)
  await put('b','无穷级数进阶')
  assert.equal((await read({search:'无穷级',index:'book',limit:1,offset:1})).list[0].key,'b')
  assert.equal((await read({search:'级数'})).list.length,2)
  assert.deepEqual(await read({},'/plugins/demo.sibling'),{list:[],files:[]})
  await api('POST',path+'/resources/items',{write:true},422)
  await put('a','不应提交',502,{fail:true})
  await put('z','异常',422,{path:'../private'})
  assert.equal((await read()).list[0].value.title,'无穷级数')
  const usage=await api('GET',path+'/usage')
  assert.equal(usage.cacheBytes,7)
  assert.equal(usage.records,2)
  const bytes=await api('GET','/backup')
  const {archive}=decodeBackup(bytes,'test')
  assert.equal(archive.plugins[0].items?.length,4)
  archive.plugins[0].items![0].key='../bad'
  await preview(encodeBackup(archive),400)
  await update(library('demo.library','1.1.0'))
  assert.equal((await api('GET',path+'/usage')).cacheBytes,0)
  await put('c','全新版本')
  await restart()
  assert.equal((await read()).list.length,3)
  const state=await api('GET','/state')
  await api('POST',path+'/rollback',{revision:state.plugins[0].revision,version:state.version},200,{'x-pc-confirm':'rollback'})
  assert.equal((await read()).list.length,2)
  await put('a','更新后的记录')
  assert.equal((await read({search:'无穷级'})).list.length,1)
  await restore(bytes)
  assert.equal((await read({search:'无穷级'})).list.length,2)
  assert.equal((await read()).files.length,2)
  await api('DELETE',path)
  await install(library())
  assert.equal((await read()).list.length,2)
})

test('附件二进制传输、缓存清理、资源校验和权限撤销',async t=>{
  const {api,install}=await setup(t)
  const path='/plugins/demo.library'
  await api('POST','/packages/inspect',library('demo.invalid','1.0.0','assets/evil.html'),400)
  const [p]=(await install(library())).plugins
  const asset=path+'/'+p.digest+'/assets/labels.json'
  assert.equal((await api('GET',asset)).title,'示例')
  await api('GET',path+'/wrong/assets/labels.json',undefined,404)
  const headers={'x-pc-digest':p.digest,...binary}
  const file=path+'/files?path='+encodeURIComponent('docs/测试.bin')
  const content=Buffer.from([0,1,2,255])
  await api('PUT',file,content,409,binary)
  await api('PUT',file,content,200,headers)
  await api('PUT',file,content,409,headers)
  await api('GET',file,undefined,403,{...headers,'x-pc-agent':'1'})
  assert.deepEqual(await api('GET',file,undefined,200,headers),content)
  assert.equal((await api('POST',path+'/resources/items',{file:'docs/测试.bin'})).result.content,content.toString('base64'))
  await api('PUT',path+'/files?path=cache/tmp',content,200,headers)
  const confirm={'x-pc-digest':p.digest,'x-pc-confirm':'destructive'}
  await api('DELETE',path+'/files/cache',undefined,200,confirm)
  assert.equal((await api('GET',path+'/usage')).cacheBytes,0)
  await api('DELETE',file,undefined,403,{'x-pc-digest':p.digest})
  await api('DELETE',file,undefined,200,confirm)
  await api('GET',file,undefined,404,headers)
  const policy=await api('GET',path+'/permissions')
  await api('PUT',path+'/permissions',{...policy,revoked:['database','files']},200,{'x-pc-confirm':'permissions'})
  await api('GET',asset,undefined,409)
  await api('PUT',file,content,409,headers)
})

test('更新需确认、版本递增与并发校验，迁移错误、无效结果和启动失败保持旧实例可用',async t=>{
  const {api,install,update,read,note} = await setup(t)
  await install()
  await note()
  await api('PUT','/dashboard',{revision:0,widgets:[widget()]})
  const before = await api('GET','/state')
  assert.equal(newerVersion('1.10.0','1.9.99'),true)
  await update(example,409)
  await update(pack(),403,{'x-pc-confirm':'install'})
  await update(pack(),409,{'x-pc-digest':'wrong'})
  await update(pack(),409,{'x-pc-revision':'1'})
  await update(pack(''),422)
  await update(pack('export function migrate({data}) {data.notes=[];throw new Error("失败")}'),422)
  await update(pack('export const migrate=({data,settings})=>({data,settings,widgets:[]})'),400)
  await update(pack(migration.replace("'sky'","'invalid'")),400)
  await update(pack('throw new Error("加载失败")','1.1.0',1),422)
  assert.deepEqual(await api('GET','/state'),before)
  assert.equal((await read())[0].body,'旧数据')
  await note('还能写入')
  assert.equal((await read()).length,2)
})

test('迁移覆盖多个主页，回滚跨重启保留新位置和其他插件，可恢复回滚前的库',async t=>{
  const {api,install,update,read,note,restart,restore} = await setup(t)
  await install()
  await note()
  await install(readFileSync('dist/standard/todo.zip'))
  await api('POST','/plugins/personal.todo/actions/create',{title:'其他插件'})
  const id = crypto.randomUUID()
  await api('POST','/dashboards',{id,name:'工作'})
  for (const key of ['home',id]) await api('PUT','/dashboard',{id:key,revision:0,widgets:[widget()]})
  const state = await update(pack())
  assert.equal(state.plugins[0].settings.paper,'sky')
  assert.equal(state.plugins[0].rollback.version,initialVersion)
  assert.equal((await read())[0].body,'旧数据 已迁移')
  for (const b of state.dashboards) assert.equal(b.widgets[0].config.scope,'pinned')
  state.dashboard.widgets[0].y=6
  await api('PUT','/dashboard',state.dashboard)
  await note('新版本内容')
  await restart()
  const {version,plugins:[p]} = await api('GET','/state')
  const headers = {'x-pc-confirm':'rollback'}
  await api('POST',route+'/rollback',{version,revision:p.revision},403)
  await api('POST',route+'/rollback',{version:state.version,revision:p.revision},409,headers)
  const old = await api('POST',route+'/rollback',{version,revision:p.revision},200,headers)
  assert.equal(old.plugins[0].rollback,undefined)
  assert.equal(old.dashboard.widgets[0].y,6)
  assert.equal(old.plugins[0].settings.paper,'butter')
  assert.equal(old.recovery.reason,'rollback')
  const tasks = await api('POST','/plugins/personal.todo/resources/tasks',{})
  assert.match(JSON.stringify(tasks.result),/其他插件/)
  for (const b of old.dashboards) assert.equal(b.widgets[0].config.scope,'all')
  assert.deepEqual((await read()).map((n:{body:string})=>n.body),['旧数据'])
  const bytes = await api('GET','/backup?recovery=1')
  const recovered = await restore(bytes)
  assert.equal(recovered.plugins[0].rollback.version,initialVersion)
  assert.equal(recovered.dashboard.widgets[0].y,6)
  assert.equal((await read()).length,2)
})

test('停用更新保持停用，卸载后保留数据版本，拒绝旧包读取新版数据',async t=>{
  const {api,install,update,note,read,restart} = await setup(t)
  await install()
  await note()
  await api('PUT',route+'/enabled',{enabled:false})
  const snapshot = await update(pack())
  assert.equal(snapshot.plugins[0].enabled,false)
  await api('POST',route+'/resources/list',{},409)
  await api('DELETE',route)
  await restart()
  await install(example,409)
  await install(pack())
  assert.equal((await read())[0].body,'旧数据 已迁移')
})

test('跨库恢复包含已卸载插件及事件，损坏、过期、未确认或启动失败均保持原库',async t=>{
  const source = await setup(t)
  await source.install()
  await source.note('来自备份')
  await source.api('DELETE',route)
  await source.install(readFileSync('dist/standard/todo.zip'))
  await source.api('POST','/dashboards',{name:'我的主页'})
  const bytes = await source.api('GET','/backup')
  const {archive} = decodeBackup(bytes,'')
  archive.events.push({id:10,pluginId:'personal.todo',jobId:'check',type:'reminder',createdAt:new Date().toISOString(),title:'到期',read:true})
  const valid = encodeBackup(archive)
  const {api,install,note,read,preview,restore,restart} = await setup(t)
  await install()
  await note('原库')
  const info = await preview(valid)
  assert.equal(info.retained,1)
  const broken = Buffer.from(valid)
  broken[broken.length-3] ^= 1
  await preview(broken,400)
  await preview(encodeBackup({...archive,dashboards:[]}),400)
  await restore(valid,403,{'x-pc-confirm':'no'})
  await restore(valid,409,{'x-pc-digest':'changed'})
  await note('后来写入')
  await restore(valid,409,{'x-pc-version':info.version})
  archive.plugins[1].bundle!.backend='throw new Error("不能启动")'
  await restore(encodeBackup(archive),422)
  assert.equal((await read()).length,2)
  await api('GET','/backup?recovery=1',undefined,404)
  const restored = await restore(valid)
  assert.equal(restored.dashboards[1].name,'我的主页')
  assert.equal(restored.plugins[0].manifest.id,'personal.todo')
  const auto = await api('GET','/backup?recovery=1')
  await restart()
  assert.equal((await api('GET','/events'))[0].read,true)
  await install()
  assert.equal((await read())[0].body,'来自备份')
  await restore(auto)
  assert.equal((await read()).length,2)
})

test('旧库插件原始数据、设置和版本在新增列后可继续升级，兼容性错误不改库',async t=>{
  const tmp = mkdtempDisposableSync(join(tmpdir(),'pc-legacy-'))
  const { DatabaseSync } = await import('node:sqlite')
  const { inspect } = await import('../apps/server/packages.ts')
  const { bundle } = await inspect(example)
  const db = new DatabaseSync(join(tmp.path,'center.sqlite'))
  db.exec("CREATE TABLE plugins(id TEXT PRIMARY KEY,bundle TEXT,enabled INTEGER NOT NULL,settings TEXT NOT NULL,data TEXT NOT NULL DEFAULT '{}',revision INTEGER NOT NULL DEFAULT 1)")
  db.prepare('INSERT INTO plugins VALUES (?,?,1,?,?,7)').run(bundle.manifest.id,JSON.stringify(bundle),
    JSON.stringify({paper:'mint',timestamps:true}),JSON.stringify({notes:[]}))
  db.close()
  const app = await buildServer({dataDir:tmp.path})
  t.after(async()=>{await app.close();tmp.remove()})
  const headers={'x-pc-client':'1'}
  const state = (await app.inject({url:API+'/state',headers})).json()
  assert.equal(state.plugins[0].revision,7)
  assert.equal(state.plugins[0].settings.paper,'mint')
  const bytes = pack()
  const reply = await app.inject({method:'POST',url:API+'/packages/update',payload:bytes,
    headers:{...headers,'content-type':'application/zip','x-pc-confirm':'update','x-pc-revision':'7','x-pc-digest':(await inspect(bytes)).bundle.digest}})
  assert.equal(reply.statusCode,200)
  assert.equal(reply.json().plugins[0].revision,8)
})

test('磁贴类型变更不会静默删除实例，更新时拒绝无效数据版本',async t=>{
  const {api,install,update} = await setup(t)
  await install()
  const w = widget()
  await api('PUT','/dashboard',{revision:0,widgets:[w]})
  const files = unzipSync(example)
  const m:Manifest = JSON.parse(strFromU8(files['manifest.json']))
  m.version='1.0.3'
  m.contributes.widgets=m.contributes.widgets?.filter(item=>item.id!==w.type)
  files['manifest.json']=strToU8(JSON.stringify(m))
  await update(Buffer.from(zipSync(files)),409)
  await api('POST','/packages/inspect',pack(migration,'1.0.1',0),400)
  assert.deepEqual((await api('GET','/dashboard')).widgets,[w])
  assert.equal((await api('GET',route)).manifest.version,initialVersion)
})

test('更新、回滚与恢复备份都沿用本机撤销记录',async t=>{
  const {api,install,update,restore,restart}=await setup(t)
  await install()
  const bytes=await api('GET','/backup')
  const path=route+'/permissions'
  await api('PUT',path,{...await api('GET',path),revoked:['storage'],agent:[]},200,{'x-pc-confirm':'permissions'})
  await update(pack(),403)
  await update(pack('','1.1.0',1))
  const {plugins,version}=await api('GET','/state')
  assert.equal(plugins[0].enabled,false)
  await api('POST',route+'/rollback',{version,revision:plugins[0].revision},200,{'x-pc-confirm':'rollback'})
  await api('PUT',route+'/enabled',{enabled:true},403)
  await restore(bytes)
  await restart()
  assert.equal((await api('GET',route)).enabled,false)
  assert.deepEqual((await api('GET',path)).agent,[])
  await api('PUT',route+'/enabled',{enabled:true},403)
})
