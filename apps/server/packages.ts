import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { fromBufferPromise } from 'yauzl'
import { AppError, ensure, messageOf } from './errors.ts'
import { parseManifest } from './validation.ts'

export const maxPackage = 4 * 1024 * 1024
export interface Bundle {
  digest: string
  manifest: ReturnType<typeof parseManifest>['manifest']
  frontend: string
  backend: string
}

async function readFiles(buffer: Buffer) {
  const zip = await fromBufferPromise(buffer, { strictFileNames: true })
  const files = new Map<string, string>()
  const allowed = ['manifest.json', 'frontend.mjs', 'backend.mjs']
  try {
    ensure(zip.entryCount <= allowed.length, '压缩包中包含多余的文件')
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName
      ensure(allowed.includes(name) && !files.has(name), '压缩包包含重复或未知的文件 ' + name)
      ensure(entry.uncompressedSize <= (name === 'manifest.json' ? 128 * 1024 : maxPackage), name + ' 过大')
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
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      ensure(text.trim().length, name + ' 内容为空')
      files.set(name, text)
    }
    return files
  } finally {
    zip.close()
  }
}

// Inspection only reads data and compiles schemas. No plugin entry is executed until installation.
export async function inspect(buffer: Buffer) {
  ensure(Buffer.isBuffer(buffer) && buffer.length <= maxPackage, '请输入不超过 4 MiB 的插件包')
  try {
    const files = await readFiles(buffer)
    const raw = files.get('manifest.json')
    ensure(raw, '缺少 manifest.json')
    const { manifest, checks } = parseManifest(JSON.parse(raw))
    const { pages, widgets, resources, actions } = manifest.contributes
    const frontend = files.get('frontend.mjs') ?? ''
    const backend = files.get('backend.mjs') ?? ''
    ensure(frontend || !(pages?.length || widgets?.length), '缺少 frontend.mjs')
    ensure(backend || !(resources?.length || actions?.length || manifest.contributes.search?.length || manifest.contributes.jobs?.length || (manifest.dataVersion ?? 1) > 1), '缺少 backend.mjs')
    const digest = createHash('sha256').update(buffer).digest('hex')
    return { bundle: { manifest, frontend, backend, digest }, checks }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(400, 'BAD_PACKAGE', '无法解析插件包 ' + messageOf(error))
  }
}
