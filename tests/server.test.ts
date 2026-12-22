import { DatabaseSync } from 'node:sqlite'
import { parseManifest } from '../apps/server/validation.ts'
import test from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { zipSync, strToU8 } from 'fflate'
import { buildServer } from '../apps/server/app.ts'
import { API, firstSpace } from '../packages/protocol/index.ts'
import type { Instance, Manifest } from '../packages/protocol/index.ts'

const example = readFileSync('dist/example.zip')
const headers = { 'x-pc-client': '1' }
const route = '/plugins/personal.notes'
async function setup(t: TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'pc-server-'))
  const dataDir = temp.path
  let app = await buildServer({ dataDir })
  t.after(async () => { await app.close(); temp.remove() })
  const api = async (method: 'GET'|'POST'|'PUT'|'DELETE', path: string, payload?: object | Buffer,
    expected = 200, extra: Record<string, string> = {}) => {
    const response = await app.inject({
      method, url: API + path, payload,
      headers: { ...headers, ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/zip' } : {}), ...extra }
    })
    assert.equal(response.statusCode, expected, response.body.slice(0, 300))
    return response.json()
  }
  const install = async (buf = example, status = 200) => {
    const info = await api('POST', '/packages/inspect', buf)
    return api('POST', '/packages/install', buf, status, { 'x-pc-digest': info.digest })
  }
  return {
    api, install, app,
    restart: async () => { await app.close(); app = await buildServer({ dataDir }) }
  }
}

function tile(): Instance {
  return { id: randomUUID(), pluginId: 'personal.notes', type: 'list', x: 0, y: 0, w: 8, h: 5, config: { scope: 'all' } }
}

test('同一数据目录只允许一个服务运行，关闭后锁自动释放', async () => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'pc-lease-'))
  const options = { dataDir: tmp.path }
  const first = await buildServer(options)
  try { await assert.rejects(buildServer(options), /锁定数据目录/) }
  finally { await first.close() }
  const next = await buildServer(options)
  await next.close()
  tmp.remove()
})

