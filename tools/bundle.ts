import { build } from 'esbuild'
import { zipSync } from 'fflate'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { inspect } from '../apps/server/packages.ts'

import { parseManifest } from '../apps/server/validation.ts'

export async function bundle(source:string) {
  const dir = resolve(source)
  if ((await stat(dir)).isFile()) {
    const zip = await readFile(dir)
    return {zip, ...await inspect(zip)}
  }
  const files: Record<string, Uint8Array> = { 'manifest.json': await readFile(join(dir, 'manifest.json')) }
  const {manifest}=parseManifest(JSON.parse(Buffer.from(files['manifest.json']).toString('utf8')))
  for (const entry of ['frontend.tsx', 'backend.ts']) {
    const entryPoint = join(dir, entry)
    if (!existsSync(entryPoint)) continue
    const result = await build({
      entryPoints: [entryPoint], write: false, bundle: true, format: 'esm', logLevel:'silent',
      platform: entry === 'frontend.tsx' ? 'browser' : 'node', target: 'es2022',
      jsx: 'transform', jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment',
      tsconfigRaw: { compilerOptions: { jsx: 'react' } }, metafile:true
    })
    if (result.outputFiles.length !== 1) throw new Error(entry+' 需将样式与资源内联到同一模块')
    if (entry==='backend.ts') {
      for (const input of Object.values(result.metafile.inputs)) for (const item of input.imports) {
        if (!item.external) continue
        if (item.path==='node:crypto' && item.kind==='import-statement') continue
        if (item.path==='node:os' && item.kind==='import-statement' && manifest.permissions.includes('system')) continue
        throw new Error('后端不支持导入 '+item.path+'。仅允许 node:crypto 的 randomUUID 及声明 system 后的 node:os 指标。')
      }
    }
    if (entry==='frontend.tsx' && Object.keys(result.metafile.inputs).some(path=>/node_modules\/(react|react-dom)\//.test(path))) {
      throw new Error('前端不能重复打包 React，请使用工厂传入的 React')
    }
    files[entry.split('.')[0] + '.mjs'] = result.outputFiles[0].contents
  }
  const zip = Buffer.from(zipSync(files, { mtime: new Date(2020, 0, 1) }))
  return {zip, ...await inspect(zip)}
}

export async function pack(source:string, output?:string) {
  const dir = resolve(source)
  if (!(await stat(dir)).isDirectory()) throw new Error('打包需要插件源码目录')
  const {zip,bundle: {manifest,digest}} = await bundle(dir)
  const target = output ? resolve(output) : join(dir,'dist',basename(dir)+'.zip')
  if (!target.toLowerCase().endsWith('.zip')) throw new Error('输出路径须以 .zip 结尾')
  await mkdir(dirname(target),{recursive:true})
  await writeFile(target,zip)
  return {id:manifest.id,name:manifest.name,version:manifest.version,digest,path:target,bytes:zip.length}
}
