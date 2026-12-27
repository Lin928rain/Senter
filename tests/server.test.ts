import { DatabaseSync } from 'node:sqlite'
import { createServer, request as httpRequest, type IncomingMessage } from 'node:http'
import https from 'node:https'
import { createHash, randomBytes } from 'node:crypto'
import { WebSocketServer } from 'ws'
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
import type { Instance, Manifest, PluginInfo } from '../packages/protocol/index.ts'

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

test('定时提醒与操作原子提交，停用暂停、重启恢复、替换取消和备份校验',async t=>{
  const {api,install,app,restart}=await setup(t)
  const m:Manifest={...original,id:'demo.remind',permissions:['reminders'],contributes:{
    actions:[{...fetchCap,risk:'write'}],pages:[{id:'main',title:'详情'}]
  }}
  await install(pack(m,`
    export const actions={sync(input,{remind,cancelReminder}){
      if(input.cancel)cancelReminder(input.id)
      else remind(input.id,input.at,{title:input.title,type:'message',page:input.page||'main',ref:'a/b'})
      if(input.fail)throw Error('bad data')
      return {}
    }}`))
  const path='/plugins/demo.remind'
  const change=(input:object,status=200)=>api('POST',path+'/actions/sync',{id:'one',title:'通知',at:'2099-01-02T12:00:00Z',...input},status)
  await change({fail:true},422)
  await change({page:'bad'},400)
  await change({at:'not-a-date'},400)
  assert.deepEqual(await api('GET',path+'/reminders'),[])
  await change({})
  await change({title:'replacement'})
  const list=await api('GET',path+'/reminders')
  assert.equal(list.length,1)
  assert.equal(list[0].event.title,'replacement')
  const backup=(await app.inject({method:'GET',url:API+'/backup',headers})).rawPayload
  const binary={'content-type':'application/octet-stream'}
  await change({cancel:true})
  assert.deepEqual(await api('GET',path+'/reminders'),[])
  const preview=await api('POST','/backup/inspect',backup,200,binary)
  await api('POST','/backup/restore',backup,200,{...binary,'x-pc-confirm':'restore','x-pc-digest':preview.digest,'x-pc-version':preview.version})
  assert.deepEqual(await api('GET',path+'/reminders'),list)
  await change({at:new Date(Date.now()+500).toISOString()})
  await api('PUT',path+'/enabled',{enabled:false})
  await restart()
  await new Promise(r=>setTimeout(r,1100))
  assert.deepEqual(await api('GET','/events'),[])
  await api('PUT',path+'/enabled',{enabled:true})
  await eventually(async()=>(await api('GET','/events')).length===1)
  assert.deepEqual(await api('GET',path+'/reminders'),[])
  assert.equal((await api('GET','/events'))[0].page,'main')
})

test('插件服务仅开放授权的资源和文件，检查双方摘要、Agent、停用和诊断脱敏',async t=>{
  const {api,install,restart}=await setup(t)
  const provider:Manifest={...original,id:'demo.provider',permissions:['files','storage'],contributes:{
    resources:[fetchCap],actions:[{...fetchCap,risk:'write'}],services:[
      {id:'report',title:'摘要',resource:'sync'},{id:'doc',title:'文档',file:'out/a.txt'}]
  }}
  const consumer:Manifest={...original,id:'demo.consumer',permissions:[],contributes:{
    resources:[fetchCap],imports:[
      {id:'summary',plugin:provider.id,service:'report'},{id:'attachment',plugin:provider.id,service:'doc'}]
  }}
  for(const item of [{file:'../secret'},{file:'cache/data'},{resource:'absent'},{resource:'sync',file:'a'}]) {
    assert.throws(()=>parseManifest({...provider,contributes:{...provider.contributes,services:[{id:'invalid',title:'错误',...item}]}}))
  }
  const code=`
    export const actions={async sync(_,{data,files}){
      data.value='private-data'
      await files.write('out/a.txt','first-file')
      await files.write('secret.txt','hidden-file')
      return {}
    }}
    export const resources={sync(input,{data,services}){return {value:data.value,n:input.n,recursive:!!services}}}`
  const pk=await install(pack(provider,code))
  const base='/plugins/'+provider.id
  const path='/plugins/'+consumer.id
  await api('POST',base+'/actions/sync',{})
  const state=await install(pack(consumer,`
    export const resources={async sync(input,{services}){
      try {
        if(input.file)return {text:await services.readFile('attachment',{offset:6,length:4,path:'secret.txt'})}
        return await services.call(input.key||'summary',{n:2})
      }catch(e){return {error:e.code}}
    }}`))
  const read=async(input:object={},agent=false)=>(await api('POST',path+'/resources/sync',input,200,agent?{'x-pc-agent':'1'}:{})).result
  const info=async()=>api('GET',path+'/diagnostics')
  const grant=(id:string)=>({id,consumer:state.plugins.find((p:PluginInfo)=>p.manifest.id===consumer.id).digest,provider:pk.plugins[0].digest})
  const links=[grant('summary'),grant('attachment')]
  const apply=async(where:string,change:object,status=200)=>api('PUT',where+'/permissions',{...await api('GET',where+'/permissions'),...change},status,{'x-pc-confirm':'permissions'})
  assert.deepEqual((await api('GET',path+'/permissions')).links,links)
  assert.equal((await read()).value,'private-data')
  assert.equal((await info()).dependencies[0].status,'ready')
  await apply(path,{links:[{...links[0],provider:'0'.repeat(64)}]},409)
  await apply(path,{links})
  await restart()
  assert.deepEqual(await read(),{value:'private-data',n:2,recursive:false})
  assert.deepEqual(await read({file:true}),{text:'file'})
  assert.equal((await read({key:'secret'})).error,'SERVICE_DENIED')
  const stats=await info()
  assert.ok(stats.calls>=4)
  assert.equal(stats.dependencies[0].status,'ready')
  assert.ok(!JSON.stringify(stats).includes('private-data'))
  await apply(base,{agent:[]})
  assert.equal((await read({},true)).error,'AGENT_DENIED')
  assert.equal((await read({file:true},true)).error,'AGENT_DENIED')
  assert.equal((await read()).n,2)
  await api('PUT',base+'/enabled',{enabled:false})
  assert.equal((await read()).error,'SERVICE_UNAVAILABLE')
  await api('PUT',base+'/enabled',{enabled:true})
  await apply(path,{links:[]})
  assert.equal((await read()).error,'SERVICE_DENIED')
  await apply(path,{links})

  const selective=pack({...provider,version:'1.9.0',contributes:{...provider.contributes,services:[
    {id:'report',title:'摘要',resource:'sync'},{id:'doc',title:'文档',file:'secret.txt'}]}},code)
  const preview=await api('POST','/packages/inspect',selective)
  assert.deepEqual(preview.retention.items.map((i:{compatible:boolean})=>i.compatible),[true,false])
  const keep={'x-pc-confirm':'update','x-pc-digest':preview.digest,'x-pc-revision':String(preview.current.revision),
    'x-pc-keep':preview.retention.token+',links'}
  await apply(path,{links:[]})
  await api('POST','/packages/update',selective,409,keep)
  await apply(path,{links})
  await api('POST','/packages/update',selective,200,keep)
  assert.equal((await read()).n,2)
  assert.equal((await read({file:true})).error,'SERVICE_DENIED')
  await restart()
  assert.equal((await read()).n,2)
  const zip=pack({...provider,version:'2.0.0'},code)
  const {digest}=await api('POST','/packages/inspect',zip)
  const {revision}=await api('GET',base)
  await api('POST','/packages/update',zip,200,{'x-pc-confirm':'update','x-pc-digest':digest,'x-pc-revision':String(revision)})
  assert.equal((await read()).error,'SERVICE_DENIED')
  await apply(path,{agent:[]})
  await api('GET',path+'/diagnostics',undefined,403,{'x-pc-agent':'1'})
})

