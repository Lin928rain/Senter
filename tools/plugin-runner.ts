import { mkdtempDisposableSync } from 'node:fs'
import { plan } from './plugin-plan.ts'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { build } from 'esbuild'
import { frameDocument } from './frame.ts'
import { buildServer } from '../apps/server/app.ts'
import { API, type JobStatus } from '../packages/protocol/index.ts'
import type { bundle } from './bundle.ts'

type Archive = Awaited<ReturnType<typeof bundle>>
const entry = resolve(import.meta.dirname,'../apps/web/src/Preview.tsx')

async function assets() {
  const {outputFiles} = await build({
    entryPoints:[entry],bundle:true,write:false,outfile:'preview.js',format:'esm',target:'es2022',
    jsx:'automatic',define:{'process.env.NODE_ENV':'"production"',__PC_FRAME__:JSON.stringify(frameDocument())},logLevel:'silent'
  })
  return outputFiles
}

export async function openPreview(archive:Archive, web=true) {
  const temp = mkdtempDisposableSync(join(tmpdir(),'pc-plugin-'))
  const app = await buildServer({dataDir:temp.path,offline:true}).catch(e=>{temp.remove();throw e})
  async function close() {
    try {await app.close()} finally {temp.remove()}
  }
  const headers = {'x-pc-client':'1'}
  try {
    if (web) {
      for (const file of await assets()) {
        const css = file.path.endsWith('.css')
        app.get(css?'/preview.css':'/preview.js',async (_,reply)=>
          reply.type(css?'text/css':'text/javascript').send(file.text))
      }
      app.get('/',async (_,reply)=>reply.type('text/html').send(`<!doctype html>
        <html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>插件预览 · Senter</title><link rel="stylesheet" href="/preview.css"></head>
        <body><div id="root"></div><script type="module" src="/preview.js"></script></body></html>`))
    }
    const installed=await app.inject({method:'POST',url:API+'/packages/install',payload:archive.zip,
      headers:{...headers,'content-type':'application/zip','x-pc-digest':archive.bundle.digest}})
    if (installed.statusCode!==200) throw new Error('临时安装失败 · '+installed.json().error.message)
    const url=await app.listen({host:'127.0.0.1',port:0})
    async function api(path:string, input?:object) {
      const response = await app.inject({method:input===undefined?'GET':'POST',url:API+path,headers,payload:input})
      if (response.statusCode!==200) throw new Error(path+' · '+response.json().error.message)
      return response.json()
    }
    return {url,close,api}
  } catch (e) {await close();throw e}
}

export async function testPlugin(archive:Archive, dir?:string) {
  const {manifest}=archive.bundle
  const defs=manifest.contributes
  const views=[...(defs.widgets ?? []).map(v=>'widget/'+v.id),...(defs.pages ?? []).map(v=>'page/'+v.id)]
  const {steps=[],widths=[],ui=[]}=await plan(dir)
  for (const task of ui) if (!views.includes(task.view)) throw new Error('用例引用未知视图 '+task.view)
  const checks:string[]=[]
  const server=await openPreview(archive,!!views.length)
  try {
    const invoke=async(kind:string,key:string,input:object)=>{
      const {result}=await server.api('/plugins/'+manifest.id+'/'+kind+'/'+key,input)
      checks.push(kind+'/'+key)
      return result
    }
    for (const [i,step] of steps.entries()) {
      const kind=step.read!==undefined?'resources':'actions'
      const key=step.read ?? step.call!
      const spec=defs[kind]?.find(d=>d.id===key)
      if (!spec || ('risk' in spec && spec.risk!=='write')) throw new Error('测试步骤 '+(i+1)+' 未声明或需要高风险确认 · '+key)
      const result=await invoke(kind,key,step.input ?? {})
      if ('expect' in step && !isDeepStrictEqual(result,step.expect)) throw new Error('测试步骤 '+(i+1)+' 返回值与 expect 不一致 · '+key)
    }
    const skipped:string[]=(defs.imports??[]).map(i=>'imports/'+i.id)
    for (const def of defs.resources ?? []) {
      if (steps.some(s=>s.read===def.id)) continue
      const input=def.example ?? {}
      if (!archive.checks.get('resources/'+def.id)!.input(input)) {skipped.push('resources/'+def.id);continue}
      await invoke('resources',def.id,input)
    }
    for (const def of defs.actions ?? []) if (!steps.some(s=>s.call===def.id)) skipped.push('actions/'+def.id)
    if (defs.search?.length) {
      const result=await server.api('/search',{scope:'content',pluginId:manifest.id,query:'test'})
      for (const issue of result.issues) throw new Error('search/'+issue.source+' · '+issue.message)
      checks.push(...defs.search.map(s=>'search/'+s.id))
    }
    if (defs.commands?.length) {
      const entries=await server.api('/commands')
      for (const cmd of defs.commands) {
        if (!entries.some((c:{pluginId:string;id:string})=>c.pluginId===manifest.id && c.id===cmd.id)) {
          throw new Error('未发现快捷操作 '+cmd.id)
        }
        checks.push('commands/'+cmd.id)
      }
    }
    for (const job of defs.jobs ?? []) if (job.network) skipped.push('jobs/'+job.id)
    const localJobs=defs.jobs?.filter(job=>!job.network) ?? []
    if (localJobs.length) {
      const deadline=Date.now()+15000+localJobs.reduce((ms,j)=>ms+(j.timeoutSeconds??0)*1000,0)
      for (;;) {
        const jobs:JobStatus[]=await server.api('/jobs')
        const failure=jobs.find(job=>job.error)
        if (failure) throw new Error('jobs/'+failure.id+' · '+failure.error)
        if (jobs.length===localJobs.length && jobs.every(job=>job.runs)) {
          checks.push(...jobs.map(j=>'jobs/'+j.id))
          break
        }
        if (Date.now()>=deadline) throw new Error('等待后台任务首次运行超时')
        await wait(50)
      }
    }
    const sizes=[...new Set([240,280,320,360,480,720,...widths])].sort((a,b)=>a-b)
    if (views.length) {
      const { checkViews }=await import('./view-check.ts')
      await checkViews(server.url,views,sizes,ui)
    }
    const diagnostics=await server.api('/plugins/'+manifest.id+'/diagnostics')
    return {passed:true,temporary:true,checks,skipped,views,interactions:ui.length,widths:views.length?sizes:[],diagnostics}
  } finally {await server.close()}
}
