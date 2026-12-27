import { createContext, useContext } from 'react'
import { API, type Action } from '@pc/protocol'
import type { Snapshot } from '@pc/protocol'
import type { Preferences } from './theme'

export const networkNotice='可访问公网、本机和局域网，包括未列出的地址。'
// Permissions are granted at installation. Only irreversible changes need a second click.
export function actionHeaders(action:Action,digest:string) {
  if(action.risk==='destructive' && !window.confirm('确认执行「'+action.title+'」？\n'+action.description))return null
  return {'x-pc-digest':digest,'x-pc-confirm':action.risk}
}

export async function request<T>(path: string, method = 'GET', data?: unknown, extra: Record<string, string> = {}, signal?:AbortSignal): Promise<T> {
  const headers: Record<string, string> = { 'x-pc-client': '1', ...extra }
  if (data !== undefined) headers['content-type'] ??= data instanceof Blob ? 'application/zip' : 'application/json'
  const reply = await fetch(API + path, {
    method, headers, body: data instanceof Blob ? data : JSON.stringify(data),
    // A transferred download is governed by socket inactivity, not a total wall-clock timeout.
    signal: path.endsWith('/network/download') ? signal :
      AbortSignal.any([AbortSignal.timeout(path.startsWith('/backup') ? 120_000 : 70_000),...(signal?[signal]:[])])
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
export function assetUrl(id:string,digest:string,path:string) {
  if (!path.startsWith('assets/') || !path.split('/').every(n=>/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(n))) throw new Error('资源路径无效')
  return API+pluginPath(id)+'/'+digest+'/'+path
}
export const pagePath = (id: string, page: string) => 'p/' + id + '/' + page