const todoZip = readFileSync('dist/standard/todo.zip')
const monitorZip = readFileSync('dist/standard/monitor.zip')
const tasks = '/plugins/personal.todo/'
async function eventually(ready: () => Promise<boolean>) {
  for (let i = 0; i < 120; i++) {
    if (await ready()) return
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  assert.fail('等待后台任务超时')
}

test('待办组合查询、时区、翻页、乐观锁与删除确认', async t => {
  const { api, install } = await setup(t)
  await install(todoZip)
  const call = async (key: string, body: object) => (await api('POST', tasks + key, body)).result
  const first = await call('actions/create', { title: ' 看书 ', project:'学习', priority:'high', dueAt:'2027-02-01T10:00:00+08:00' })
  assert.equal(first.dueAt,'2027-02-01T02:00:00.000Z')
  await call('actions/create', { title:'看书', project:'工作' })
  const second = await call('actions/create', { title:'还书', project:'学习', priority:'high', dueAt:'2027-02-01T03:00:00Z' })
  const query = { query:'书', project:'学习', priority:'high', from:first.dueAt, limit:1 }
  const page = await call('resources/tasks',query)
  assert.equal(page.total,2)
  assert.equal(page.items[0].title,'看书')
  assert.equal((await call('resources/tasks',{...query,offset:1})).items[0].id,second.id)
  assert.equal((await call('resources/tasks',{...query,to:second.dueAt})).total,1)
  await api('POST',tasks+'actions/create',{title:'  '},400)
  await api('POST',tasks+'actions/create',{title:'x',dueAt:'bad'},400)
  await call('actions/update',{id:first.id,dueAt:null})
  await api('POST',tasks+'actions/complete',{id:first.id,revision:first.revision},422)
  await call('actions/complete',{id:first.id})
  assert.equal((await call('resources/tasks',{status:'done',due:'none'})).total,1)
  await call('actions/complete',{id:first.id,done:false})
  await api('POST',tasks+'actions/remove',{id:first.id},403)
  await api('POST',tasks+'actions/remove',{id:first.id},200,{'x-pc-confirm':'destructive'})
  await api('POST',tasks+'resources/detail',{id:first.id},422)
})

test('停用停止任务，启动补发过期提醒，已完成不提醒，重启与重装不重复', async t => {
  const {api,install,restart} = await setup(t)
  const installed = await install(todoZip)
  const settings = { order:'due', reminders:false }
  await api('PUT',tasks+'settings',{settings,revision:installed.plugins[0].revision})
  const create = async (title:string) => (await api('POST',tasks+'actions/create',{title,remindAt:'2025-01-01T00:00:00Z'})).result
  const a = await create('待提醒')
  const b = await create('已完成')
  await api('POST',tasks+'actions/complete',{id:b.id})
  await restart()
  await eventually(async()=> (await api('GET','/jobs'))[0]?.runs > 0)
  assert.deepEqual(await api('GET','/events'),[])
  const plugin = await api('GET','/plugins/personal.todo')
  await api('PUT',tasks+'settings',{settings:{...settings,reminders:true},revision:plugin.revision})
  await api('PUT',tasks+'enabled',{enabled:false})
  assert.deepEqual(await api('GET','/jobs'),[])
  await api('PUT',tasks+'enabled',{enabled:true})
  const events = () => api('GET','/events')
  await eventually(async()=> (await events()).length === 1)
  const [event] = await events()
  assert.equal(event.ref,a.id)
  assert.equal(event.type,'reminder')
  assert.ok((await api('POST',tasks+'resources/detail',{id:a.id})).result.notifiedAt)
  await api('PUT','/events/'+event.id+'/read')
  await restart()
  await eventually(async()=> (await api('GET','/jobs'))[0]?.runs > 0)
  assert.deepEqual((await api('GET','/state')).notifications,[])
  assert.equal((await events())[0].read,true)
  await api('DELETE','/plugins/personal.todo')
  assert.deepEqual(await api('GET','/jobs'),[])
  await install(todoZip)
  await eventually(async()=> (await api('GET','/jobs'))[0]?.runs > 0)
  assert.equal((await events()).length,1)
  await api('POST',tasks+'actions/update',{id:a.id,remindAt:'2025-01-02T00:00:00Z'})
  await restart()
  await eventually(async()=> (await events()).length === 2)
})

test('任务声明和入口检查，无效事件撤销存储写入，其他插件持续采样且不刷新全局版本', async t => {
  const {api,install} = await setup(t)
  const jobs = [{id:'tick',title:'定时检查',intervalSeconds:1}]
  const manifest = {...original,id:'demo.timer',contributes:{jobs,resources:[
    {id:'status',title:'读取',description:'读取状态',inputSchema:{type:'object'},outputSchema:{type:'boolean'}}
  ]}}
  await api('POST','/packages/inspect',pack({...manifest,contributes:{jobs:[{...jobs[0],intervalSeconds:0}]}}),400)
  await install(pack(manifest,'export const resources={status(){return true}}'),422)
  await install(pack(manifest,`export const resources={status(_,ctx){return !!ctx.data.bad}}
    export const jobs={tick(_,ctx){ctx.data.bad=true;return [{title:'无效事件'}]}}`))
  await eventually(async()=> !!(await api('GET','/jobs'))[0]?.error)
  assert.equal((await api('POST','/plugins/demo.timer/resources/status',{})).result,false)
  assert.deepEqual(await api('GET','/events'),[])
  const snapshot = await install(monitorZip)
  const path = '/plugins/personal.monitor/'
  const samples = async () => (await api('POST',path+'resources/history',{window:'60'})).result.samples
  await eventually(async()=> (await samples()).length>=2)
  const reading = (await api('POST',path+'resources/current',{})).result
  assert.ok(reading.totalBytes>0 && reading.memory>=0 && reading.memory<=100)
  assert.ok(typeof reading.cpu==='number' && reading.cpu>=0 && reading.cpu<=100)
  assert.equal((await api('GET','/version')).version,snapshot.version)
  await api('PUT',path+'enabled',{enabled:false})
  assert.equal((await api('GET','/jobs')).length,1)
  await api('POST',path+'resources/current',{},409)
})

test('首次为空，禁止外站、非本地主机及无标识的写入', async t => {
  const { app, api } = await setup(t)
  const snapshot = await api('GET', '/state')
  assert.deepEqual(snapshot.dashboard.widgets, [])
  assert.deepEqual(snapshot.plugins, [])
  assert.deepEqual(await api('GET', '/catalog'), [])
  await api('GET', '/state', undefined, 403, { host: 'somewhere.invalid' })
  await api('GET', '/state', undefined, 403, { origin: 'https://other.invalid' })
  assert.equal((await app.inject({ method: 'PUT', url: API + '/dashboard', payload: {} })).statusCode, 403)
  assert.equal((await app.inject({ url: API + '/state?x=/frontend.mjs' })).statusCode, 403)
  assert.equal((await app.inject({ url: API + '/state' })).statusCode, 403)
})

test('清单预览、启用、并发写入、按配置读取、重启、停用和重装保留数据', async t => {
  const { api, install, restart } = await setup(t)
  const preview = await api('POST', '/packages/inspect', example)
  assert.equal(preview.manifest.id, 'personal.notes')
  assert.deepEqual((await api('GET', '/state')).plugins, [])
  await api('POST', '/packages/install', example, 409, { 'x-pc-digest': 'wrong' })
  const state = await install()
  assert.equal(state.plugins[0].enabled, true)
  assert.deepEqual(state.dashboard.widgets, [])
  await install(example, 409)
  assert.equal((await api('GET', '/catalog'))[0].resources[0].uri, 'pc://personal.notes/list')
  await api('PUT', route + '/settings', { revision: 1, settings: { paper: 'mint', timestamps: false } })
  await api('PUT', route + '/settings', { revision: 1, settings: { paper: 'sky', timestamps: true } }, 409)
  const created = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    api('POST', route + '/actions/create', { body: '便笺' + i, pinned: i === 1 })))
  assert.equal(created[0].result.color, 'mint')
  const id = created[0].result.id
  await api('POST', route + '/actions/create', { body: ' ' }, 400)
  await api('POST', route + '/actions/create', { body: 'unexpected', other: true }, 400)
  await api('POST', route + '/actions/missing', {}, 404)
  const first = tile()
  const second = { ...tile(), x: 8, config: { scope: 'pinned' } }
  const layout = { revision: 0, widgets: [first, second] }
  await api('PUT', '/dashboard', layout)
  await api('PUT', '/dashboard', layout, 409)
  assert.equal((await api('GET', '/dashboard/widgets/' + first.id)).result.length, 8)
  assert.equal((await api('GET', '/dashboard/widgets/' + second.id)).result.length, 1)
  await restart()
  assert.deepEqual((await api('GET', '/dashboard')).widgets, layout.widgets)
  assert.equal((await api('POST', route + '/resources/detail', { id })).result.body, '便笺0')
  await api('PUT', route + '/enabled', { enabled: false })
  assert.deepEqual(await api('GET', '/catalog'), [])
  assert.equal((await api('GET', '/dashboard/widgets/' + first.id)).available, false)
  await api('POST', route + '/resources/list', {}, 409)
  await api('PUT', route + '/enabled', { enabled: true })
  await api('DELETE', route)
  assert.deepEqual((await api('GET', '/state')).plugins, [])
  await api('POST', route + '/actions/create', { body: 'no' }, 404)
  await restart()
  const restored = await install()
  assert.equal(restored.plugins[0].settings.paper, 'mint')
  assert.equal((await api('GET', '/dashboard/widgets/' + first.id)).result.length, 8)
  await api('POST', route + '/actions/remove', { id }, 403)
  await api('POST', route + '/actions/remove', { id }, 200, { 'x-pc-confirm': 'destructive' })
  assert.equal((await api('POST', route + '/resources/list', {})).result.length, 7)
})

