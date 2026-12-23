import type { IncomingMessage } from 'node:http'
import WebSocket from 'ws'
import type { ServerEvent } from '../../packages/plugin-sdk/index.ts'

export class Failure extends Error {}
export function requireValue(test:unknown, code='NETWORK_INPUT'):asserts test {
  if (!test) throw new Failure(code)
}

const totalLimit=16*1024*1024
const messageLimit=256*1024
export interface Channel {
  status:number
  read():Promise<string|ServerEvent|null>
  send?(text:string):Promise<void>
  close():void
}

// Keep a possible credential prefix private until the next chunk disambiguates it.
async function* chunks(res:IncomingMessage,secrets:Set<string>) {
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let pending='',total=0
  for await (const buf of res) {
    total+=buf.length
    requireValue(total<=totalLimit,'NETWORK_SIZE')
    pending+=decoder.decode(buf,{stream:true})
    let keep=0
    for (const secret of secrets) {
      requireValue(!pending.includes(secret),'NETWORK_SENSITIVE')
      for (let n=Math.min(pending.length,secret.length-1);n>keep;n--) {
        if (pending.endsWith(secret.slice(0,n))) {keep=n;break}
      }
    }
    const cut=pending.length-keep
    if (cut) yield pending.slice(0,cut)
    pending=pending.slice(cut)
  }
  decoder.decode()
  if (pending) yield pending
}

async function* events(source:AsyncIterable<string>) {
  let text='',id='',event='',data='',cr=false
  for await (let chunk of source) {
    if (cr && chunk.startsWith('\n')) chunk=chunk.slice(1)
    cr=chunk.endsWith('\r')
    const lines=(text+chunk).split(/\r\n|[\r\n]/)
    text=lines.pop()!
    requireValue(text.length<=messageLimit,'NETWORK_SIZE')
    for (const line of lines) {
      if (!line) {
        if (data) yield {event:event||'message',id,data:data.slice(0,-1)}
        data=event=''
        continue
      }
      const i=line.indexOf(':')
      const field=i<0?line:line.slice(0,i)
      const value=i<0?'':line.slice(i+1).replace(/^ /,'')
      if (field==='data') data+=value+'\n'
      if (field==='event') event=value
      if (field==='id' && !value.includes('\0')) id=value
      requireValue(data.length+event.length+id.length<=messageLimit,'NETWORK_SIZE')
    }
  }
}

export function stream(res:IncomingMessage,sse:boolean,secrets:Set<string>):Channel {
  if (sse && (res.statusCode!==200 || !/^text\/event-stream(?:;|$)/i.test(res.headers['content-type']??''))) {
    res.destroy()
    throw new Failure('NETWORK_PROTOCOL')
  }
  const source=chunks(res,secrets)
  const input=sse?events(source):source
  return {
    status:res.statusCode!,
    async read(){const item=await input.next();return item.done?null:item.value},
    close(){res.destroy()}
  }
}

export async function socket(url:URL,headers:Record<string,string>,signal:AbortSignal,secrets:Set<string>,
  {address,family}:{address:string;family:number}):Promise<Channel> {
  const options={
    headers,family,followRedirects:false,perMessageDeflate:false,maxPayload:messageLimit,
    rejectUnauthorized:true,lookup:(_:string,__:unknown,cb:(err:null,ip:string,family:number)=>void)=>cb(null,address,family)
  }
  const ws=new WebSocket(url,options)
  const queue:string[]=[]
  let wake:(()=>void)|undefined
  let ended=false,error:Error|undefined,total=0
  const close=()=>{if (ws.readyState!==WebSocket.CLOSED) ws.terminate()}
  const end=(err?:Error)=>{ ended=true;error??=err;wake?.() }
  signal.addEventListener('abort',close,{once:true})
  ws.on('message',(buf:Buffer,binary)=>{
    try {
      total+=buf.length
      requireValue(!binary,'NETWORK_PROTOCOL')
      requireValue(total<=totalLimit && queue.length<32,'NETWORK_SIZE')
      const text=buf.toString()
      for (const secret of secrets) requireValue(!text.includes(secret),'NETWORK_SENSITIVE')
      queue.push(text)
      if (queue.length>=4) ws.pause()
      wake?.()
    } catch(e) {end(e as Error);close()}
  })
  ws.on('error',end)
  ws.on('close',code=>{
    signal.removeEventListener('abort',close)
    end(code===1000 || code===1005?undefined:new Failure('NETWORK_CLOSED'))
  })
  await new Promise<void>((resolve,reject)=>{
    ws.once('open',resolve)
    ws.once('error',reject)
    ws.once('close',()=>reject(new Failure('NETWORK_CLOSED')))
  })
  return {
    status:101,close,
    async read(){
      if (!ended && !queue.length) await new Promise<void>(r=>{wake=r})
      wake=undefined
      if (queue.length) {
        if (queue.length<=2 && ws.isPaused) ws.resume()
        return queue.shift()!
      }
      if (error) throw error
      return null
    },
    async send(text){
      requireValue(typeof text==='string' && Buffer.byteLength(text)<=messageLimit)
      total+=Buffer.byteLength(text)
      requireValue(total<=totalLimit,'NETWORK_SIZE')
      await new Promise<void>((resolve,reject)=>ws.send(text,err=>err?reject(err):resolve()))
    }
  }
}
