import type { Backend, Data } from '@pc/plugin-sdk'

const entries = (data: Data) => Array.isArray(data.entries) ? data.entries : []

export const resources: Backend['resources'] = {
  recent({short}, {data}) {
    return entries(data).slice(0,short ? 3 : 10)
  }
}

export const actions: Backend['actions'] = {
  log({title,minutes}, {data,emit}) {
    const entry = {title:String(title).trim(),minutes}
    data.entries = [entry,...entries(data)]
    emit({type:'logged',title:entry.title.slice(0,200),body:String(minutes)+' 分钟'})
    return entry
  }
}
