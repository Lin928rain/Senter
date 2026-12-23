import { active, type Notification as Notice, type PluginInfo, type Snapshot } from '@pc/protocol'
import { goto, pagePath } from './system'

const key=(plugin:PluginInfo)=>'pc.desktop.'+plugin.manifest.id
export function enabled(plugin:PluginInfo) {
  try {return window.Notification?.permission==='granted' && localStorage.getItem(key(plugin))===plugin.digest}
  catch {return false}
}

export async function setDesktop(plugin:PluginInfo,on:boolean) {
  if (!on) return localStorage.removeItem(key(plugin))
  if (!window.Notification || await Notification.requestPermission()!=='granted') {
    throw new Error('浏览器未允许桌面通知。可在网站权限中检查。')
  }
  localStorage.setItem(key(plugin),plugin.digest)
}

export function destination(state:Snapshot,event:Notice) {
  const plugin=state.plugins.find(p=>p.manifest.id===event.pluginId)
  if (event.page && active(plugin) && plugin.manifest.contributes.pages?.some(p=>p.id===event.page)) {
    return pagePath(event.pluginId,event.page)+(event.ref?'?'+new URLSearchParams({ref:event.ref}):'')
  }
}

export function listening() {
  try {
    return window.Notification?.permission==='granted' && Object.keys(localStorage).some(k=>k.startsWith('pc.desktop.'))
  } catch {return false}
}

export function desktop(state:Snapshot,event:Notice) {
  const plugin=state.plugins.find(p=>p.manifest.id===event.pluginId)
  if (!active(plugin) || !enabled(plugin) || Math.abs(Date.now()-Date.parse(event.createdAt))>60000) return
  const tag='pc.event.'+event.pluginId+'.'+event.id
  const show=()=>{
    const last=key(plugin)+'.last'
    const marker=event.createdAt+'/'+event.id
    if (localStorage.getItem(last)===marker || !enabled(plugin)) return
    const popup=new Notification(plugin.manifest.name+' · '+event.title,{body:event.body,tag})
    popup.onclick=()=>{window.focus();goto(destination(state,event)??'events');popup.close()}
    localStorage.setItem(last,marker)
  }
  // Older browsers can still coalesce duplicate reports by tag.
  if (navigator.locks) void navigator.locks.request(tag,show).catch(()=>{})
  else try {show()} catch { /* The in-app record remains available. */ }
}
