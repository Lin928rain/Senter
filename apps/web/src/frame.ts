import * as React from 'react'
import { createRoot } from 'react-dom/client'
import type { Frontend, ViewProps } from '@pc/plugin-sdk'

const {port1,port2}=new MessageChannel()
const pending=new Map<number,{resolve:(result:any)=>void;reject:(err:Error)=>void}>()
let next=0
function rpc(method:string,...args:unknown[]):Promise<any> {
  return new Promise((resolve,reject)=>{
    if (pending.size>=16) throw new Error('并发操作过多')
    const id=++next
    port1.postMessage({id,method,args})
    pending.set(id,{resolve,reject})
  })
}
const fail=()=>port1.postMessage({failed:true})
const root=createRoot(document.getElementById('root')!,{onUncaughtError:fail})
const assets=new Map<string,string>()
const api:Pick<ViewProps,'read'|'call'|'refresh'|'openSettings'|'openPage'|'assetUrl'|'downloadResponse'>={
  read:(key,input)=>rpc('read',key,input),
  call:(key,input)=>rpc('call',key,input),
  downloadResponse:token=>rpc('downloadResponse',token),
  refresh:()=>void rpc('refresh').catch(fail),
  openSettings:()=>void rpc('settings').catch(fail),
  openPage:(id,params,replace)=>void rpc('page',id,params,replace).catch(fail),
  assetUrl:name=>{
    const url=assets.get(name)
    if (!url) throw new Error('静态资源不存在')
    return url
  }
}
const files:NonNullable<ViewProps['files']>={
  pickDirectory:async()=>{throw new Error('隔离视图不支持本机目录授权')},
  upload:(name,blob)=>rpc('upload',name,blob),
  download:name=>rpc('download',name),
  list:(...args)=>rpc('list',...args),
  remove:name=>rpc('remove',name)
}
let view:React.ComponentType<ViewProps>|undefined
let current:ViewProps
function render() {
  if (view) root.render(React.createElement(view,{...current,...api,files:current.files?files:undefined}))
}
port1.onmessage=async({data})=>{
  if (data.id) {
    const call=pending.get(data.id)
    pending.delete(data.id)
    if (data.error) call?.reject(new Error(data.error))
    else call?.resolve(data.result)
    return
  }
  current=data.props
  document.documentElement.style.colorScheme=data.scheme
  document.documentElement.style.setProperty('--accent',data.accent)
  if (data.bundle) {
    try {
      for (const [name,item] of Object.entries(data.bundle.assets) as [string,{mime:string;value:string}][]) {
        const bytes=Uint8Array.from(atob(item.value),c=>c.charCodeAt(0))
        assets.set(name,URL.createObjectURL(new Blob([bytes],{type:item.mime})))
      }
      const url=URL.createObjectURL(new Blob([data.bundle.source],{type:'text/javascript'}))
      const {default:create}:{default:Frontend}=await import(url)
      const views=create(React)
      view=(data.widget?views.widgets:views.pages)?.[data.key]
      if (!view) return fail()
    } catch {return fail()}
  }
  render()
}
parent.postMessage(document.currentScript!.nonce,'*',[port2])