test('OAuth 登录只接受一次有效回调，PKCE 交换与过期令牌均留在宿主',async t=>{
  if (process.platform!=='win32') process.env.PC_VAULT_KEY=randomBytes(32).toString('base64')
  const {api,install,app}=await setup(t)
  const m=connected('http://127.0.0.1:4000')
  const auth='https://login.example.org'
  const oauth={clientId:'demo',authorizeUrl:auth+'/authorize',tokenUrl:auth+'/token',scopes:['profile.read','data:read']}
  m.network!.secrets![0].oauth=oauth
  assert.throws(()=>parseManifest(m))
  m.network!.origins!.push(auth)
  for (const tokenUrl of [auth+'/token?xyz','https://example.org/token','http://login.example.org/token']) {
    const invalid=structuredClone(m)
    invalid.network!.secrets![0].oauth!.tokenUrl=tokenUrl
    assert.throws(()=>parseManifest(invalid))
  }
  const state=await install(pack(m,`
    export const resources={sync(){return {}}}
    export const actions={async sync(_,{network}){
      try {return await network.request({url:'https://example.org/account',headers:{authorization:{secret:'token',prefix:'Bearer '}}})}
      catch(e){return {error:e.code}}
    }}`))
  const token='demo-oauth-access-token'
  let exchange=0,challenge='',redirect=''
  const server=createServer(async(req,res)=>{
    if(req.url==='/token'){
      exchange++
      assert.equal(req.method,'POST')
      let body=''
      for await(const chunk of req) body+=chunk
      const form=new URLSearchParams(body)
      assert.equal(form.get('code'),'unit-code')
      assert.equal(form.get('redirect_uri'),redirect)
      assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'),challenge)
      return res.end(JSON.stringify({access_token:token,token_type:'Bearer',expires_in:3600,refresh_token:'unused'}))
    }
    assert.equal(req.headers.authorization,'Bearer '+token)
    res.end('ok')
  })
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>{server.closeAllConnections();server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  t.mock.method(https,'request',(url:URL,options:https.RequestOptions,cb:(res:IncomingMessage)=>void)=>
    httpRequest({hostname:'127.0.0.1',port:address.port,path:url.pathname,method:options.method,headers:options.headers},cb))
  const path='/plugins/demo.online',start=path+'/oauth/token'
  await api('PUT',path+'/vault',{revision:state.plugins[0].revision,values:{token:'not-oauth'}},400,{'x-pc-confirm':'vault'})
  const approval={'x-pc-confirm':'oauth','x-pc-digest':state.plugins[0].digest}
  await api('POST',start,{},403)
  await api('POST',start,{},403,{...approval,'x-pc-agent':'1'})
  const login=async()=>{
    const url=new URL((await api('POST',start,{},200,approval)).url)
    assert.equal(url.origin,auth)
    assert.equal(url.searchParams.get('scope'),'profile.read data:read')
    assert.equal(url.searchParams.get('code_challenge_method'),'S256')
    challenge=url.searchParams.get('code_challenge')!
    redirect=url.searchParams.get('redirect_uri')!
    assert.equal(new URL(redirect).hostname,'127.0.0.1')
    return redirect+'?code=unit-code&state='+url.searchParams.get('state')
  }
  const callback=await login()
  assert.equal((await fetch(callback+'wrong')).status,400)
  assert.equal((await fetch(callback+'&code=again')).status,400)
  assert.equal(exchange,0)
  assert.equal((await fetch(callback)).status,200)
  await assert.rejects(fetch(callback))
  assert.equal(exchange,1)
  const status=await api('GET',path+'/network')
  assert.deepEqual(status.configured,['token'])
  const read=async()=>(await api('POST',path+'/actions/sync',{},200,{'x-pc-confirm':'external'})).result
  assert.equal((await read()).body,'ok')
  assert.ok(!JSON.stringify(status).includes(token))
  assert.ok(!(await app.inject({method:'GET',url:API+'/backup',headers})).rawPayload.includes(token))
  const now=t.mock.method(Date,'now',()=>status.expires.token+1)
  assert.equal((await read()).error,'SECRET_EXPIRED')
  now.mock.restore()
  const pending=await login()
  const access=await api('GET',path+'/permissions')
  await api('PUT',path+'/permissions',{...access,blockedOrigins:[auth]},200,{'x-pc-confirm':'permissions'})
  await assert.rejects(fetch(pending))
  await api('POST',start,{},403,approval)
  assert.equal(exchange,1)
})

test('显式实时连接支持分段 UTF-8、跨块 SSE、双向 WebSocket 和访问控制',async t=>{
  const {api,install}=await setup(t)
  let closed=false
  const server=createServer((req,res)=>{
    if(req.url==='/live') {
      res.on('close',()=>{closed=true})
      res.write('正在推送')
    } else if(req.url==='/sse') {
      res.setHeader('content-type','text/event-stream; charset=utf-8')
      res.write(':ping\r\nid: 7\r\nevent: update\r\ndata: 一\r')
      setTimeout(()=>res.end('\ndata: 二\r\n\r\ndata: 三\n\n'),30)
    } else {
      const chunk=Buffer.from('你好吗')
      res.write(chunk.subarray(0,2))
      setTimeout(()=>res.end(chunk.subarray(2)),30)
    }
  })
  const ws=new WebSocketServer({server})
  ws.on('connection',socket=>socket.on('message',text=>socket.send('echo '+text)))
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>{for(const c of ws.clients)c.terminate();ws.close();server.closeAllConnections();server.close()})
  const a=server.address()
  assert.ok(a && typeof a==='object')
  const origin='http://127.0.0.1:'+a.port
  const m=connected(origin)
  const code=`
    export const resources={sync(){return {}}}
    export const actions={async sync({kind,url,once},{network}){
      try {
        const line=await network[kind]({url})
        if(kind==='socket') await line.send('你好')
        const parts=[]
        for(;;){
          const next=await line.read(500)
          if(next===null)break
          parts.push(next)
          if(once)return {parts}
        }
        await line.close()
        return {parts}
      }catch(e){return {error:e.code}}
    }}`
  await install(pack(m,code))
  const path='/plugins/demo.online'
  const call=async(kind:string,url:string,once=false)=>(await api('POST',path+'/actions/sync',{kind,url,once},200,{'x-pc-confirm':'external'})).result
  assert.equal((await call('stream',origin)).error,'NETWORK_DENIED')
  await api('DELETE',path)
  m.network!.realtime=true
  await install(pack(m,code))
  assert.equal((await call('stream',origin)).parts.join(''),'你好吗')
  assert.deepEqual((await call('events',origin+'/sse')).parts,[
    {id:'7',event:'update',data:'一\n二'},{id:'7',event:'message',data:'三'}])
  assert.equal((await call('events',origin)).error,'NETWORK_PROTOCOL')
  assert.deepEqual((await call('socket',origin.replace('http:','ws:'),true)).parts,['echo 你好'])
  assert.deepEqual((await call('socket','ws://localhost:'+a.port,true)).parts,['echo 你好'])
  assert.deepEqual((await call('stream',origin+'/live',true)).parts,['正在推送'])
  await eventually(async()=>closed)
  closed=false
  assert.equal((await call('stream',origin+'/live')).error,'NETWORK_TIMEOUT')
  await eventually(async()=>closed)
  assert.equal((await call('stream',origin)).parts.join(''),'你好吗')
  const current=await api('GET',path+'/permissions')
  await api('PUT',path+'/permissions',{...current,blockedOrigins:[origin]},200,{'x-pc-confirm':'permissions'})
  assert.equal((await call('socket',origin.replace('http:','ws:'))).error,'NETWORK_DENIED')
})

