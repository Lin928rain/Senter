import * as React from 'react'
import { CircleAlert } from 'lucide-react'
import { Skeleton } from './components'
import { API, allowedOrigins, MAX_FILE, type Data, type FileInfo, type Instance, type Json, type Page, type PluginInfo, type Widget } from '@pc/protocol'
import type { Frontend, Views, ViewProps } from '@pc/plugin-sdk'
import { assetUrl, goto, messageOf, pagePath, pluginPath, request, useSystem } from './system'

const modules = new Map<string, Promise<Views>>()
const IsolatedView=React.lazy(()=>import('./IsolatedView'))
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

interface Props { query?:string; searchTarget?: ViewProps['searchTarget']; plugin: PluginInfo; definition: Page | Widget; instance?: Instance; refreshId?: number }
const empty = {}
function Content({ plugin, definition, instance, refreshId, searchTarget,query }: Props) {
  const { reload } = useSystem()
  const { manifest, digest, revision, settings } = plugin
  const isolated=!!(manifest.sandbox||plugin.access?.sandbox)
  const config = instance?.config ?? empty
  const configKey = JSON.stringify(config)
  const kind = instance ? 'widgets' : 'pages'
  const path = pluginPath(manifest.id)
  const params=React.useMemo(()=>Object.fromEntries(new URLSearchParams(query)),[query])
  const openPage:ViewProps['openPage']=(id,values,replace)=>{
    if (!manifest.contributes.pages?.some(p=>p.id===id)) throw new Error('未注册的页面')
    const encoded=new URLSearchParams(values).toString()
    if (encoded.length>4096) throw new Error('页面参数过长')
    const next=pagePath(manifest.id,id)+(encoded?'?'+encoded:'')
    if (replace) location.replace('#/'+next)
    else goto(next)
  }
  const asset=React.useCallback((name:string)=>assetUrl(manifest.id,digest,name),[manifest.id,digest])
  const canUseFiles=manifest.permissions.includes('files')
  const files=React.useMemo<ViewProps['files']>(()=>{
    if (!canUseFiles) return
    const header={'x-pc-digest':digest}
    const url=(name:string)=>path+'/files?path='+encodeURIComponent(name)
    return {
      pickDirectory(mode='read') {
        const browser=window as Window & {showDirectoryPicker?:(o:{mode:string})=>Promise<FileSystemDirectoryHandle>}
        if (!browser.showDirectoryPicker) throw new Error('此浏览器不支持目录授权，请使用文件选择器')
        return browser.showDirectoryPicker({mode})
      },
      list:(prefix,limit,offset)=>request<FileInfo[]>(path+'/files/list','POST',{prefix,limit,offset},header),
      async upload(name,file,signal) {
        if (file.size>MAX_FILE) throw new Error('文件超过 16 MiB')
        const info=await request<FileInfo>(url(name),'PUT',file,{...header,'content-type':'application/octet-stream'},signal)
        await reload()
        return info
      },
      download:(name,signal)=>request<Blob>(url(name),'GET',undefined,header,signal),
      async remove(name) {
        if (!window.confirm('永久删除插件文件「'+name+'」？')) throw new Error('已取消删除')
        await request(url(name),'DELETE',undefined,{...header,'x-pc-confirm':'destructive'})
        await reload()
      }
    }
  },[path,digest,canUseFiles,reload])
  const [version, refresh] = React.useReducer(n => n + 1, 0)
  const [error, setError] = React.useState('')
  const [view, setView] = React.useState<{ Component?: React.ComponentType<ViewProps>; result: Json }>()

  const read = React.useCallback(async (key: string, input: Data = {}) => {
    const reply = await request<{ result: Json }>(path + '/resources/' + encodeURIComponent(key), 'POST', input,{'x-pc-digest':digest})
    return reply.result
  }, [path,digest])
  const call = React.useCallback(async (key: string, input: Data = {}) => {
    const action = manifest.contributes.actions?.find(item => item.id === key)
    if (!action) throw new Error('未注册的操作')
    const headers: Record<string, string> = {'x-pc-digest':digest}
    if (action.risk !== 'write') {
      const scope=action.risk==='external' && manifest.network?'\n可访问地址\n'+allowedOrigins(plugin).join('\n'):''
      if (!window.confirm('确认执行「' + action.title + '」？\n' + action.description+scope)) throw new Error('已取消操作')
      headers['x-pc-confirm'] = action.risk
    }
    const reply = await request<{ result: Json }>(path + '/actions/' + key, 'POST', input, headers)
    await reload()
    return reply.result
  }, [path, manifest, reload, digest, plugin])

  React.useEffect(() => {
    let current = true
    setError('')
    const data = definition.resource ? read(definition.resource, JSON.parse(configKey)) : Promise.resolve(null)
    Promise.all([isolated?undefined:loadUI(plugin), data]).then(([ui, result]) => {
      const Component = ui?.[kind]?.[definition.id]
      if (!isolated && !Component) throw new Error('插件缺少视图 ' + definition.id)
      if (current) setView({ Component, result })
    }).catch(error => { if (current) setError(messageOf(error)) })
    return () => { current = false }
  }, [kind, path, digest, definition.id, definition.resource, configKey, read, revision, version, refreshId])

  if (error) return <Problem message={error} retry={refresh}/>
  if (!view) return <Skeleton/>
  const props:ViewProps={assetUrl:asset,files,searchTarget,settings,config,result:view.result,read,call,
    instanceId:instance?.id,refresh,params,openPage,openSettings:()=>goto('settings/plugin/'+manifest.id)}
  if (isolated) return <React.Suspense fallback={<Skeleton/>}>
    <IsolatedView plugin={plugin} viewKey={definition.id} title={definition.title} props={props}/>
  </React.Suspense>
  const Component=view.Component!
  return <Component {...props}/>
}

export function PluginView(props: Props) {
  return <Boundary key={props.plugin.digest + '/' + props.definition.id+'/'+!!(props.plugin.manifest.sandbox||props.plugin.access?.sandbox)}><Content {...props}/></Boundary>
}
