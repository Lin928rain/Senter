import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { ensure } from './errors.ts'
import { inspect, maxPackage } from './packages.ts'

const exampleFile = resolve(import.meta.dirname, '../../dist/example.zip')

// The listing and archive are derived from the same bytes. Inspection never runs plugin code.
async function readExample(file: string) {
  const bytes = await readFile(file)
  const { bundle: { manifest, digest } } = await inspect(bytes)
  const { id, name, description, icon, version } = manifest
  return { bytes, digest, preview: { id, name, description, icon, version } }
}

// A long-running dev server can see repacks without repeatedly unzipping the same file.
export function exampleSource(file = exampleFile) {
  let cached: { key: string; value: ReturnType<typeof readExample> } | undefined
  return async () => {
    const info = await stat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (!info) { cached = undefined; return }
    ensure(info.isFile() && info.size <= maxPackage, '示例必须是一个不超过 16 MiB 的 ZIP 文件')
    const key = [info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/')
    if (cached?.key !== key) cached = { key, value: readExample(file) }
    return cached.value
  }
}