test('封锁地址立即断开独立任务的推送流，单次任务超时不影响前台',async t=>{
  const {api,install}=await setup(t)
  let closed=false
  const server=createServer((_req,res)=>{
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.on('close',()=>{closed=true})
    res.write('data: start\n\n')
  })
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>{server.closeAllConnections();server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const origin='http://127.0.0.1:'+address.port
  const m=connected(origin)
  m.network!.realtime=true
  m.contributes={resources:[fetchCap],jobs:[{id:'sync',title:'订阅',network:true,intervalSeconds:300,timeoutSeconds:30}]}
  await install(pack(m,`
    export const resources={sync(){return {ok:true}}}
    export const jobs={async sync(_,{network,progress}){
      const feed=await network.events({url:'${origin}'})
      await feed.read()
      await progress(50)
      await feed.read()
      return []
    }}`))
  const path='/plugins/demo.online'
  const status=async()=>(await api('GET','/jobs'))[0]
  await eventually(async()=> (await status()).progress===50)
  const current=await api('GET',path+'/permissions')
  await api('PUT',path+'/permissions',{...current,blockedOrigins:[origin]},200,{'x-pc-confirm':'permissions'})
  await eventually(async()=>closed && (await status()).cancelled)
  assert.ok((await api('POST',path+'/resources/sync',{})).result.ok)
  await api('DELETE',path)
  m.contributes.jobs![0].timeoutSeconds=1
  await install(pack(m,`
    export const resources={sync(){return {ok:true}}}
    export const jobs={async sync(){await new Promise(()=>{});return []}}`))
  await eventually(async()=>!!(await status()).error)
  assert.match((await status()).error,/超时/)
  assert.ok((await api('POST',path+'/resources/sync',{})).result.ok)
})

test('独立任务进度、取消、临时写入隔离、并发冲突和原子提交',async t=>{
  const {api,install}=await setup(t)
  const m:Manifest={...original,id:'demo.long',permissions:['storage','database','files'],contributes:{
    resources:[fetchCap],actions:[{...fetchCap,risk:'write'}],
    jobs:[{id:'sync',title:'导入',timeoutSeconds:10,intervalSeconds:300}]
  }}
  const state=await install(pack(m,`
    export const jobs={async sync(_,{data,db,files,progress}){
      data.from='job'
      await db.put('docs','item',{n:1})
      await files.write('test.txt','ok')
      if((await db.query('docs')).length!==1)throw Error('overlay')
      await progress(45)
      await new Promise(r=>setTimeout(r,600))
      return [{type:'done',title:'已完成'}]
    }}
    export const resources={async sync(_,{data,db,files}){
      return {data,item:await db.get('docs','item'),files:(await files.list()).length}
    }}
    export const actions={sync(_,{data}){data.from='foreground';return {}}}
  `))
  const path='/plugins/demo.long'
  const status=async()=>(await api('GET','/jobs'))[0]
  const read=async()=>(await api('POST',path+'/resources/sync',{})).result
  const ready=()=>eventually(async()=>{const s=await status();return s.running && s.progress===45})
  const headers={'x-pc-confirm':'run','x-pc-digest':state.plugins[0].digest}
  const run=()=>api('POST',path+'/jobs/sync/run',{},200,headers)
  await ready()
  assert.deepEqual(await read(),{data:{},item:null,files:0})
  const {runId}=await status()
  const cancel=path+'/jobs/sync/cancel'
  await api('POST',cancel,{runId},403)
  await api('POST',cancel,{runId:'stale'},409,{'x-pc-confirm':'cancel'})
  await api('POST',cancel,{runId},200,{'x-pc-confirm':'cancel','x-pc-agent':'1'})
  await eventually(async()=>!(await status()).running)
  assert.ok((await status()).cancelled)
  assert.deepEqual(await read(),{data:{},item:null,files:0})
  await api('POST',path+'/jobs/sync/run',{},403,{...headers,'x-pc-agent':'1'})
  await run()
  await ready()
  await api('POST',path+'/actions/sync',{})
  await eventually(async()=>!(await status()).running)
  assert.match((await status()).error,/数据已更改/)
  assert.deepEqual(await read(),{data:{from:'foreground'},item:null,files:0})
  await run()
  await eventually(async()=>!(await status()).running)
  assert.equal((await status()).progress,100)
  assert.deepEqual(await read(),{data:{from:'job'},item:{n:1},files:1})
  assert.equal((await api('GET','/events')).length,1)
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

const fetchCap={id:'sync',title:'同步',description:'测试同步',inputSchema:{type:'object'},outputSchema:{type:'object'}}
function connected(origin:string):Manifest {
  return {...original,id:'demo.online',permissions:['network','secrets'],
    network:{origins:['https://example.org'],localOrigins:[origin],secrets:[{id:'token',title:'令牌',origin:'https://example.org'}]},
    contributes:{resources:[fetchCap],actions:[{...fetchCap,risk:'external'}]}}
}

test('联网用途可独立声明，地址仅供说明，凭据仍须绑定声明的 HTTPS 源',()=>{
  const m=connected('http://127.0.0.1:4000')
  parseManifest(m)
  parseManifest({...m,permissions:['network'],network:{purpose:'访问用户配置的服务'}})
  parseManifest({...m,network:{...m.network,origins:['https://example.org','https://localhost','http://[::1]','http://198.18.0.65']}})
  for (const network of [{},{purpose:'  '},{origins:[]},{purpose:'x'.repeat(201)}])
    assert.throws(()=>parseManifest({...m,permissions:['network'],network}))
  for (const address of ['http://0x7f000001','https://demo:pass@example.org','https://*.com','https://example.org/abc','file:///tmp']) {
    assert.throws(()=>parseManifest({...m,network:{...m.network,origins:['https://example.org',address]}}),address)
  }
  assert.throws(()=>parseManifest({...m,permissions:['secrets']}))
  assert.throws(()=>parseManifest({...m,permissions:['network']}))
  assert.throws(()=>parseManifest({...m,network:{...m.network,origins:['https://elsewhere.example']}}))
})

test('批量保存凭证只提交一次，无效字段不引起部分保存，省略项保留',async t=>{
  if(process.platform!=='win32')process.env.PC_VAULT_KEY=randomBytes(32).toString('base64')
  const {api,install,restart}=await setup(t)
  const m=connected('http://127.0.0.1:4000')
  m.network!.secrets!.push({id:'user',title:'账号',origin:'https://example.org'})
  const {plugins}=await install(pack(m,'export const resources={sync(){return {}}};export const actions={sync(){return {}}}'))
  const {revision}=plugins[0],path='/plugins/demo.online'
  const confirm={'x-pc-confirm':'vault'}
  const values={user:'demo-user',token:'test-token'}
  for(const invalid of [{},{user:values.user,unknown:'invalid'},{user:values.user,token:''},{user:null},{token:'x'.repeat(4097)}])
    await api('PUT',path+'/vault',{revision,values:invalid},400,confirm)
  await api('PUT',path+'/vault',{revision,values,clearSessions:true},400,confirm)
  await api('PUT',path+'/vault',{revision,values},403,{...confirm,'x-pc-agent':'1'})
  assert.deepEqual((await api('GET',path+'/network')).configured,[])
  const saved=await api('PUT',path+'/vault',{revision,values},200,confirm)
  assert.equal(saved.plugins[0].revision,revision+1)
  assert.doesNotMatch(JSON.stringify(saved),/demo-user|test-token/)
  await api('PUT',path+'/vault',{revision,values},409,confirm)
  await api('PUT',path+'/vault',{revision:revision+1,values:{token:'replaced'}},200,confirm)
  await restart()
  assert.deepEqual((await api('GET',path+'/network')).configured.sort(),['token','user'])
})

test('授权联网经过 QuickJS，读取超过 2 MiB 的响应，重启恢复独立会话，撤销中止在途请求',async t=>{
  if (process.platform!=='win32') process.env.PC_VAULT_KEY=randomBytes(32).toString('base64')
  let started!:()=>void
  const slow=new Promise<void>(r=>{started=r})
  const server=createServer((req,res)=>{
    if (req.url==='/wait') {started();return}
    if (req.url==='/timeout') return
    if (req.url==='/large') return res.end(Buffer.alloc(2100000,65))
    if (req.url==='/deny') return res.writeHead(302,{location:'http://localhost/other'}).end()
    if (req.url==='/login') return res.writeHead(302,{'set-cookie':'id=sample-cookie-123; HttpOnly; Path=/',location:'/check'}).end()
    if(req.url==='/manual')return res.writeHead(200,{'set-cookie':['a=1; Path=/','b=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT']}).end(req.headers.cookie??'')
    if (req.url==='/echo?q=ok') {
      let raw=''
      req.on('data',chunk=>raw+=chunk)
      req.on('end',()=>res.end(req.method+' '+raw))
      return
    }
    res.end(req.headers.cookie==='id=sample-cookie-123'?'signed':'guest')
  })
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>{server.closeAllConnections();server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const origin='http://127.0.0.1:'+address.port
  const m=connected(origin)
  const source=`
    export const resources={sync(_,ctx){return {network:!!ctx.network}}}
    export const actions={async sync(input,{network}){
      if(input.clear){await network.clearSession(input.clear);return {}}
      return await network.request(input)
    }}
  `
  const {api,install,restart}=await setup(t)
  const path='/plugins/'+m.id
  const installed=await install(pack(m,source))
  const revision=installed.plugins[0].revision
  const secret={revision,key:'token',value:'sample-secret-123'}
  const confirm={'x-pc-confirm':'vault'}
  await api('PUT',path+'/vault',secret,403,{...confirm,'x-pc-agent':'1'})
  await api('PUT',path+'/vault',secret,403)
  const saved=await api('PUT',path+'/vault',secret,200,confirm)
  assert.ok(!JSON.stringify(saved).includes(secret.value))
  assert.deepEqual((await api('GET',path+'/network')).configured,['token'])
  assert.equal((await api('POST',path+'/resources/sync',{})).result.network,false)
  await api('POST',path+'/actions/sync',{url:origin},403)
  const call=async(url:string,extra:object={},status=200)=>api('POST',path+'/actions/sync',{url:origin+url,...extra},status,{'x-pc-confirm':'external'})
  assert.equal((await call('/echo',{query:{q:'ok'},form:{key:'a b'},method:'POST'})).result.body,'POST key=a+b')
  const alternate='http://localhost:'+address.port
  assert.equal((await call('/',{url:alternate})).result.body,'guest')
  assert.ok((await api('GET',path+'/network')).log.some((e:{origin:string})=>e.origin===alternate))
  assert.equal((await call('/login',{session:'main'})).result.body,'signed')
  assert.equal((await call('/check',{session:'other'})).result.body,'guest')
  const stateBefore=await api('GET','/state')
  assert.ok(!JSON.stringify(stateBefore).includes('sample-cookie-123'))
  await restart()
  assert.equal((await call('/check',{session:'main'})).result.body,'signed')
  assert.equal((await api('GET',path+'/network')).sessions,1)
  await call('/',{clear:'main'})
  assert.equal((await call('/check',{session:'main'})).result.body,'guest')
  assert.equal((await call('/large')).result.body.length,2100000)
  for (const [url,args] of [['/deny',{}],['/timeout',{timeoutMs:120}],['/',{headers:{cookie:'bad'}}],['/',{headers:{authorization:{secret:'token'}}}]] as const)
    await call(url,args,422)
  assert.equal((await call('/deny',{redirect:'manual'})).result.status,302)
  const manual=(await call('/manual',{cookies:'manual',headers:{Cookie:'x=demo'}})).result
  assert.equal(manual.body,'x=demo')
  assert.deepEqual(manual.setCookies,['a=1; Path=/','b=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT'])
  assert.equal(manual.headers['set-cookie'],undefined)
  assert.equal((await call('/manual',{cookies:'manual'})).result.body,'')
  await call('/',{cookies:'manual',session:'main'},422)
  await call('/',{cookies:'session'},422)
  await call('/',{cookies:'unknown'},422)
  assert.equal((await call('/login',{cookies:'session',session:'main'})).result.body,'signed')
  assert.equal((await call('/check',{session:'main'})).result.body,'guest')
  assert.equal((await call('/check',{cookies:'session',session:'other'})).result.body,'guest')
  await call('/',{clear:'main'})
  assert.equal((await call('/check',{cookies:'session',session:'main'})).result.body,'guest')
  const access=await api('GET',path+'/permissions')
  const pending=call('/wait',{},409)
  await slow
  await api('PUT',path+'/permissions',{...access,blockedOrigins:[origin]},200,{'x-pc-confirm':'permissions'})
  assert.equal((await pending).error.code,'NETWORK_CANCELLED')
  const preview=await api('POST',path+'/actions/sync/preview',{})
  assert.equal(preview.networkScope,'system')
  assert.deepEqual(preview.networkOrigins,['https://example.org'])
  await call('/check',{},422)
  const state=await api('GET',path+'/network')
  assert.ok(state.log.length>0 && !JSON.stringify(state).includes('/wait'))
  const current=await api('GET',path+'/permissions')
  await api('PUT',path+'/permissions',{...current,revoked:['network']},200,{'x-pc-confirm':'permissions'})
  assert.equal((await api('GET',path)).enabled,false)
  await api('PUT',path+'/enabled',{enabled:true},403)
  await api('DELETE',path)
  await install(pack(m,source))
  assert.deepEqual((await api('GET',path+'/network')).configured,[])
})

// Phase-one feasibility test only. Neither this mock client nor its network grant ships in campus.usst.
test('上理教务 CAS 模拟 · 双源表单、独立会话、身份核对及中止条件',async t=>{
  if(process.platform!=='win32') process.env.PC_VAULT_KEY=randomBytes(32).toString('base64')
  const {api,install}=await setup(t)
  const portal='https://portal.example.org',cas='https://login.example.org'
  const m:Manifest={...original,id:'demo.cas',permissions:['network','secrets'],
    network:{origins:[portal,cas],secrets:['username','password'].map(id=>({id,title:id,origin:cas}))},
    contributes:{actions:[{...fetchCap,risk:'external'}]}}
  await install(pack(m,`
    export const actions={async sync(_,ctx){
      const portal='https://portal.example.org',login='https://login.example.org/authserver/login'
      const req=(url,options={})=>ctx.network.request({session:'school',redirect:'manual',url,...options})
      await ctx.network.clearSession('school')
      try {
        const entry=await req(portal+'/sso')
        if(entry.status!==302||entry.headers.location!==login) return {state:'unexpected'}
        const page=await req(login)
        if(!page.body.includes('<form action="/authserver/login">')) return {state:'interactive'}
        const form={username:{secret:'username'},password:{secret:'password'},_eventId:'submit'}
        for(const key of ['lt','execution']){
          const match=page.body.match(new RegExp('name="'+key+'" value="([a-z0-9-]+)"'))
          if(!match) return {state:'interactive'}
          form[key]=match[1]
        }
        const response=await req(login,{method:'POST',form})
        const target=response.headers.location
        if(response.status!==302) return {state:'denied'}
        if(!target?.startsWith(portal+'/callback?ticket=')) return {state:'unexpected'}
        if((await req(target)).status!==200) return {state:'expired'}
        if((await req(portal+'/profile')).body!=='fixture-owner') return {state:'identity'}
        const schedule=await req(portal+'/schedule')
        if(schedule.status!==200) return {state:'expired'}
        return {state:'ok',count:JSON.parse(schedule.body).length}
      }catch(e){return {state:e.code||'failed'}}
    }}
  `))
  const path='/plugins/demo.cas'
  const sync=async()=>(await api('POST',path+'/actions/sync',{},200,{'x-pc-confirm':'external'})).result
  let mode='ok',queries=0
  const server=createServer(async(req,res)=>{
    const route=req.url
    if(route==='/sso')return res.writeHead(302,{location:cas+'/authserver/login','set-cookie':'entry=portal-entry; Path=/'}).end()
    if(route==='/authserver/login'){
      if(req.method==='GET'){
        assert.equal(req.headers.cookie,undefined)
        res.setHeader('set-cookie','cas=auth-only; Path=/')
        return res.end(mode==='interactive'?'<form>额外认证</form>':
          '<form action="/authserver/login"><input name="lt" value="test-lt"><input name="execution" value="test-exec"></form>')
      }
      assert.equal(req.headers.cookie,'cas=auth-only')
      let body=''
      for await(const chunk of req)body+=chunk
      assert.deepEqual(Object.fromEntries(new URLSearchParams(body)),{
        username:'fixture-user',password:'fixture-pass',lt:'test-lt',execution:'test-exec',_eventId:'submit'})
      if(mode==='denied')return res.end('rejected')
      if(mode==='echo')return res.end('fixture-user')
      return res.writeHead(302,{location:(mode==='unexpected'?cas:portal)+'/callback?ticket=test'}).end()
    }
    if(route==='/callback?ticket=test'){
      assert.equal(req.headers.cookie,'entry=portal-entry')
      return res.writeHead(200,{'set-cookie':'edu=portal-only; Path=/'}).end()
    }
    assert.equal(req.headers.cookie,'entry=portal-entry; edu=portal-only')
    if(route==='/profile')return res.end(mode==='identity'?'different':'fixture-owner')
    assert.equal(route,'/schedule')
    if(mode==='expired')return res.writeHead(302,{location:cas+'/authserver/login'}).end()
    queries++
    res.end('[{"title":"模拟课程"}]')
  })
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>{server.closeAllConnections();server.close()})
  const a=server.address()
  assert.ok(a && typeof a==='object')
  t.mock.method(https,'request',(url:URL,o:https.RequestOptions,cb:(res:IncomingMessage)=>void)=>{
    assert.equal(url.origin,url.pathname==='/authserver/login'?cas:portal)
    return httpRequest({hostname:'127.0.0.1',port:a.port,path:url.pathname+url.search,method:o.method,headers:o.headers},cb)
  })
  assert.equal((await sync()).state,'SECRET_MISSING')
  for(const [key,value] of [['username','fixture-user'],['password','fixture-pass']]){
    const {revision}=await api('GET',path+'/permissions')
    await api('PUT',path+'/vault',{revision,key,value},200,{'x-pc-confirm':'vault'})
  }
  for(mode of ['interactive','denied','unexpected','identity','expired','echo'])
    assert.equal((await sync()).state,mode==='echo'?'denied':mode)
  mode='ok'
  assert.deepEqual(await sync(),{state:'ok',count:1})
  assert.equal(queries,1)
})

test('系统网络保留域名和 TLS 校验，原样交付服务回显，跨源跳转不转发凭据',async t=>{
  if (process.platform!=='win32') process.env.PC_VAULT_KEY=randomBytes(32).toString('base64')
  const {api,install}=await setup(t)
  const m=connected('http://127.0.0.1:4000')
  m.network!.realtime=true
  await install(pack(m,`
    export const resources={sync(){return {}}}
    export const actions={async sync(input,ctx){
      const options={url:'https://example.org/'+input.path,timeoutMs:input.timeout,
        headers:{authorization:{secret:'token',prefix:'Bearer '}}}
      try {
        if(input.path==='events'||input.path==='stream'){
          const channel=await ctx.network[input.path](options)
          const first=await channel.read(1000)
          await channel.close()
          return {first}
        }
        return await ctx.network.request({...options,redirect:input.path==='cookie'?'manual':'follow',session:'test'})
      }
      catch(e){return {code:e.code}}
    }}
  `))
  const token='unit-test-token-value'
  const path='/plugins/demo.online'
  const send=async (url:string,timeout=3000)=>(await api('POST',path+'/actions/sync',{path:url,timeout},200,{'x-pc-confirm':'external'})).result
  assert.equal((await send('missing')).code,'SECRET_MISSING')
  const {revision}=await api('GET',path+'/permissions')
  await api('PUT',path+'/vault',{revision,key:'token',value:token},200,{'x-pc-confirm':'vault'})
  let calls=0
  const server=createServer((req,res)=>{
    calls++
    if(req.url==='/other') {
      assert.equal(req.headers.authorization,undefined)
      return res.end('redirected')
    }
    assert.equal(req.headers.authorization,'Bearer '+token)
    if(req.url==='/cookie')return res.writeHead(302,{'set-cookie':'id=test-session; Path=/',location:'/home;jsessionid=test-session'}).end()
    if(req.url==='/events')return res.writeHead(200,{'content-type':'text/event-stream'}).end('data: '+token+'\n\n')
    if(req.url==='/stream')return res.write(token.slice(0,5))
    if(req.url==='/jump') return res.writeHead(302,{location:'https://other.example/other'}).end()
    res.end(req.url==='/echo'?token:'ok')
  })
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>{server.closeAllConnections();server.close()})
  const a=server.address()
  assert.ok(a && typeof a==='object')
  // Replace the transport at the last boundary. The test never connects to the public address.
  t.mock.method(https,'request',(url:URL,options:https.RequestOptions,cb:(res:IncomingMessage)=>void)=>{
    assert.equal(options.rejectUnauthorized,true)
    assert.equal(options.lookup,undefined)
    assert.equal(url.hostname,url.pathname==='/other'?'other.example':'example.org')
    return httpRequest({hostname:'127.0.0.1',port:a.port,path:url.pathname,headers:options.headers},cb)
  })
  assert.equal((await send('success')).body,'ok')
  assert.equal((await send('echo')).body,token)
  const redirect=await send('cookie')
  assert.equal(redirect.headers.location,'/home;jsessionid=test-session')
  assert.equal(redirect.headers['set-cookie'],undefined)
  assert.equal((await send('events')).first.data,token)
  assert.equal((await send('stream')).first,token.slice(0,5))
  assert.equal((await send('jump')).body,'redirected')
  assert.equal(calls,7)
  assert.doesNotMatch(JSON.stringify(await api('GET',path+'/network')),/unit-test-token-value|test-session/)
})


test('可信更新只保留兼容凭据和会话，网页按安装授权执行且不影响 Agent',async t=>{
  if(process.platform!=='win32')process.env.PC_VAULT_KEY=randomBytes(32).toString('base64')
  const server=createServer((req,res)=>{
    if(req.url==='/start')res.setHeader('Set-Cookie','sid=sample-session; Path=/')
    res.writeHead(200,{'X-Next-Page':'2','X-Request-ID':'sample-id','RateLimit-Remaining':'15',
      'Connection':'close, X-Internal','X-Internal':'skip'})
    res.end(req.headers.cookie?'online':'offline')
  })
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>{server.closeAllConnections();server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const origin='http://127.0.0.1:'+address.port
  const {api,install,restart}=await setup(t)
  const m=connected(origin)
  const fields=m.network!.secrets!
  fields[0].sessions=['first','companion']
  fields.push({id:'other',title:'其他',origin:'https://example.org',sessions:['second']})
  m.contributes.actions![0].networkReadOnly=true
  m.contributes.actions!.push({...fetchCap,id:'send',risk:'external'})
  m.contributes.commands=[{id:'fetch',title:'查询',action:'sync'}]
  const source=`
    export const resources={sync(){return {}}}
    export const actions={send(){return {}},async sync({session,open},{network}){
      return await network.request({session,url:'${origin}'+(open?'/start':'/check')})
    }}
  `
  const invalid=structuredClone(m)
  invalid.contributes.actions![0].risk='write'
  assert.throws(()=>parseManifest(invalid))
  const path='/plugins/'+m.id
  const state=await install(pack(m,source))
  const digest={'x-pc-digest':state.plugins[0].digest}
  const access=()=>api('GET',path+'/permissions')
  const status=()=>api('GET',path+'/network')
  const permissions=async(input:object,code=200)=>api('PUT',path+'/permissions',{...await access(),...input},code,{'x-pc-confirm':'permissions'})
  const configure=async(values:object)=>api('PUT',path+'/vault',{revision:(await access()).revision,values},200,{'x-pc-confirm':'vault'})
  const run=async(session:string,open=false)=>(await api('POST',path+'/actions/sync',{session,open},200,{'x-pc-confirm':'external'})).result
  await configure({token:'fake-a',other:'fake-b'})
  assert.ok(!(await access()).trustedQueries)
  const res=(await api('POST',path+'/actions/sync',{session:'first',open:true},200,digest)).result
  assert.equal(res.headers['x-next-page'],'2')
  assert.equal(res.headers['x-request-id'],'sample-id')
  assert.equal(res.headers['ratelimit-remaining'],'15')
  for(const key of ['connection','x-internal','set-cookie'])assert.ok(!(key in res.headers))
  await api('POST',path+'/actions/send',{},200,digest)
  await api('POST',path+'/actions/send',{},403,{...digest,'x-pc-agent':'1'})
  await api('POST',path+'/actions/sync',{},403,{...digest,'x-pc-agent':'1'})
  await api('POST',path+'/actions/sync',{},403)
  await api('POST',path+'/commands/fetch',{},200,digest)
  await permissions({blockedOrigins:['https://example.org']})
  assert.ok(!(await access()).trustedQueries)
  await api('POST',path+'/actions/sync',{},200,digest)
  await permissions({trustedQueries:['sync']})
  assert.ok(!(await access()).trustedQueries)
  await run('second',true)
  await run('companion',true)
  assert.equal((await status()).sessions,3)
  await configure({token:'new-value'})
  assert.equal((await status()).sessions,1)
  assert.equal((await run('first')).body,'offline')
  assert.equal((await run('second')).body,'online')
  async function upgrade(version:string){
    const zip=pack({...m,version},source)
    const {digest,current,retention}=await api('POST','/packages/inspect',zip)
    const headers={'x-pc-confirm':'update','x-pc-digest':digest,'x-pc-revision':String(current.revision)}
    await api('POST','/packages/update',zip,409,{...headers,'x-pc-keep':'stale,credentials'})
    await api('POST','/packages/update',zip,200,{...headers,'x-pc-keep':retention.token+',credentials'})
    return retention
  }
  assert.equal((await upgrade('2.0.0')).keepSessions,true)
  await restart()
  assert.equal((await run('second')).body,'online')
  assert.equal((await status()).configured.length,2)
  assert.ok(!(await access()).trustedQueries)
  assert.deepEqual((await access()).blockedOrigins,['https://example.org'])
  fields[0].origin='https://different.example.org'
  m.network!.origins!.push(fields[0].origin)
  assert.equal((await upgrade('3.0.0')).keepSessions,false)
  assert.deepEqual((await status()).configured,['other'])
  assert.equal((await status()).sessions,0)
  m.network!.purpose='使用不同的服务'
  await upgrade('4.0.0')
  assert.deepEqual((await status()).configured,[])
})

test('联网任务按失败次数退避，存储与普通备份均不含明文密钥',async t=>{
  if (process.platform!=='win32') process.env.PC_VAULT_KEY=randomBytes(32).toString('base64')
  const {app,api,install}=await setup(t)
  const m=connected('http://127.0.0.1:3001')
  m.contributes={jobs:[{id:'fetch',title:'后台更新',network:true,intervalSeconds:1}]}
  await install(pack(m,"export const jobs={async fetch(_,ctx){await ctx.network.request({url:'file:///invalid'});return []}}"))
  await eventually(async()=>!!(await api('GET','/jobs'))[0]?.runs)
  const [status]=await api('GET','/jobs')
  assert.equal(status.failures,1)
  assert.match(status.error,/NETWORK_DENIED/)
  assert.ok(Date.parse(status.nextRun)-Date.parse(status.lastRun)>=10000)
  const key='sample-backup-secret-123'
  await api('PUT','/plugins/demo.online/vault',{revision:1,key:'token',value:key},200,{'x-pc-confirm':'vault'})
  const backup=await app.inject({method:'GET',url:API+'/backup',headers})
  assert.equal(backup.statusCode,200)
  assert.ok(!backup.rawPayload.includes(key))
})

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

  const compatible=pack({...manifest,version:'1.8.0'},backend)
  const p=await api('POST','/packages/inspect',compatible)
  assert.equal(p.retention.items.length,2)
  await api('POST','/packages/update',compatible,200,{'x-pc-digest':p.digest,'x-pc-confirm':'update',
    'x-pc-revision':String(p.current.revision),'x-pc-keep':p.retention.token+',rules'})
  await restart()
  const rebound=(await api('GET','/automations')).rules
  assert.equal(rebound[0].sourceDigest,p.digest)
  assert.equal(rebound[2].targetDigest,p.digest)
  assert.ok(rebound.every((r:{enabled:boolean})=>r.enabled))
  await api('POST','/plugins/demo.chain/actions/act',{})
  await eventually(async()=> (await api('POST',tasks+'resources/tasks',{})).result.total===2)
  const changed=pack({...manifest,version:'1.9.0',contributes:{...manifest.contributes,
    commands:[{id:'write',title:'写入',action:'act',automatable:false}]}},backend)
  const delta=await api('POST','/packages/inspect',changed)
  assert.deepEqual(delta.retention.items.map((item:{compatible:boolean})=>item.compatible),[true,false])
  await api('POST','/packages/update',changed,200,{'x-pc-digest':delta.digest,'x-pc-confirm':'update',
    'x-pc-revision':String(delta.current.revision),'x-pc-keep':delta.retention.token+',rules'})
  assert.deepEqual((await api('GET','/automations')).rules.map((r:{enabled:boolean})=>r.enabled),[true,true,false])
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