test('叠放组严格共用同一格，重启后仍可独立读取', async t => {
  const {api,install,restart}=await setup(t)
  await install()
  const a={...tile(),stackId:randomUUID(),compactOrder:0}
  const b={...a,id:randomUUID(),config:{scope:'pinned'}}
  for (const widgets of [[a],[a,{...b,x:1}],[a,{...b,w:7}],[a,{...b,compactOrder:1}],
    [a,{...b,stackId:randomUUID()}],[a,b,tile()],[{...tile(),compactOrder:-1}]]) {
    await api('PUT','/dashboard',{revision:0,widgets},400)
  }
  await api('PUT','/dashboard',{revision:0,widgets:[a,b]})
  await restart()
  assert.deepEqual((await api('GET','/dashboard')).widgets,[a,b])
  for (const item of [a,b]) assert.equal((await api('GET','/dashboard/widgets/'+item.id)).available,true)
})

test('拒绝重叠、越界、尺寸不足、配置非法或未注册的磁贴', async t => {
  const { api, install } = await setup(t)
  await install()
  const a = tile()
  for (const widgets of [[a, tile()], [a, { ...a, x: 8 }], [{ ...a, x: -1 }], [{ ...a, x: 20 }],
    [{ ...a, w: 2 }], [{ ...a, config: {} }], [{ ...a, type: 'unknown' }], [{ ...a, pluginId: 'test.test' }]]) {
    await api('PUT', '/dashboard', { revision: 0, widgets }, 400)
  }
  assert.deepEqual(firstSpace([a], [8, 5]), { x: 8, y: 0, w: 8, h: 5 })
  assert.deepEqual((await api('GET', '/dashboard')).widgets, [])
})

test('Vite 与生产环境均可加载插件模块，不依赖 URL 的查询串', async t => {
  const { app, install } = await setup(t)
  const { plugins } = await install()
  const url = API + route + '/' + plugins[0].digest + '/frontend.mjs'
  for (const suffix of ['', '?import']) {
    const response = await app.inject({ url: url + suffix })
    assert.equal(response.statusCode, 200)
    assert.match(String(response.headers['content-type']), /javascript/)
  }
})

const original: Manifest = JSON.parse(readFileSync('plugins/quick-notes/manifest.json', 'utf8'))
const pack = (manifest: Manifest, backend = 'export const actions = {}', name = 'backend.mjs') =>
  Buffer.from(zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), [name]: strToU8(backend), 'frontend.mjs': strToU8('export default () => ({})') }))

test('示例包可独立替换、移除和恢复，损坏时不会误用旧版或影响首页', async t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'pc-example-'))
  const file = join(tmp.path, 'example.zip')
  const app = await buildServer({ dataDir: tmp.path, exampleFile: file })
  t.after(async () => { await app.close(); tmp.remove() })
  const state = async () => (await app.inject({ url: API + '/state', headers })).json()
  const archive = () => app.inject({ url: API + '/example', headers })
  assert.equal((await state()).example, undefined)
  assert.equal((await archive()).statusCode, 404)
  writeFileSync(file, example)
  assert.equal((await state()).example.version, original.version)
  assert.deepEqual((await archive()).rawPayload, example)
  const newer = pack({ ...original, version: '2.0.0' })
  writeFileSync(file, newer)
  const [updated, zip] = await Promise.all([state(), archive()])
  assert.equal(updated.example.version, '2.0.0')
  assert.deepEqual(zip.rawPayload, newer)
  assert.deepEqual(updated.plugins, [])
  writeFileSync(file, 'not a zip')
  const broken = await state()
  assert.equal(broken.example, undefined)
  assert.deepEqual(broken.dashboard.widgets, [])
  assert.equal((await archive()).statusCode, 400)
  writeFileSync(file, example)
  assert.deepEqual((await archive()).rawPayload, example)
  unlinkSync(file)
  assert.equal((await state()).example, undefined)
  assert.equal((await archive()).statusCode, 404)
})

