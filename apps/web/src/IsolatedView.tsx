import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ViewProps } from '@pc/plugin-sdk'
import type { Data, PluginInfo } from '@pc/protocol'
import { messageOf, pluginPath, request, useSystem } from './system'

declare const __PC_FRAME__:string
type Props={plugin:PluginInfo;viewKey:string;title:string;props:ViewProps}
function snapshot({settings,config,result,params,instanceId,searchTarget,files}:ViewProps) {
  const style=getComputedStyle(document.documentElement)
  return {props:{settings,config,result,params,instanceId,searchTarget,files:!!files},
    scheme:style.colorScheme,accent:style.getPropertyValue('--accent')}
}

async function dispatch(p:Props,method:string,args:unknown[]) {
  const {props,plugin:{manifest:m}}=p
  const [key,value,extra]=args
  if (method==='refresh') return props.refresh()
  if (method==='settings' && m.contributes.settings?.length) return props.openSettings()
  if (method==='list' && props.files) return props.files.list(...args as Parameters<typeof props.files.list>)
  if (typeof key!=='string') throw new Error('无效参数')
  if (method==='page') return props.openPage(key,value as Record<string,string>,!!extra)
  if (method==='read' && m.contributes.resources?.some(r=>r.id===key)) return props.read(key,value as Data)
  if (method==='call') return props.call(key,value as Data)
  if (method==='downloadResponse' && props.downloadResponse) return props.downloadResponse(key)
  if (props.files) {
    if (method==='download') return props.files.download(key)
    if (method==='remove') return props.files.remove(key)
    if (method==='upload' && value instanceof Blob) return props.files.upload(key,value)
  }
  throw new Error('未开放的视图接口')
}

export default function IsolatedView(input:Props) {
  const {preferences}=useSystem()
  const frame=useRef<HTMLIFrameElement>(null)
  const latest=useRef(input)
  const port=useRef<MessagePort|undefined>(undefined)
  const [error,setError]=useState('')
  const {plugin,viewKey,title}=input
  const path=pluginPath(plugin.manifest.id)+'/'+plugin.digest+'/frame'
  useLayoutEffect(()=>{
    latest.current=input
    port.current?.postMessage(snapshot(input.props))
  },[input,preferences])
  useEffect(()=>{
    const el=frame.current!
    const nonce=crypto.randomUUID()
    let active=true,used=false,outstanding=0
    const connect=async(event:MessageEvent)=>{
      if (used || event.source!==el.contentWindow || event.origin!=='null' || event.data!==nonce || !event.ports[0]) return
      used=true
      const channel=event.ports[0]
      try {
        const bundle=await request(path)
        if (!active) {channel.close();return}
        port.current=channel
        channel.onmessage=async({data})=>{
          if (!active) return
          if (data?.failed) {setError('隔离视图加载失败，请检查插件入口');return}
          if (!Number.isSafeInteger(data?.id) || !Array.isArray(data.args)) return
          if (outstanding>=16) return channel.postMessage({id:data.id,error:'并发操作过多'})
          outstanding++
          try {
            const result=await dispatch(latest.current,data.method,data.args)
            if (active) channel.postMessage({id:data.id,result})
          } catch(e) {if (active) channel.postMessage({id:data.id,error:messageOf(e)})}
          finally {outstanding--}
        }
        const props=latest.current.props
        channel.postMessage({...snapshot(props),key:viewKey,widget:!!props.instanceId,bundle})
      } catch(e) {if (active) setError(messageOf(e))}
    }
    window.addEventListener('message',connect)
    el.srcdoc=__PC_FRAME__.replaceAll('FRAME_NONCE',nonce)
    return ()=>{
      active=false
      window.removeEventListener('message',connect)
      port.current?.close()
      port.current=undefined
    }
  },[path,viewKey])
  if (error) throw new Error(error)
  return <iframe title={title} ref={frame} sandbox="allow-scripts allow-downloads" referrerPolicy="no-referrer"
    style={{border:0,display:'block',width:'100%',height:'100%',minHeight:0}}/>
}
