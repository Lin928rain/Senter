import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempDisposableSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { API, type AgentMode } from '../packages/protocol/index.ts'
import { buildServer } from '../apps/server/app.ts'
import { mcpConfig } from '../apps/mcp/config.ts'

const pluginId='personal.notes'
const uri='pc://personal.notes/list'
const command={pluginId,kind:'commands',key:'capture',input:{body:'测试一行\n含中文与 “引号”'}}
const headers={'x-pc-client':'1'}
async function setup(t:TestContext) {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'pc-mcp-'))
  const app=await buildServer({dataDir:tmp.path})
  const address=await app.listen({host:'127.0.0.1',port:0})
  const port=Number(new URL(address).port)
  const clients:Client[]=[]
  t.after(async()=>{
    await Promise.all(clients.map(c=>c.close()))
    await app.close()
    tmp.remove()
  })
  const cli=async (...args:string[])=>JSON.parse((await promisify(execFile)(process.execPath,['apps/cli/main.ts',...args],
    {env:{...process.env,PC_PORT:String(port)}})).stdout)
  async function install(file='dist/example.zip') {
    const payload=readFileSync(file)
    const h={...headers,'content-type':'application/zip'}
    const info=await app.inject({url:API+'/packages/inspect',method:'POST',payload,headers:h})
    const result=await app.inject({url:API+'/packages/install',method:'POST',payload,headers:{...h,'x-pc-digest':info.json().digest}})
    assert.equal(result.statusCode,200)
  }
  async function connect(mode:AgentMode='read',consent?:(text:string)=>boolean) {
    const client=new Client({name:'pc-tests',version:'1.0.0'},{capabilities:consent?{elicitation:{form:{}}}:{}})
    clients.push(client)
    if(consent) client.setRequestHandler(ElicitRequestSchema,async req=>consent(req.params.message)
      ? {action:'accept' as const,content:{approve:true}}:{action:'decline' as const})
    const config=mcpConfig(port,mode).mcpServers['personal-center']
    await client.connect(new StdioClientTransport({...config,cwd:tmp.path}))
    const call=async(name:string,input:Record<string,unknown>={},error?:string)=>{
      const response=await client.callTool({name,arguments:input})
      const body=response.structuredContent as {ok:boolean;data:any;error?:{code:string}}
      assert.equal(body?.ok,!error,JSON.stringify(response).slice(0,400))
      assert.equal(!!response.isError,!!error)
      assert.deepEqual(JSON.parse((response.content as {text:string}[])[0].text),body)
      if(error) assert.equal(body.error?.code,error)
      return body.data
    }
    return {client,call}
  }
  return {app,install,connect,cli,port}
}

test('MCP 默认只读，跨工作目录握手，目录、资源与磁贴随插件启停变化',async t=>{
  const {connect,cli,install,port,app}=await setup(t)
  assert.deepEqual(await cli('mcp-config'),mcpConfig(port))
  const report=await cli('mcp-check')
  assert.equal(report.connected,true)
  assert.equal(report.port,port)
  assert.equal(report.tools.includes('pc_execute'),false)
  assert.deepEqual(await (await fetch('http://127.0.0.1:'+port+API+'/agent/mcp',{headers})).json(),mcpConfig(port))
  const {client,call}=await connect()
  assert.equal(client.getServerVersion()?.name,'personal-center')
  assert.ok((await client.listTools()).tools.every(tool=>tool.annotations?.readOnlyHint && tool.name!=='pc_execute'))
  assert.equal((await call('pc_catalog')).total,0)
  assert.equal((await call('pc_overview')).mode,'read')
  assert.ok((await client.listResources()).resources.some(r=>r.uri==='pc://workspace/catalog'))
  await install()
  assert.equal((await call('pc_catalog',{query:'随手记'})).items[0].id,pluginId)
  const listed=(await client.listResources()).resources.map(r=>r.uri)
  assert.ok(listed.includes(uri))
  assert.ok(!listed.includes('pc://personal.notes/detail'))
  assert.equal((await call('pc_describe',{pluginId,kind:'actions',key:'remove'})).capability.risk,'destructive')
  assert.equal((await call('pc_prepare',command)).blocked,'READ_ONLY')
  assert.equal((await call('pc_read',{uri})).result.length,0)
  const note=(await cli('call',pluginId,'create',JSON.stringify({body:'跨客户端验证'}))).result
  const contents=(await client.readResource({uri})).contents[0]
  assert.ok('text' in contents)
  assert.equal(JSON.parse(String(contents.text))[0].id,note.id)
  assert.equal((await call('pc_read',{uri:'pc://personal.notes/detail',input:{id:note.id}})).result.body,note.body)
  assert.equal((await call('pc_search',{query:'跨客户端'})).results[0].ref,note.id)
  const board=await cli('dashboard')
  const id=randomUUID()
  board.widgets=[{id,type:'list',pluginId,x:0,y:0,w:8,h:5,config:{scope:'all'}}]
  await cli('layout',JSON.stringify(board))
  assert.equal((await call('pc_dashboard',{width:320})).layout.mode,'compact')
  assert.equal((await call('pc_widget',{id})).result[0].id,note.id)
  await cli('disable',pluginId)
  assert.equal((await call('pc_catalog')).total,0)
  assert.ok(!(await client.listResources()).resources.some(r=>r.uri===uri))
  await call('pc_read',{uri},'INACTIVE')
  await cli('enable',pluginId)
  assert.equal((await call('pc_read',{uri})).result.length,1)
  await app.close()
  await call('pc_overview',{},'OFFLINE')
})