test('拒绝错误压缩包、重复 ID、非法引用和缺失后端实现，不注册半成品', async t => {
  const { api, install } = await setup(t)
  const { pages } = original.contributes
  for (const file of [Buffer.from('bad'), pack(original, 'hello', '../backend.mjs'),
    pack({ ...original, id: 'x' }), pack({ ...original, contributes: { pages: [...pages!, ...pages!] } }),
    pack({ ...original, contributes: { pages } })]) {
    await api('POST', '/packages/inspect', file, 400)
  }
  await install(pack(original), 422)
  assert.deepEqual((await api('GET', '/state')).plugins, [])
})

test('独立无页面插件可发现，读取和失败的操作不能写入存储', async t => {
  const { api, install } = await setup(t)
  const cap = { id: 'count', title: '计数', description: '读取计数', inputSchema: { type: 'object' }, outputSchema: { type: 'integer' } }
  await install(pack({ ...original, id: 'demo.count', contributes: { resources: [cap], actions: [{...cap, risk:'write'}] } },
    `export const resources={count(_, {data}){return data.value=(data.value??0)+1}}
     export const actions={count(_, {data}){data.value=5;return 'wrong'}}`))
  const read = () => api('POST', '/plugins/demo.count/resources/count', {})
  assert.equal((await read()).result, 1)
  await api('POST', '/plugins/demo.count/actions/count', {}, 502)
  assert.equal((await read()).result, 1)
})

test('后端超时时撤下故障插件，其他插件继续服务，重新启用可恢复', async t => {
  const { api, install } = await setup(t)
  await install()
  const probe = {
    id: 'probe', title: '检查状态', description: '测试运行时退出与恢复',
    inputSchema: { type: 'object' }, outputSchema: { type: 'boolean' }
  }
  await install(pack({ ...original, id: 'demo.recovery', contributes: { resources: [probe] } },
    'export const resources = { probe({quit}) { if (quit) for (;;) {} return true } }'))
  const path = '/plugins/demo.recovery/resources/probe'
  await api('POST', path, { quit: true }, 503)
  assert.equal((await api('GET', '/catalog')).length, 1)
  assert.deepEqual((await api('POST', route + '/resources/list', {})).result, [])
  await api('PUT', '/plugins/demo.recovery/enabled', { enabled: true })
  assert.equal((await api('POST', path, {})).result, true)
})

test('升级旧库时保留首页 ID、版本、磁贴与停用插件占位', async () => {
  const tmp = mkdtempDisposableSync(join(tmpdir(),'pc-migrate-'))
  const db = new DatabaseSync(join(tmp.path,'center.sqlite'))
  const widgets = [tile()]
  db.exec("CREATE TABLE dashboards (id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, widgets TEXT NOT NULL DEFAULT '[]')")
  db.prepare("INSERT INTO dashboards VALUES ('home', 17, ?)").run(JSON.stringify(widgets))
  db.close()
  try {
    for (let i=0; i<2; i++) {
      const app = await buildServer({dataDir:tmp.path})
      try {
        const reply = await app.inject({method:'GET',url:API+'/dashboards',headers})
        assert.deepEqual(reply.json(),[{id:'home',name:'首页',revision:17,widgets}])
      } finally { await app.close() }
    }
  } finally { tmp.remove() }
})

test('多主页独立版本、排序与删除，跨页实例 ID 唯一，旧客户端保留覆盖项', async t => {
  const { api, install, restart } = await setup(t)
  await install()
  const id = randomUUID(), path = '/dashboards/'+id
  await api('POST','/dashboards',{id:'bad',name:'个人'},400)
  await api('POST','/dashboards',{id,name:'个人'})
  await api('POST','/dashboards',{name:' 个人 '},409)
  await api('PUT',path,{revision:0,action:'delete'},400)
  await api('PUT',path,{revision:0,action:'rename',name:'工作'})
  const item = tile()
  const responsive = {compact:{hidden:true},medium:{rows:6,full:false}}
  await api('PUT','/dashboard',{id,revision:0,widgets:[item]},409)
  await api('PUT','/dashboard',{id,revision:1,widgets:[{...item,responsive}]})
  await api('PUT','/dashboard',{revision:0,widgets:[item]},400)
  await api('PUT','/dashboard',{id,revision:2,widgets:[item]})
  await api('PUT',path,{revision:3,action:'up'})
  await restart()
  const boards = await api('GET','/dashboards')
  assert.deepEqual(boards,[{id,name:'工作',revision:4,widgets:[{...item,responsive}]},{id:'home',name:'首页',revision:1,widgets:[]}])
  assert.deepEqual(await api('GET','/dashboard'),boards[1])
  assert.equal((await api('GET','/dashboard/widgets/'+item.id)).dashboardId,id)
  await api('DELETE','/dashboards/home',{revision:1},400)
  await api('DELETE',path,{revision:3},409)
  await api('DELETE',path,{revision:4})
  await api('GET',path,undefined,404)
  await api('GET','/dashboard/widgets/'+item.id,undefined,404)
  assert.deepEqual(await api('GET','/dashboards'),[boards[1]])
})

