// Loaded as source inside QuickJS only. No Node globals or worker messaging.
import * as plugin from 'pc:backend'

export function validate(text) {
  const { contributes, dataVersion } = JSON.parse(text)
  for (const kind of ['resources', 'actions', 'jobs', 'search']) {
    for (const { id } of contributes[kind] ?? []) {
      if (!Object.hasOwn(plugin[kind] ?? {}, id) || typeof plugin[kind][id] !== 'function') {
        throw new Error('未实现 ' + kind + '/' + id)
      }
    }
  }
  if (dataVersion > 1 && typeof plugin.migrate !== 'function') throw new Error('数据版本大于 1 时必须导出 migrate')
}

export async function invoke(text, send) {
  const { kind, key, input, context={}, network, files, database, progress, reminders:canRemind, services } = JSON.parse(text)
  const events = []
  const reminders=[]
  if (canRemind) {
    function stage(change) {
      if (reminders.length>=32) throw new Error('单次最多修改 32 个提醒')
      reminders.push(structuredClone(change))
    }
    context.remind=(id,at,event)=>stage({id,at,event})
    context.cancelReminder=id=>stage({id,at:null})
  }
  if (send) {
    const exchange = async payload => {
      const raw = await new Promise(resolve => send(JSON.stringify(payload),resolve))
      const reply = JSON.parse(raw)
      if (reply.error) throw Object.assign(new Error(reply.error),{code:reply.error})
      return reply.result
    }
    if (network) {
      const openChannel = open => async request => {
        const {id:channel,status}=await exchange({open,request})
        let closed=false
        return {
          status,
          async read(timeoutMs){
            if (closed) return null
            try {
              const value=await exchange({channel,op:'read',timeoutMs})
              if (value===null) closed=true
              return value
            } catch(error) {
              if (error.code!=='NETWORK_INPUT') closed=true
              throw error
            }
          },
          async close(){
            if (closed) return
            closed=true
            await exchange({channel,op:'close'})
          },
          ...(open==='socket'?{send:text=>exchange({channel,op:'send',text})}:{})
        }
      }
      context.network = {
        request:request=>exchange({request}), clearSession:clearSession=>exchange({clearSession}),
        stream:openChannel('stream'),events:openChannel('events'),socket:openChannel('socket')
      }
    }
    if (progress) context.progress=percent=>exchange({area:'progress',percent})
    if (services) context.services={
      call:(id,input={})=>exchange({area:'services',op:'call',id,input}),
      readFile:(id,options={})=>exchange({area:'services',op:'readFile',id,options})
    }
    if (files) context.files = {
      list:(prefix,limit,offset)=>exchange({area:'files',op:'query',options:{prefix,limit,offset}}),
      read:(key,options)=>exchange({area:'files',op:'get',key,options}),
      write:(key,value,encoding)=>exchange({area:'files',op:'put',key,value,options:{encoding}}),
      remove:key=>exchange({area:'files',op:'remove',key})
    }
    if (database) context.db = {
      get:(collection,key)=>exchange({area:'db',op:'get',collection,key}),
      query:(collection,options)=>exchange({area:'db',op:'query',collection,options}),
      put:(collection,key,value,options)=>exchange({area:'db',op:'put',collection,key,value,options}).then(()=>undefined),
      remove:(collection,key)=>exchange({area:'db',op:'remove',collection,key})
    }
  }
  if (kind === 'migrate') return JSON.stringify({ output: JSON.stringify(await plugin.migrate(input,context)) })
  if (kind === 'actions') context.emit = event => {
    if (events.length >= 32) throw new Error('一次操作最多发布 32 个事件')
    events.push(structuredClone(event))
  }
  const result = await plugin[kind][key](input,context)
  return JSON.stringify({
    output: JSON.stringify(result),
    reminders:reminders.length?JSON.stringify(reminders):undefined,
    data: kind === 'actions' || kind === 'jobs' ? JSON.stringify(context.data) : undefined,
    emitted: events.length ? JSON.stringify(events) : undefined
  })
}
