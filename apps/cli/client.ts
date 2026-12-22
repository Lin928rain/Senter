import { API } from '../../packages/protocol/index.ts'

// CLI and MCP share the same loopback-only transport. Callers supply fixed paths.
export async function request(path: string, method = 'GET', body?: string | Buffer, extra: Record<string, string> = {}) {
  const port = Number(process.env.PC_PORT || '4317')
  if (!Number.isInteger(port) || port<1 || port>65535) throw new Error('无效的 PC_PORT')
  const headers: Record<string, string> = { 'x-pc-client': '1', 'x-pc-agent': '1', ...extra }
  if (body !== undefined) headers['content-type'] ??= typeof body === 'string' ? 'application/json' : 'application/zip'
  const response = await fetch('http://127.0.0.1:' + port + API + path, {
    method, headers, body: typeof body === 'string' ? body : body && new Uint8Array(body),
    signal: AbortSignal.timeout(path.startsWith('/backup') ? 120_000 : 30_000), redirect: 'error'
  })
  if (response.ok && response.headers.get('content-type')?.startsWith('application/octet-stream')) return Buffer.from(await response.arrayBuffer())
  const value = await response.json()
  if (!response.ok) throw Object.assign(new Error(value.error?.code + ' · ' + (value.error?.message || response.statusText)),
    {code:value.error?.code,status:response.status})
  return value
}