test('清单和实例的布局字段有界，叠放成员必须使用同一覆盖项', async t => {
  const {api,install} = await setup(t)
  const manifest = (await install()).plugins[0].manifest
  const definition = manifest.contributes.widgets[0]
  definition.responsive = {compactRows:4,mediumRows:7,preferWidth:480}
  parseManifest(manifest)
  for (const bad of [{mediumRows:1},{compactRows:2.5},{preferWidth:2049},{extra:1}]) {
    definition.responsive = bad
    assert.throws(() => parseManifest(manifest))
  }
  const item = tile()
  for (const responsive of [{compact:{full:true}},{medium:{rows:49}},{wide:{}},{compact:{hidden:1}}]) {
    await api('PUT','/dashboard',{revision:0,widgets:[{...item,responsive}]},400)
  }
  const a = {...item,stackId:randomUUID()}
  const b = {...a,id:randomUUID(),responsive:{compact:{collapsed:true}}}
  await api('PUT','/dashboard',{revision:0,widgets:[a,b]},400)
  await api('PUT','/dashboard',{revision:0,widgets:[{...a,responsive:b.responsive},b]})
})

test('全局搜索按来源查找，禁用后移除入口，快捷操作限定字段与包版本',async t=>{
  const {api,install}=await setup(t)
  await install()
  await install(todoZip)
  const list=await api('GET','/commands')
  assert.equal(list.length,2)
  const headers={'x-pc-digest':list.find((c:any)=>c.pluginId==='personal.todo').digest}
  const path=tasks+'commands/create'
  await api('POST',path,{title:'旅行'},409,{'x-pc-digest':'wrong'})
  await api('POST',path,{title:'旅行',priority:'high'},400,headers)
  await api('POST',path,{},400,headers)
  const task=(await api('POST',path,{title:'订票',project:'旅行'},200,headers)).result
  await api('POST',route+'/actions/create',{body:'旅行清单'})
  const search=(query:string,extra={})=>api('POST','/search',{query,...extra})
  const hits=await search('旅行',{scope:'content'})
  assert.deepEqual(hits.issues,[])
  assert.equal(hits.results.length,2)
  assert.equal(hits.results.find((h:any)=>h.source==='tasks').ref,task.id)
  assert.equal((await search('旅行',{limit:1})).more,true)
  assert.equal((await search('旅行',{pluginId:'personal.notes'})).results.length,1)
  assert.equal((await search('新建',{scope:'commands'})).results.length,2)
  for(const bad of [{query:1},{query:'a'.repeat(161)},{query:'',limit:51},{query:'',scope:'files'}]) await api('POST','/search',bad,400)
  await api('PUT',tasks+'enabled',{enabled:false})
  assert.equal((await search('旅行')).results.length,1)
  assert.equal((await api('GET','/commands')).length,1)
  await api('POST','/search',{query:'旅行',pluginId:'personal.todo'},404)
})

test('全局搜索丢弃写入、重复引用和迟到结果，危险快捷操作仍需确认',async t=>{
  const {api,install}=await setup(t)
  const cap={id:'count',title:'计数',description:'读取计数',inputSchema:{type:'object'},outputSchema:{type:'integer'}}
  const manifest:Manifest={...original,id:'demo.find',contributes:{
    pages:[{id:'page',title:'查找'}],resources:[cap],actions:[{...cap,risk:'destructive'}],
    commands:[{id:'reset',title:'清空',action:'count'}],
    search:['ok','invalid','slow'].map(id=>({id,title:id,page:'page'}))
  }}
  const plugin=(await install(pack(manifest,`
    export const resources={count(_, {data}){return data.value??10}}
    export const actions={count(_, {data}){return data.value=0}}
    export const search={
      ok({query},{data}){data.value=2;return [{ref:'a',title:query}]},
      invalid(){return [{ref:'a',title:'1'},{ref:'a',title:'2'}]},
      async slow(){await new Promise(r=>setTimeout(r,1500));return []}
    }`))).plugins[0]
  const reply=await api('POST','/search',{query:'hello'})
  assert.deepEqual(reply.issues.map((i:any)=>i.message),['搜索失败','搜索超时'])
  assert.equal(reply.results.length,1)
  assert.equal(reply.results[0].path,'p/demo.find/page')
  const base='/plugins/demo.find'
  assert.equal((await api('POST',base+'/resources/count',{})).result,10)
  assert.equal((await api('GET',base)).revision,plugin.revision)
  const headers={'x-pc-digest':plugin.digest}
  await api('POST',base+'/commands/reset',{},403,headers)
  await api('POST',base+'/commands/reset',{},200,{...headers,'x-pc-confirm':'destructive'})
  assert.equal((await api('POST',base+'/resources/count',{})).result,0)
})