test('MCP 预览绑定参数、版本与票据，只允许明确授权的一次普通写入',async t=>{
  const {connect,cli,install}=await setup(t)
  await install()
  await install('dist/standard/todo.zip')
  const draft=JSON.stringify({name:'转待办',source:pluginId,event:'created',target:'personal.todo',command:'create',input:{title:'{{title}}'}})
  const {ticket}=await cli('automation','preview',draft)
  await cli('automation','save',draft,ticket,'--confirm','enable')
  const {client,call}=await connect('write')
  await call('pc_prepare',{...command,input:{bogus:'not allowed'}},'INVALID_INPUT')
  const prepared=await call('pc_prepare',command)
  assert.equal(prepared.automations[0].target,'personal.todo')
  assert.equal(prepared.automations[0].input,undefined)
  assert.equal(prepared.executed,false)
  assert.deepEqual((await cli('read',uri)).result,[])
  assert.deepEqual((await cli('preview',pluginId,'command','capture',JSON.stringify(command.input))).automations,prepared.automations)
  const confirm={ticket:prepared.ticket,confirm:'write'}
  assert.equal((await client.callTool({name:'pc_execute',arguments:{...confirm,input:{body:'替换'}}})).isError,true)
  const note=(await call('pc_execute',confirm)).result
  assert.equal(note.body,command.input.body)
  await call('pc_execute',confirm,'EXPIRED')
  assert.equal((await cli('read',uri)).result.length,1)
  const remove={pluginId,kind:'actions',key:'remove',input:{id:note.id}}
  assert.equal((await call('pc_prepare',remove)).blocked,'RISK_BLOCKED')
  const stale=await call('pc_prepare',command)
  await cli('call',pluginId,'create',JSON.stringify({body:'另一处修改'}))
  await call('pc_execute',{ticket:stale.ticket,confirm:'write'},'CONFLICT')
  const wrong=await call('pc_prepare',command)
  await call('pc_execute',{ticket:wrong.ticket,confirm:'external'},'CONFIRM_REQUIRED')
  assert.equal((await call('pc_activity',{kind:'rules'})).total,1)
  assert.equal((await cli('read',uri)).result.length,2)
})

test('MCP 高风险写入需要客户端表单，拒绝后不执行，明确同意才删除',async t=>{
  const {connect,cli,install}=await setup(t)
  await install()
  const {id}=(await cli('call',pluginId,'create',JSON.stringify({body:'待确认'}))).result
  const remove={pluginId,kind:'actions',key:'remove',input:{id}}
  const unsupported=await connect('confirm')
  assert.equal((await unsupported.call('pc_prepare',remove)).blocked,'CONFIRM_UNAVAILABLE')
  let allow=false
  const {call}=await connect('confirm',text=>{assert.ok(text.includes(id) && text.includes('destructive'));return allow})
  const prepare=async()=>({ticket:(await call('pc_prepare',remove)).ticket,confirm:'destructive'})
  await call('pc_execute',await prepare(),'DECLINED')
  assert.equal((await cli('read',uri)).result.length,1)
  allow=true
  await call('pc_execute',await prepare())
  assert.deepEqual((await cli('read',uri)).result,[])
})

test('CLI 权限变更立即限制已连接的 MCP、旧票据、资源目录和搜索',async t=>{
  const {cli,install,connect}=await setup(t)
  await install()
  const {client,call}=await connect('write')
  const {ticket}=await call('pc_prepare',command)
  const access=await cli('permissions',pluginId)
  const update=(options:object)=>cli('permissions',pluginId,JSON.stringify(options),'--confirm','permissions')
  const current=await update({...access,agent:['read']})
  const catalog=(await call('pc_catalog')).items[0]
  assert.deepEqual(catalog.actions,[])
  assert.deepEqual(catalog.commands,[])
  assert.deepEqual(await cli('commands'),[])
  await call('pc_execute',{ticket,confirm:'write'},'AGENT_DENIED')
  await call('pc_prepare',command,'AGENT_DENIED')
  assert.deepEqual((await call('pc_read',{uri})).result,[])
  await assert.rejects(cli('call',pluginId,'create',JSON.stringify(command.input)),/AGENT_DENIED/)
  await update({...current,agent:[]})
  await call('pc_read',{uri},'AGENT_DENIED')
  await call('pc_describe',{pluginId},'AGENT_DENIED')
  assert.deepEqual((await call('pc_overview')).plugins,[])
  assert.equal((await call('pc_catalog')).total,0)
  assert.ok(!(await client.listResources()).resources.some(r=>r.uri===uri))
  assert.deepEqual((await cli('search','随手记')).results,[])
  assert.deepEqual((await cli('state')).plugins,[])
})
