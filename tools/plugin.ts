import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseManifest } from '../apps/server/validation.ts'
import { plan } from './plugin-plan.ts'
import { bundle, pack } from './bundle.ts'

const root = resolve(import.meta.dirname,'..')

async function create(id:string, directory:string, args:string[]) {
  let template = 'full', name:string|undefined
  for (let i=0;i<args.length;i+=2) {
    if (!args[i+1]) throw new Error('需要为 '+args[i]+' 指定值')
    if (args[i]==='--template') template=args[i+1]
    else if (args[i]==='--name') name=args[i+1]
    else throw new Error('未知选项 '+args[i])
  }
  if (!['full','headless'].includes(template)) throw new Error('模板仅支持 full、headless')
  const dir=resolve(directory)
  const source=join(root,'templates',template)
  const manifest = JSON.parse(await readFile(join(source,'manifest.json'),'utf8'))
  manifest.id=id
  if (name) {
    manifest.name=name
    if (manifest.contributes.pages) manifest.contributes.pages[0].title=name
  }
  parseManifest(manifest)
  if (existsSync(dir) && (await readdir(dir)).length) throw new Error('目标目录非空，已取消创建')
  await mkdir(dir,{recursive:true})
  const write = (file:string,text:string)=>writeFile(join(dir,file),text,{flag:'wx'})
  const files = ['manifest.json','backend.ts']
  if (template==='full') files.push('frontend.tsx','plugin.test.json')
  for (const file of files) {
    const text = file==='manifest.json' ? JSON.stringify(manifest,null,2)+'\n' :
      (await readFile(join(source,file),'utf8')).replaceAll('pc-reading','pc-'+id.replaceAll('.','_'))
    await write(file,text)
  }
  await write('package.json',JSON.stringify({
    name:'@local/'+id, private:true, version:manifest.version, type:'module', devDependencies:{'@pc/plugin-sdk':'workspace:*'}
  },null,2)+'\n')
  return {id,template,dir,files:[...files,'package.json']}
}

async function typecheck(dir:string) {
  const ts = await import('typescript')
  const entries = ['backend.ts','frontend.tsx'].map(f=>join(dir,f)).filter(f=>existsSync(f))
  if (!entries.length) return
  const config = ts.readConfigFile(join(root,'tsconfig.json'),ts.sys.readFile)
  const {options} = ts.parseJsonConfigFileContent(config.config,ts.sys,root)
  const program = ts.createProgram(entries,{...options,jsx:ts.JsxEmit.React,
    typeRoots:[join(root,'node_modules/@types')]})
  const errors = ts.getPreEmitDiagnostics(program)
  if (errors.length) throw new Error(ts.formatDiagnostics(errors.slice(0,20),{
    getCanonicalFileName:x=>x,getCurrentDirectory:()=>root,getNewLine:()=>'\n'
  }))
}

export async function pluginCommand(args:string[]) {
  const [command,source,extra,...options]=args
  if (!source || source.startsWith('--')) throw new Error('请提供插件路径，创建插件用 plugin new <插件ID> <目录>')
  if (command==='new') {
    if (!extra || extra.startsWith('--')) throw new Error('用法：plugin new <插件ID> <目录> [--template full|headless] [--name 名称]')
    return create(source,extra,options)
  }
  if (!['check','pack','preview','test'].includes(command) || options.length || (extra && command!=='pack')) {
    throw new Error('用法：plugin check|test|preview <目录或ZIP>，plugin pack <目录> [输出.zip]')
  }
  const path = resolve(source)
  const dir = (await stat(path)).isDirectory() ? path : undefined
  if (dir) { await plan(dir); await typecheck(dir) }
  if (command==='pack') return pack(path,extra)
  const archive = await bundle(path)
  const {manifest,digest}=archive.bundle
  const result = {id:manifest.id,version:manifest.version,digest,bytes:archive.zip.length,typechecked:!!dir,
    assets:Object.keys(archive.bundle.assets ?? {})}
  if (command==='check') return {...result,permissions:manifest.permissions,valid:true,sandbox:!!manifest.sandbox,
    services:manifest.contributes.services??[],imports:manifest.contributes.imports??[]}
  const { openPreview, testPlugin } = await import('./plugin-runner.ts')
  if (command==='test') return {...result,...await testPlugin(archive,dir)}
  const server = await openPreview(archive)
  const stop = async ()=>{ await server.close() }
  process.once('SIGTERM',stop)
  process.once('SIGINT',stop)
  return {...result,url:server.url,port:new URL(server.url).port,temporary:true}
}
