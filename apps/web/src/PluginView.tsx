import * as React from 'react'
import { CircleAlert } from 'lucide-react'
import { Skeleton } from './components'
import { API, type Data, type Instance, type Json, type Page, type PluginInfo, type Widget } from '@pc/protocol'
import type { Frontend, Views, ViewProps } from '@pc/plugin-sdk'
import { goto, messageOf, pagePath, pluginPath, request, useSystem } from './system'

const modules = new Map<string, Promise<Views>>()
function loadUI(plugin: PluginInfo) {
  const url = API + pluginPath(plugin.manifest.id) + '/' + plugin.digest + '/frontend.mjs'
  if (!modules.has(url)) {
    modules.set(url, import(/* @vite-ignore */ url).then(({ default: create }: { default: Frontend }) => create(React))
      .catch(error => { modules.delete(url); throw error }))
  }
  return modules.get(url)!
}

function Problem({ message, retry }: { message: string; retry: () => void }) {
  return <div className="problem"><CircleAlert size={18}/><span>{message}</span><button className="link" onClick={retry}>重试</button></div>
}
class Boundary extends React.Component<{ children: React.ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    return this.state.error ? <Problem message={messageOf(this.state.error)} retry={() => this.setState({ error: undefined })}/> : this.props.children
  }
}

interface Props { searchTarget?: ViewProps['searchTarget']; plugin: PluginInfo; definition: Page | Widget; instance?: Instance; refreshId?: number }
const empty = {}
function Content({ plugin, definition, instance, refreshId, searchTarget }: Props) {
  const { reload } = useSystem()
  const { manifest, digest, revision, settings } = plugin
  const config = instance?.config ?? empty
  const configKey = JSON.stringify(config)
  const kind = instance ? 'widgets' : 'pages'
  const path = pluginPath(manifest.id)
  const [version, refresh] = React.useReducer(n => n + 1, 0)
  const [error, setError] = React.useState('')
  const [view, setView] = React.useState<{ Component: React.ComponentType<ViewProps>; result: Json }>()

  const read = React.useCallback(async (key: string, input: Data = {}) => {
    const reply = await request<{ result: Json }>(path + '/resources/' + encodeURIComponent(key), 'POST', input)
    return reply.result
  }, [path])
  const call = React.useCallback(async (key: string, input: Data = {}) => {
    const action = manifest.contributes.actions?.find(item => item.id === key)
    if (!action) throw new Error('未注册的操作')
    const headers: Record<string, string> = {}
    if (action.risk !== 'write') {
      if (!window.confirm('确认执行「' + action.title + '」？\n' + action.description)) throw new Error('已取消操作')
      headers['x-pc-confirm'] = action.risk
    }
    const reply = await request<{ result: Json }>(path + '/actions/' + key, 'POST', input, headers)
    await reload()
    return reply.result
  }, [path, manifest, reload])

  React.useEffect(() => {
    let current = true
    setError('')
    const data = definition.resource ? read(definition.resource, JSON.parse(configKey)) : Promise.resolve(null)
    Promise.all([loadUI(plugin), data]).then(([ui, result]) => {
      const Component = ui[kind]?.[definition.id]
      if (!Component) throw new Error('插件缺少视图 ' + definition.id)
      if (current) setView({ Component, result })
    }).catch(error => { if (current) setError(messageOf(error)) })
    return () => { current = false }
  }, [kind, path, digest, definition.id, definition.resource, configKey, read, revision, version, refreshId])

  if (error) return <Problem message={error} retry={refresh}/>
  if (!view) return <Skeleton/>
  return <view.Component searchTarget={searchTarget} settings={settings} config={config} result={view.result} read={read} call={call}
    instanceId={instance?.id} refresh={refresh} openPage={id => goto(pagePath(manifest.id, id))}
    openSettings={() => goto('settings/plugin/' + manifest.id)}/>
}

export function PluginView(props: Props) {
  return <Boundary key={props.plugin.digest + '/' + props.definition.id}><Content {...props}/></Boundary>
}
