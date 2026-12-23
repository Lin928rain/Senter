import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { fromBufferPromise } from 'yauzl'
import { AppError, ensure, messageOf } from './errors.ts'
import { parseManifest } from './validation.ts'
import { PACKAGE_MIB } from '@pc/protocol'

export const maxPackage = PACKAGE_MIB * 1024 * 1024
export const maxModule = 4 * 1024 * 1024
const types:Record<string,string>={
  png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',avif:'image/avif',
  css:'text/css',mjs:'text/javascript',js:'text/javascript',json:'application/json',txt:'text/plain',
  woff:'font/woff',woff2:'font/woff2',ttf:'font/ttf',wasm:'application/wasm',mp3:'audio/mpeg',ogg:'audio/ogg',wav:'audio/wav'
}
export function assetType(name:string) {
  const ext=name.split('.').pop()!
  ensure(name.length<=180 && name.startsWith('assets/') && name.split('/').every(s=>/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(s))
    && Object.hasOwn(types,ext),'无效插件资源路径或格式')
  return types[ext]
}
export function validateAssets(pack:Bundle) {
  const assets=pack.assets ?? {}
  ensure(Object.keys(assets).length<=256,'插件资源不能超过 256 项')
  let bytes=Buffer.byteLength(pack.frontend)+Buffer.byteLength(pack.backend)
  for (const [name,value] of Object.entries(assets)) {
    assetType(name)
    const data=Buffer.from(value,'base64')
    bytes+=data.length
    ensure(data.length<=8*1024*1024 && data.toString('base64')===value && bytes<=maxPackage,'插件资源过大或格式无效')
  }
  if (pack.manifest.iconAsset) ensure(Object.hasOwn(assets,pack.manifest.iconAsset),'缺少自定义图标')
}
export interface Bundle {
  assets?:Record<string,string>
  digest: string
  manifest: ReturnType<typeof parseManifest>['manifest']
  frontend: string
  backend: string
}

async function readFiles(buffer: Buffer) {
  const zip = await fromBufferPromise(buffer, { strictFileNames: true })
  const files = new Map<string, string>()
  const assets:Record<string,string>={}
  let total=0
  const allowed = ['manifest.json', 'frontend.mjs', 'backend.mjs']
  try {
    ensure(zip.entryCount <= allowed.length+256, '压缩包中包含多余的文件')
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName
      const asset=name.startsWith('assets/')
      if (asset) assetType(name)
      ensure((allowed.includes(name)||asset) && !files.has(name) && !Object.hasOwn(assets,name), '压缩包包含重复或未知的文件 ' + name)
      total+=entry.uncompressedSize
      ensure(total<=maxPackage && entry.uncompressedSize <= (name === 'manifest.json' ? 128 * 1024 : asset?8*1024*1024:maxModule), name + ' 过大')
      const chunks: Buffer[] = []
      const stream = await zip.openReadStreamPromise(entry)
      let size = 0
      for await (const chunk of stream) {
        size += chunk.length
        ensure(size <= entry.uncompressedSize, '文件长度与声明不符')
        chunks.push(chunk)
      }
      const bytes = Buffer.concat(chunks)
      ensure(crc32(bytes) === entry.crc32, name + ' 校验失败')
      if (asset) { assets[name]=bytes.toString('base64'); continue }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      ensure(text.trim().length, name + ' 内容为空')
      files.set(name, text)
    }
    return {files,assets}
  } finally {
    zip.close()
  }
}

// Inspection only reads data and compiles schemas. No plugin entry is executed until installation.
export async function inspect(buffer: Buffer) {
  ensure(Buffer.isBuffer(buffer) && buffer.length <= maxPackage, '请输入不超过 16 MiB 的插件包')
  try {
    const {files,assets} = await readFiles(buffer)
    const raw = files.get('manifest.json')
    ensure(raw, '缺少 manifest.json')
    const { manifest, checks } = parseManifest(JSON.parse(raw))
    const { pages, widgets, resources, actions } = manifest.contributes
    const frontend = files.get('frontend.mjs') ?? ''
    const backend = files.get('backend.mjs') ?? ''
    ensure(frontend || !(pages?.length || widgets?.length), '缺少 frontend.mjs')
    ensure(backend || !(resources?.length || actions?.length || manifest.contributes.search?.length || manifest.contributes.jobs?.length || (manifest.dataVersion ?? 1) > 1), '缺少 backend.mjs')
    const digest = createHash('sha256').update(buffer).digest('hex')
    const bundle:Bundle={manifest,frontend,backend,digest,...(Object.keys(assets).length?{assets}:{})}
    validateAssets(bundle)
    return { bundle, checks }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(400, 'BAD_PACKAGE', '无法解析插件包 ' + messageOf(error))
  }
}