test('快捷操作和搜索源在安装前检查引用与必填字段',()=>{
  for (const patch of [
    {search:[{id:'n',title:'便笺',page:'missing'}]},
    {commands:[{id:'x',title:'记录',action:'missing'}]},
    {commands:[{id:'x',title:'记录',action:'create',fields:[{id:'pinned',title:'置顶'}]}]},
    {commands:[{id:'x',title:'记录',action:'create',fields:[{id:'body',title:'正文'},{id:'pinned',title:'置顶',multiline:true}]}]}
  ]) assert.throws(()=>parseManifest({...original,contributes:{...original.contributes,...patch}}))
})

const flow={name:'记录读书进度',source:'personal.todo',event:'completed',contains:'书',target:'personal.notes',command:'capture',
  input:{body:'已完成 {{title}} · {{body}}',pinned:true}}
const previewFlow='/automations/preview'
const enableFlow=(ticket:string)=>({'x-pc-confirm':'enable','x-pc-preview':ticket})
test('自动化只读预览、确认、版本冲突、条件过滤和操作幂等，重启后保留',async t=>{
  const {api,install,restart}=await setup(t)
  await install(todoZip)
  await install()
  const list=async()=> (await api('POST',route+'/resources/list',{})).result
  const {ticket,input}=await api('POST',previewFlow,flow)
  assert.equal(input.body,'已完成 示例标题 · 示例正文')
  assert.deepEqual(await list(),[])
  await api('POST','/automations',flow,403)
  await api('POST','/automations',{...flow,name:'被修改'},409,enableFlow(ticket))
  await api('POST',previewFlow,{...flow,input:{body:'{{unknown}}'}},400)
  await api('POST',previewFlow,{...flow,command:'remove'},403)
  await api('POST',previewFlow,{...flow,target:'personal.todo'},400)
  const rule=await api('POST','/automations',flow,200,enableFlow(ticket))
  const path='/automations/'+rule.id
  await restart()
  const complete=async(title:string)=>{
    const {id}=(await api('POST',tasks+'actions/create',{title,project:'个人'})).result
    await api('POST',tasks+'actions/complete',{id})
    await api('POST',tasks+'actions/complete',{id})
  }
  await complete('运动')
  await complete('读书 {{ref}}')
  await eventually(async()=> (await list()).length===1)
  const result=await list()
  assert.equal(result[0].body,'已完成 读书 {{ref}} · 个人')
  assert.equal(result[0].pinned,true)
  const logs=await api('GET','/automations')
  assert.equal(logs.runs.length,1)
  assert.equal(logs.runs[0].status,'success')
  assert.equal(JSON.stringify(logs.runs).includes('读书 {{ref}}'),false)
  assert.deepEqual(await api('GET','/events'),[])
  await api('POST',path+'/pause',{revision:rule.revision})
  await complete('买书')
  await api('POST',path+'/resume',{revision:rule.revision},409,{'x-pc-confirm':'resume'})
  await api('POST',path+'/resume',{revision:2},403)
  await api('POST',path+'/resume',{revision:2},200,{'x-pc-confirm':'resume'})
  await api('PUT',tasks+'enabled',{enabled:false})
  assert.equal((await api('GET','/automations')).rules[0].enabled,false)
  await api('PUT',tasks+'enabled',{enabled:true})
  await complete('还书')
  assert.equal((await list()).length,1)
  await api('POST',path+'/remove',{revision:4},200,{'x-pc-confirm':'remove'})
  assert.deepEqual((await api('GET','/automations')).rules,[])
})

test('后台提醒触发快捷操作，自动写入不再转发，恢复后规则暂停',async t=>{
  const {api,install,app}=await setup(t)
  await install()
  await install(todoZip)
  for(const draft of [
    {...flow,contains:'',event:'reminder'},
    {source:'personal.notes',event:'created',name:'转待办',target:'personal.todo',command:'create',input:{title:'{{title}}'}}
  ]) {
    const {ticket}=await api('POST',previewFlow,draft)
    await api('POST','/automations',draft,200,enableFlow(ticket))
  }
  const task=(await api('POST',tasks+'actions/create',{title:'旧提醒',remindAt:'2020-01-01T08:00:00Z'})).result
  const runs=async()=> (await api('GET','/automations')).runs
  for(let i=0;i<140 && !(await runs()).length;i++) await new Promise(resolve=>setTimeout(resolve,50))
  await eventually(async()=> (await runs())[0]?.status==='success')
  assert.equal((await api('GET','/events'))[0].ref,task.id)
  assert.equal((await api('POST',tasks+'resources/tasks',{})).result.total,1)
  assert.equal((await runs()).length,1)
  const bytes=(await app.inject({url:API+'/backup',headers})).rawPayload
  const binary={'content-type':'application/octet-stream'}
  const p=await api('POST','/backup/inspect',bytes,200,binary)
  assert.equal(p.automations,2)
  await api('POST','/backup/restore',bytes,200,{...binary,'x-pc-version':p.version,'x-pc-digest':p.digest,'x-pc-confirm':'restore'})
  const restored=await api('GET','/automations')
  assert.deepEqual(restored.rules.map((r:any)=>r.enabled),[false,false])
  assert.deepEqual(restored.runs,[])
})

