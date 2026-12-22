import { createContext, useContext } from 'react'
import { API } from '@pc/protocol'
import type { Snapshot } from '@pc/protocol'
import type { Preferences } from './theme'

export async function request<T>(path: string, method = 'GET', data?: unknown, extra: Record<string, string> = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-pc-client': '1', ...extra }
  if (data !== undefined) headers['content-type'] ??= data instanceof Blob ? 'application/zip' : 'application/json'
  const reply = await fetch(API + path, {
    method, headers, body: data instanceof Blob ? data : JSON.stringify(data), signal: AbortSignal.timeout(path.startsWith('/backup') ? 120_000 : 30_000)
  })
  if (reply.ok && /^application\/(zip|octet-stream)/.test(reply.headers.get('content-type') ?? '')) return await reply.blob() as T
  const result = await reply.json()
  if (!reply.ok) throw new Error(result.error?.message ?? '请求未完成')
  return result
}

export type { Preferences } from './theme'
export interface System {
  openSearch?: () => void
  state: Snapshot
  reload: () => Promise<void>
  mutate: (path: string, method: string, data?: unknown, extra?: Record<string, string>) => Promise<void>
  notify: (text: string, error?: boolean) => void
  preferences: Preferences
  updatePreferences: (options: Partial<Preferences>) => void
}

export const SystemContext = createContext<System | null>(null)
export function useSystem() { return useContext(SystemContext)! }

export function messageOf(error: unknown) {
  return error instanceof Error && error.message !== 'Failed to fetch' ? error.message : '无法连接本地服务，请检查服务是否已启动'
}
export function goto(path: string) { location.hash = '/' + path }
export const pluginPath = (id: string) => '/plugins/' + id
export const pagePath = (id: string, page: string) => 'p/' + id + '/' + page
