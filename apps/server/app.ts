import { join, resolve } from 'node:path'
import type { ServerResponse } from 'node:http'
import { readdir } from 'node:fs/promises'
import Fastify, {type FastifyRequest} from 'fastify'
import fastifyStatic from '@fastify/static'
import { API, active, MAX_FILE } from '@pc/protocol'
import type { Data, Dashboard } from '@pc/protocol'
import { AppError, ensure } from './errors.ts'
import { exampleSource } from './example.ts'
import { assetType, inspect, maxPackage } from './packages.ts'
import { decodeBackup, maxBackup } from './backup.ts'
import { commands, type SearchRequest } from './search.ts'
import { mcpConfig } from '../mcp/config.ts'
import { Registry } from './registry.ts'

const root = resolve(import.meta.dirname, '../..')
const moduleRoute = API + '/plugins/:id/:digest/frontend.mjs'
const assetRoute = API + '/plugins/:id/:digest/assets/*'
interface ServerOptions {
  offline?:boolean
  dataDir: string
  web?: boolean
  logger?: boolean
  exampleFile?: string
}
type Plugin = { Params: { id: string } }
type Request = Plugin & { Body: Record<string, unknown> }

export async function buildServer(options: ServerOptions) {
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 4*1024*1024 })
  const registry = new Registry(options.dataDir,options.offline)
  await registry.load()
  app.addHook('onClose', () => registry.close())
  const streams=new Set<ServerResponse>()
  app.addHook('preClose',async ()=>{
    registry.cancelDownloads()
    for (const response of streams) response.end()
  })
  const loadExample = exampleSource(options.exampleFile)
  const standardDir = join(root, 'dist/standard')
  const sources = new Map<string, ReturnType<typeof exampleSource>>()
  async function standardPackages() {
    const names = await readdir(standardDir).catch(() => [] as string[])
    for (const name of sources.keys()) if (!names.includes(name)) sources.delete(name)
    const files = await Promise.all(names.filter(name => name.endsWith('.zip')).sort().map(name => {
      if (!sources.has(name)) sources.set(name, exampleSource(join(standardDir, name)))
      return sources.get(name)!().catch(err => { app.log.warn({ err }, '标准插件包无效'); return undefined })
    }))
    return files.filter(file => !!file)
  }
  const agent=(req:FastifyRequest)=>req.headers['x-pc-agent']==='1'
  async function snapshot(req:FastifyRequest) {
    const standard = (await standardPackages()).map(({ preview, digest }) => ({ ...preview, digest }))
    const example = await loadExample().catch(error => {
      app.log.warn({ err: error }, '示例无法使用')
      return undefined
    })
    return { ...registry.snapshot(agent(req)), standard, example: example?.preview }
  }

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err instanceof AppError ? err.status : (err.statusCode ?? 500)
    const code = err instanceof AppError ? err.code : status === 413 ? 'TOO_LARGE' : status >= 500 ? 'INTERNAL' : 'BAD_REQUEST'
    if (code === 'INTERNAL') req.log.error(err)
    const message = code === 'INTERNAL' ? '服务器内部错误' : code === 'TOO_LARGE' ? '请求内容过大' : err.message
    reply.code(status).send({ error: { code, message } })
  })
  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy',"connect-src 'self'")
      .header('X-Frame-Options', 'DENY').header('Referrer-Policy', 'no-referrer')
      .header('Cache-Control', 'no-store')
    const host = req.headers.host ?? ''
    ensure(/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host), '仅限本机访问', 403, 'LOCAL_ONLY')
    ensure(!req.headers.origin || req.headers.origin === 'http://' + host, '拒绝跨来源请求', 403, 'ORIGIN_DENIED')
    // ESM imports cannot add a client header. Match the registered module route, not
    // the raw URL, which can include build-tool query parameters such as ?import.
    const route = req.routeOptions.url
    if (route?.startsWith(API) && !(req.method === 'GET' && (route === moduleRoute || route===assetRoute))) {
      ensure(req.headers['x-pc-client'] === '1', '缺少本地客户端标识', 403, 'CLIENT_REQUIRED')
    }
  })

  app.addContentTypeParser('application/zip', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
  app.addContentTypeParser('application/octet-stream', { parseAs:'buffer', bodyLimit:maxBackup }, (_req,body,done)=>done(null,body))
  app.get<{ Querystring:{recovery?:string} }>(API+'/backup',async (req,reply) => {
    const bytes = registry.backup(req.query.recovery === '1')
    return reply.type('application/octet-stream').header('content-disposition','attachment; filename="senter.pcbackup"').send(bytes)
  })
  app.post<{Body:Buffer}>(API+'/backup/inspect',{bodyLimit:maxBackup},async req => decodeBackup(req.body,registry.version).preview)
  app.post<{Body:Buffer}>(API+'/backup/restore',{bodyLimit:maxBackup},async req => {
    ensure(req.headers['x-pc-confirm'] === 'restore','恢复需要明确确认',403,'CONFIRM_REQUIRED')
    const {archive,preview} = decodeBackup(req.body,registry.version)
    ensure(req.headers['x-pc-digest'] === preview.digest,'备份已变更，请重新预览',409,'BACKUP_CHANGED')
    await registry.restore(archive,req.headers['x-pc-version'])
    return snapshot(req)
  })
  app.get(API + '/state', snapshot)
  app.get(API+'/automations',async req=>registry.automations(agent(req)))
  app.post(API+'/automations/preview',async req=>registry.previewRule(req.body,agent(req)))
  app.post(API+'/automations',async req=>{
    ensure(req.headers['x-pc-confirm']==='enable', '启用规则需要明确确认',403,'CONFIRM_REQUIRED')
    return registry.saveRule(req.body,req.headers['x-pc-preview'],agent(req))
  })
  app.post<{Params:{id:string;mode:string};Body:{revision:number}}>(API+'/automations/:id/:mode',async req=>{
    const {id,mode}=req.params
    ensure(mode==='pause' || mode==='resume' || mode==='remove','未知规则操作')
    ensure(mode==='pause' || req.headers['x-pc-confirm']===mode,'规则操作需要明确确认',403,'CONFIRM_REQUIRED')
    return registry.changeRule(id,req.body?.revision,mode,agent(req))
  })
  app.get(API+'/agent/mcp',async req=>mcpConfig(req.raw.socket.localPort??Number(process.env.PC_PORT||4317)))
  app.get(API + '/jobs', async req => registry.jobs().filter(j=>!agent(req) || registry.allows(j.pluginId)))
  app.get<Plugin>(API+'/plugins/:id/reminders',async req=>{
    if (agent(req)) registry.requireAgent(req.params.id)
    return registry.reminders(req.params.id)
  })
  app.get<Plugin>(API+'/plugins/:id/diagnostics',async req=>{
    if (agent(req)) registry.requireAgent(req.params.id)
    return registry.diagnostics(req.params.id,agent(req))
  })
  app.post<{Params:{id:string;key:string;mode:string};Body:{runId?:string}}>(API+'/plugins/:id/jobs/:key/:mode',async req=>{
    const {id,key,mode}=req.params
    ensure(req.headers['x-pc-confirm']===mode,'任务操作需要确认',403,'CONFIRM_REQUIRED')
    return registry.controlJob(id,key,mode,req.body?.runId,req.headers['x-pc-digest'],agent(req))
  })
  app.get(API + '/events', async req => registry.events().filter(e=>!agent(req) || registry.allows(e.pluginId)))
  app.put<Plugin>(API + '/events/:id/read', async req => {
    if (agent(req)) {
      const event=registry.events().find(e=>e.id===Number(req.params.id))
      if (event) registry.requireAgent(event.pluginId,'write')
    }
    registry.acknowledge(Number(req.params.id))
    return snapshot(req)
  })
  app.get<{ Params: { digest: string } }>(API + '/standard/:digest', async (req, reply) => {
    const file = (await standardPackages()).find(p => p.digest === req.params.digest)
    ensure(file, '找不到该版本，请刷新后重试', 404, 'NOT_FOUND')
    return reply.type('application/zip').send(file.bytes)
  })
  app.get(API + '/version', async () => ({ version: registry.version }))
  // Only announce revision changes. Refresh through the usual permission-filtered endpoints.
  app.get(API+'/changes',async (_req,reply)=>{
    ensure(streams.size<64,'订阅连接过多',429,'BUSY')
    reply.hijack()
    const res=reply.raw
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store','x-content-type-options':'nosniff'})
    streams.add(res)
    const announce=(version:string)=>{
      if (!res.destroyed && !res.writableEnded && !res.write('data: '+version+'\n\n')) res.end()
    }
    const off=registry.subscribe(announce)
    const timer=setInterval(()=>{if (!res.write(': keepalive\n\n')) res.end()},20000).unref()
    res.once('close',()=>{clearInterval(timer);off();streams.delete(res)})
    announce(registry.version)
  })
  app.post<{Body:SearchRequest}>(API+'/search',async req=>registry.search(req.body,agent(req)))
  app.get(API+'/commands',async req=>commands(registry.snapshot(agent(req))).filter(c=>!agent(req) || registry.allows(c.pluginId,c.risk)))
  app.get(API + '/catalog', async req => registry.snapshot(agent(req)).plugins.filter(active).map(({ manifest,access }) => {
    const { id, name, version, description, contributes } = manifest
    const actions=contributes.actions?.filter(a=>!agent(req) || registry.allows(id,a.risk))
    return { id, name, version, description, agent:access?.agent,network:manifest.network,
      services:contributes.services??[],imports:contributes.imports??[],sandbox:!!(manifest.sandbox || access?.sandbox),
      events: contributes.events ?? [], jobs: contributes.jobs ?? [], search: contributes.search ?? [], commands: contributes.commands?.filter(c=>actions?.some(a=>a.id===c.action)) ?? [],
      resources: contributes.resources?.map(({ id: key, title, description }) => ({ key, title, description, acceptsEmpty:!!registry.get(id).checks.get('resources/'+key)?.input({}), uri: 'pc://' + id + '/' + key })) ?? [],
      actions: actions?.map(({ id: key, title, description, risk }) => ({ key, title, description, risk })) ?? [] }
  }))
  app.get<Plugin>(API + '/plugins/:id', async req => {
    if (agent(req)) registry.requireAgent(req.params.id)
    return registry.get(req.params.id, false).info
  })
  app.get<Plugin>(API+'/plugins/:id/permissions',async req=>registry.access(req.params.id))
  app.get<Plugin>(API+'/plugins/:id/usage',async req=>{
    if (agent(req)) registry.requireAgent(req.params.id)
    return registry.usage(req.params.id)
  })
  type FileQuery=Plugin & {Querystring:{path:string}}
  const privateFiles=API+'/plugins/:id/files'
  function fileAccess(req:FastifyRequest,destructive=false) {
    ensure(!agent(req),'Agent 请通过已声明的资源与操作访问',403,'AGENT_DENIED')
    if (destructive) ensure(req.headers['x-pc-confirm']==='destructive','删除需确认',403,'CONFIRM_REQUIRED')
    return req.headers['x-pc-digest']
  }
  app.post<Request>(privateFiles+'/list',async req=>registry.files(req.params.id,fileAccess(req),'list','',req.body))
  app.get<FileQuery>(privateFiles,async (req,reply)=>{
    const data=await registry.files(req.params.id,fileAccess(req),'read',req.query.path)
    return reply.type('application/octet-stream').header('Content-Disposition','attachment').send(data)
  })
  app.put<FileQuery & {Body:Buffer}>(privateFiles,{bodyLimit:MAX_FILE},async req=>
    registry.files(req.params.id,fileAccess(req),'upload',req.query.path,req.body))
  app.delete<FileQuery>(privateFiles,async req=>registry.files(req.params.id,fileAccess(req,true),'remove',req.query.path))
  app.delete<Plugin>(privateFiles+'/cache',async req=>registry.files(req.params.id,fileAccess(req,true),'clear',''))
  app.post<Request>(API+'/plugins/:id/network/download',async (req,reply)=>{
    const {id}=req.params
    if(agent(req))registry.requireAgent(id,'external')
    const {network,info}=registry.get(id)
    ensure(info.digest===req.headers['x-pc-digest'],'插件已改变，请刷新后重试',409,'CONFLICT')
    ensure(network && typeof req.body?.token==='string','下载标识无效')
    const response=network.takeDownload(req.body.token)
    reply.raw.once('close',()=>response.destroy())
    if(response.headers['content-length'])reply.header('Content-Length',response.headers['content-length'])
    return reply.type('application/octet-stream').header('Content-Disposition','attachment').send(response)
  })
  app.get<Plugin>(API+'/plugins/:id/network',async req=>{
    if (agent(req)) registry.requireAgent(req.params.id)
    return registry.networkStatus(req.params.id)
  })
  app.post<{Params:{id:string;key:string}}>(API+'/plugins/:id/oauth/:key',async req=>{
    ensure(!agent(req),'登录仅限本机网页',403,'AGENT_DENIED')
    ensure(req.headers['x-pc-confirm']==='oauth','请确认登录授权',403,'CONFIRM_REQUIRED')
    return registry.login(req.params.id,req.params.key,req.headers['x-pc-digest'])
  })
  app.put<Request>(API+'/plugins/:id/vault',async req=>{
    ensure(!agent(req),'凭据仅可在本机网页设置',403,'AGENT_DENIED')
    ensure(req.headers['x-pc-confirm']==='vault','请确认凭据操作',403,'CONFIRM_REQUIRED')
    await registry.configureVault(req.params.id,req.body)
    return snapshot(req)
  })
  app.put<Request>(API+'/plugins/:id/permissions',async req=>{
    ensure(req.headers['x-pc-confirm']==='permissions','修改权限需要明确确认',403,'CONFIRM_REQUIRED')
    await registry.setAccess(req.params.id,req.body)
    return snapshot(req)
  })
  app.get<{Params:{id:string;digest:string}}>(API+'/plugins/:id/:digest/frame',async req=>{
    ensure(!agent(req),'视图仅供工作台使用',403,'AGENT_DENIED')
    const {info,bundle}=registry.get(req.params.id)
    ensure((info.manifest.sandbox || info.access?.sandbox) && bundle.digest===req.params.digest && bundle.frontend,'隔离入口不可用',404,'NOT_FOUND')
    const assets=Object.fromEntries(Object.entries(bundle.assets??{}).map(([name,value])=>[name,{value,mime:assetType(name)}]))
    return {source:bundle.frontend,assets}
  })
  app.get<{ Params: { id: string; digest: string } }>(moduleRoute, async (req, reply) => {
    const { bundle,info } = registry.get(req.params.id)
    ensure(!info.manifest.sandbox && !info.access?.sandbox,'请使用隔离视图',403,'PERMISSION_DENIED')
    ensure(bundle.digest === req.params.digest && bundle.frontend, '页面入口不存在', 404, 'NOT_FOUND')
    return reply.type('text/javascript; charset=utf-8').send(bundle.frontend)
  })

  app.get<{Params:{id:string;digest:string;'*':string}}>(assetRoute,async (req,reply)=>{
    const {bundle,info}=registry.get(req.params.id)
    const name='assets/'+req.params['*']
    const type=assetType(name)
    ensure(type!=='text/javascript' || !(info.manifest.sandbox || info.access?.sandbox),'隔离代码仅供视图使用',403,'PERMISSION_DENIED')
    ensure(bundle.digest===req.params.digest && bundle.assets && Object.hasOwn(bundle.assets,name),'资源不存在',404,'NOT_FOUND')
    return reply.type(type).send(Buffer.from(bundle.assets[name],'base64'))
  })

  app.get(API + '/example', async (_req, reply) => {
    const example = await loadExample()
    ensure(example, '请先构建示例插件', 404, 'NOT_FOUND')
    return reply.type('application/zip').send(example.bytes)
  })
  app.post<{ Body: Buffer }>(API + '/packages/inspect',{bodyLimit:maxPackage}, async req => {
    return registry.inspect((await inspect(req.body)).bundle)
  })
  app.post<{ Body: Buffer }>(API + '/packages/install',{bodyLimit:maxPackage}, async req => {
    const packageInfo = await inspect(req.body)
    ensure(req.headers['x-pc-digest'] === packageInfo.bundle.digest, '请先预览并确认同一份插件包', 409, 'PACKAGE_CHANGED')
    await registry.install(packageInfo)
    return snapshot(req)
  })
  app.post<{Body:Buffer}>(API+'/packages/update',{bodyLimit:maxPackage},async req => {
    ensure(req.headers['x-pc-confirm'] === 'update','更新需要明确确认',403,'CONFIRM_REQUIRED')
    const {bundle} = await inspect(req.body)
    ensure(req.headers['x-pc-digest'] === bundle.digest,'更新包已变更，请重新预览',409,'PACKAGE_CHANGED')
    const keep=req.headers['x-pc-keep']
    ensure(keep===undefined || typeof keep==='string' && !!keep,'保留授权参数无效')
    await registry.update(bundle,Number(req.headers['x-pc-revision']),keep)
    return snapshot(req)
  })
  app.post<Request>(API+'/plugins/:id/rollback',async req => {
    ensure(req.headers['x-pc-confirm'] === 'rollback','回滚需要明确确认',403,'CONFIRM_REQUIRED')
    await registry.rollback(req.params.id,req.body?.revision,req.body?.version)
    return snapshot(req)
  })
  app.put<Request>(API + '/plugins/:id/enabled', async req => {
    await registry.setEnabled(req.params.id, req.body?.enabled as boolean)
    return snapshot(req)
  })
  app.delete<Plugin>(API + '/plugins/:id', async req => {
    await registry.uninstall(req.params.id)
    return snapshot(req)
  })
  app.put<Request>(API + '/plugins/:id/settings', async req => {
    await registry.updateSettings(req.params.id, req.body?.settings, req.body?.revision as number,agent(req))
    return snapshot(req)
  })
  app.get(API + '/dashboards', async req => registry.snapshot(agent(req)).dashboards)
  app.get<Plugin>(API + '/dashboards/:id', async req => {
    const board = registry.snapshot(agent(req)).dashboards.find(b => b.id === req.params.id)
    ensure(board, '主页不存在', 404, 'NOT_FOUND')
    return board
  })
  app.post<{ Body: { id?: string; name: string } }>(API + '/dashboards', async req => {
    const id = req.body?.id ?? crypto.randomUUID()
    ensure(typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id), '主页 ID 必须是小写 UUID')
    registry.board(id, 'create', undefined, req.body?.name)
    return snapshot(req)
  })
  app.put<Plugin & { Body: { action: 'rename' | 'up' | 'down'; revision: number; name?: string } }>(API + '/dashboards/:id', async req => {
    ensure(['rename', 'up', 'down'].includes(req.body?.action), '无效的主页操作')
    registry.board(req.params.id, req.body.action, req.body.revision, req.body.name)
    return snapshot(req)
  })
  app.delete<Plugin & { Body: { revision: number } }>(API + '/dashboards/:id', async req => {
    registry.board(req.params.id, 'delete', req.body?.revision)
    return snapshot(req)
  })
  app.get(API + '/dashboard', async req => registry.snapshot(agent(req)).dashboard)
  app.put<{ Body: Dashboard }>(API + '/dashboard', async req => {
    registry.layout(req.body?.widgets, req.body?.revision, req.body?.id,agent(req))
    return snapshot(req)
  })
  app.get<Plugin>(API + '/dashboard/widgets/:id', async req => {
    const { dashboards, plugins } = registry.snapshot(agent(req))
    const board = dashboards.find(b => b.widgets.some(item => item.id === req.params.id))
    const instance = board?.widgets.find(item => item.id === req.params.id)
    ensure(instance, '找不到磁贴实例', 404, 'NOT_FOUND')
    const plugin = plugins.find(p => p.manifest.id === instance.pluginId)
    const widget = plugin?.manifest.contributes.widgets?.find(w => w.id === instance.type)
    if (!active(plugin) || !widget) return { dashboardId: board!.id, instance, available: false }
    const result = widget.resource ? await registry.invoke(instance.pluginId, 'resources', widget.resource, instance.config,{agent:agent(req)}) : null
    return { dashboardId: board!.id, instance, available: true, title: instance.title ?? widget.title, resource: widget.resource ?? null, result }
  })
  for (const kind of ['resources', 'actions', 'commands'] as const) {
    if(kind!=='resources') app.post<{Params:{id:string;key:string};Body:Data}>(API+'/plugins/:id/'+kind+'/:key/preview',async req=>
      registry.previewAction(req.params.id,kind,req.params.key,req.body,agent(req)))
    app.post<{ Params: { id: string; key: string }; Body: Data }>(API + '/plugins/:id/' + kind + '/:key', async req => {
      const { id, key } = req.params
      const result = await registry.invoke(id, kind, key, req.body, {
        confirmRisk:req.headers['x-pc-confirm'] as string | undefined,
        digest:req.headers['x-pc-digest'] as string | undefined,
        version:req.headers['x-pc-version'] as string | undefined,
        agent:agent(req)
      })
      return { result }
    })
  }

  if (options.web) {
    await app.register(fastifyStatic, { root: join(root, 'apps/web/dist'), cacheControl: false })
  }
  return app
}