test('未声明事件回滚源数据，目标失败只记录原因，不能把高风险命令用于自动化',async t=>{
  const {api,install}=await setup(t)
  const cap={id:'act',title:'写入',description:'更新',inputSchema:{type:'object'},outputSchema:{type:'integer'}}
  const sink:Manifest={...original,id:'demo.sink',contributes:{
    events:[{id:'allowed',title:'允许'}],
    actions:[{...cap,risk:'write'}],commands:[{id:'write',title:'写入',action:'act',automatable:true}]
  }}
  assert.throws(()=>parseManifest({...sink,contributes:{...sink.contributes,actions:[{...cap,risk:'external'}]}}))
  await install(pack(sink,`export const actions={act(_, {data,emit}){data.n=1;emit({type:'other',title:'无效'});return 1}}`))
  await install()
  const rule={name:'无效操作',source:'personal.notes',event:'created',target:'demo.sink',command:'write',input:{}}
  const {ticket}=await api('POST',previewFlow,rule)
  await api('POST','/automations',rule,200,enableFlow(ticket))
  const before=(await api('GET','/plugins/demo.sink')).revision
  await api('POST','/plugins/demo.sink/actions/act',{},502)
  await api('POST',route+'/actions/create',{body:'保留原便笺'})
  await eventually(async()=> (await api('GET','/automations')).runs[0]?.status==='failed')
  assert.equal((await api('GET','/plugins/demo.sink')).revision,before)
  assert.equal((await api('POST',route+'/resources/list',{})).result.length,1)
})

test('明确接收自动事件才会多步联动，循环被阻止，更新后重新授权',async t=>{
  const {api,install,restart}=await setup(t)
  const cap={id:'act',title:'写入',description:'写入',inputSchema:{type:'object'},outputSchema:{type:'integer'}}
  const manifest:Manifest={...original,id:'demo.chain',contributes:{
    events:[{id:'sent',title:'已发送'}],actions:[{...cap,risk:'write'}],
    commands:[{id:'write',title:'写入',action:'act',automatable:true}]
  }}
  const backend=`export const actions={act(_, {data,emit}){emit({type:'sent',title:'事件'});return data.n=(data.n??0)+1}}`
  await install(pack(manifest,backend))
  await install()
  await install(todoZip)
  const draft={name:'产生便笺',source:'demo.chain',event:'sent',target:'personal.notes',command:'capture',input:{body:'{{title}}'}}
  for (const spec of [draft,
    {name:'产生待办',source:'personal.notes',event:'created',target:'personal.todo',command:'create',input:{title:'{{title}}'},acceptAutomated:true},
    {name:'循环',source:'personal.notes',event:'created',target:'demo.chain',command:'write',input:{},acceptAutomated:true}
  ]) {
    const {ticket}=await api('POST',previewFlow,spec)
    await api('POST','/automations',spec,200,enableFlow(ticket))
  }
  await api('POST','/plugins/demo.chain/actions/act',{})
  await eventually(async()=> (await api('POST',tasks+'resources/tasks',{})).result.total===1)
  await restart()
  const result=await api('GET','/automations')
  assert.equal(result.runs.length,3)
  assert.equal(result.runs[0].reason,'已阻止循环触发')
  assert.equal(result.runs.filter((r:any)=>r.status==='success').length,2)
  const next=pack({...manifest,version:'2.0.0'},backend)
  const info=await api('POST','/packages/inspect',next)
  await api('POST','/packages/update',next,200,{'x-pc-digest':info.digest,'x-pc-confirm':'update','x-pc-revision':String(info.current.revision)})
  const {rules}=await api('GET','/automations')
  assert.deepEqual(rules.map((r:any)=>r.enabled),[false,true,false])
  await api('POST','/automations/'+rules[0].id+'/resume',{revision:rules[0].revision},409,{'x-pc-confirm':'resume'})
})

test('运行中暂停规则丢弃目标修改，服务重启继续处理尚未开始的队列',async t=>{
  const {api,install,restart}=await setup(t)
  const cap={id:'act',title:'计数',description:'计数',inputSchema:{type:'object'},outputSchema:{type:'integer'}}
  const sink:Manifest={...original,id:'demo.slow',contributes:{
    actions:[{...cap,risk:'write'}],commands:[{id:'write',title:'写入',action:'act',automatable:true}],
    resources:[cap]
  }}
  await install(pack(sink,`
    export const actions={async act(_, {data}){await new Promise(r=>setTimeout(r,250));return data.n=(data.n??0)+1}}
    export const resources={act(_, {data}){return data.n??0}}
  `))
  await install()
  const spec={name:'记录数',source:'personal.notes',event:'created',target:'demo.slow',command:'write',input:{}}
  const {ticket}=await api('POST',previewFlow,spec)
  const rule=await api('POST','/automations',spec,200,enableFlow(ticket))
  const add=()=>api('POST',route+'/actions/create',{body:'测试'})
  const count=async()=> (await api('POST','/plugins/demo.slow/resources/act',{})).result
  await add()
  await api('POST','/automations/'+rule.id+'/pause',{revision:1})
  assert.equal(await count(),0)
  assert.equal((await api('GET','/automations')).runs[0].status,'cancelled')
  await api('POST','/automations/'+rule.id+'/resume',{revision:2},200,{'x-pc-confirm':'resume'})
  await Promise.all([add(),add(),add()])
  await restart()
  await eventually(async()=>await count()===3)
  await restart()
  assert.equal(await count(),3)
})

