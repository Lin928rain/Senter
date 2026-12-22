import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { buildServer } from './app.ts'

const dev = process.argv.includes('--dev')
const port = Number(process.env.PC_PORT || '4317')
if (!(Number.isInteger(port) && port > 0 && port < 65535)) throw new Error('PC_PORT 应为 1 到 65534 的整数')
const root = resolve(import.meta.dirname, '../..')
const dataDir = resolve(process.env.PC_DATA_DIR || resolve(root, '.data'))
if (!dev && !existsSync(resolve(root, 'apps/web/dist/index.html'))) throw new Error('请先运行 pnpm build')
const app = await buildServer({ dataDir, web: !dev, logger: process.env.PC_LOG === '1' })
let vite: import('vite').ViteDevServer | undefined

async function close() {
  await vite?.close()
  await app.close()
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
try {
  const address = await app.listen({ port, host: '127.0.0.1' })
  console.log('Senter  ' + address + (dev ? '/api/v1' : ''))
  console.log('数据目录  ' + dataDir)
  if (dev) {
    const { createServer } = await import('vite')
    vite = await createServer({ root: resolve(root, 'apps/web'), server: {
      host: '127.0.0.1', port: port + 1, strictPort: true,
      proxy: { '/api': { target: address } },
      fs: { allow: ['apps/web', 'packages', 'node_modules'].map(dir => resolve(root, dir)) }
    } })
    await vite.listen()
    console.log('开发页面  http://127.0.0.1:' + (port + 1))
  }
} catch (error) {
  await close()
  throw error
}