const agentHeader={'x-pc-agent':'1'}
const accessConfirm={'x-pc-confirm':'permissions'}
test('后端仅通过白名单获得系统指标，声明网络或文件权限也不能导入原生模块',async t=>{
  const {api,install}=await setup(t)
  const cap={id:'probe',title:'检查',description:'检查后端环境',inputSchema:{type:'object'},outputSchema:{type:'boolean'}}
  const manifest:Manifest={...original,id:'demo.access',permissions:['network','filesystem'],contributes:{resources:[cap]}}
  const source="export const resources={probe(){return typeof process==='undefined' && typeof fetch==='undefined' && typeof require==='undefined' && typeof Buffer==='undefined'}}"
  for(const name of ['node:os','node:fs','node:child_process','node:http']) {
    await install(pack(manifest,"import '"+name+"';"+source),422)
  }
  await install(pack(manifest,source))
  assert.equal((await api('POST','/plugins/demo.access/resources/probe',{})).result,true)
  await install(monitorZip)
  await eventually(async()=>!!(await api('GET','/jobs'))[0]?.runs)
  const path='/plugins/personal.monitor'
  const current=await api('GET',path+'/permissions')
  await api('PUT',path+'/permissions',{...current,revoked:['system']},200,accessConfirm)
  assert.deepEqual(await api('GET','/jobs'),[])
  await api('POST',path+'/resources/current',{},409)
  await api('PUT',path+'/enabled',{enabled:true},403)
  assert.equal((await api('POST','/plugins/demo.access/resources/probe',{})).result,true)
})

test('权限校验、撤销和重新授权，保留布局数据与本机限制，旧版本不能覆盖',async t=>{
  const {api,install,restart}=await setup(t)
  await install()
  await api('POST',route+'/actions/create',{body:'保留这条'})
  const instance=tile()
  await api('PUT','/dashboard',{revision:0,widgets:[instance]})
  const path=route+'/permissions'
  const current=await api('GET',path)
  const deny={...current,agent:[],revoked:['storage']}
  await api('PUT',path,deny,403)
  for(const input of [{agent:['write']},{agent:['read','read']},{agent:['admin']},{revoked:['system']},{revoked:['network']},{extra:true}]) {
    await api('PUT',path,{...current,...input},400,accessConfirm)
  }
  await api('PUT',path,deny,200,accessConfirm)
  await api('PUT',path,current,409,accessConfirm)
  await restart()
  assert.equal((await api('GET',route)).enabled,false)
  await api('PUT',route+'/enabled',{enabled:true},403)
  await api('DELETE',route)
  await install()
  assert.equal((await api('GET',route)).enabled,false)
  assert.deepEqual((await api('GET','/state',undefined,200,agentHeader)).dashboard.widgets,[])
  await api('PUT','/dashboard',{revision:1,widgets:[]},403,agentHeader)
  await api('GET','/dashboard/widgets/'+instance.id,undefined,404,agentHeader)
  const latest=await api('GET',path)
  await api('PUT',path,{...latest,revoked:[],agent:['read']},200,accessConfirm)
  await api('PUT',route+'/enabled',{enabled:true})
  assert.equal((await api('POST',route+'/resources/list',{},200,agentHeader)).result[0].body,'保留这条')
  await api('POST',route+'/actions/create',{body:'写入'},403,agentHeader)
  assert.equal((await api('GET','/dashboard')).widgets[0].id,instance.id)
})

test('Agent 不能通过自动化向受限插件写入，撤销必需权限时暂停规则',async t=>{
  const {api,install}=await setup(t)
  await install(todoZip)
  await install()
  const {ticket}=await api('POST',previewFlow,flow)
  await api('POST','/automations',flow,200,enableFlow(ticket))
  const path=route+'/permissions'
  const current=await api('GET',path)
  await api('PUT',path,{...current,agent:[]},200,accessConfirm)
  assert.deepEqual((await api('GET','/automations',undefined,200,agentHeader)).rules,[])
  await api('POST',tasks+'actions/create',{title:'读书',project:'个人'},403,agentHeader)
  await api('POST',previewFlow,flow,403,agentHeader)
  await api('PUT',path,{...await api('GET',path),revoked:['storage']},200,accessConfirm)
  assert.equal((await api('GET','/automations')).rules[0].enabled,false)
})
