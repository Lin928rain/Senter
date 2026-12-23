import { Failure, requireValue, socket, stream, type Channel } from './channels.ts'
import { randomUUID } from 'node:crypto'
import dns from 'node:dns/promises'
import { isIP } from 'node:net'
import http from 'node:http'
import https from 'node:https'
import ipaddr from 'ipaddr.js'
import { CookieJar } from 'tough-cookie'
import { origins, type Manifest, type PluginInfo } from '@pc/protocol'
import type { NetworkRequest, NetworkResponse } from '../../packages/plugin-sdk/index.ts'
import type { Vault } from './vault.ts'
import { ensure } from './errors.ts'

const host = (u:URL)=>u.hostname.replace(/^\[|\]$/g,'')
export function validAddress(address:string,local=false) {
  if (!isIP(address)) return false
  const ip=ipaddr.parse(address)
  if (local) return ['loopback','private','uniqueLocal'].includes(ip.range())
  return ip.range()==='unicast' && (ip.kind()==='ipv4' || (ip.toByteArray()[0] & 0xe0)===0x20)
}

export function checkNetwork(m:Manifest) {
  const n=m.network
  ensure(!!n?.secrets?.length===m.permissions.includes('secrets'),'secrets 权限须与凭据声明同时使用')
  ensure(!m.contributes.jobs?.some(j=>j.network) || n,'联网任务需要声明 network.origins')
  if (!n) return // Legacy network permission alone grants no access.
  ensure(m.permissions.includes('network') && origins(n).length,'缺少网络权限或授权地址')
  for (const origin of origins(n)) {
    const u=URL.parse(origin)
    ensure(u && u.origin===origin && ['http:','https:'].includes(u.protocol),'请填写规范的 HTTP(S) 源，不含路径、用户信息或末尾斜线')
    const name=host(u)
    if (n.localOrigins?.includes(origin)) {
      ensure(!n.origins.includes(origin) && validAddress(name,true),'本机和局域网地址须单独声明并使用 IP')
    } else {
      ensure(isIP(name) ? validAddress(name) : name.includes('.') && name.length<=253 &&
        name.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
        !name.endsWith('.localhost') && !name.endsWith('.local'),'公网地址不能指向本机、内网或特殊地址')
    }
  }
  for (const s of n.secrets ?? []) {
    ensure(origins(n).includes(s.origin),'凭据只能绑定已声明的 HTTPS 源')
    if (s.oauth) {
      const endpoint=(raw:string)=>{
        const url=URL.parse(raw)
        ensure(url && url.protocol==='https:' && n.origins.includes(url.origin) && raw===url.origin+url.pathname,
          'OAuth 端点须为已声明的公网 HTTPS 地址，不可包含用户信息、参数和片段')
        return url.origin
      }
      ensure(endpoint(s.oauth.authorizeUrl)===endpoint(s.oauth.tokenUrl),'OAuth 授权和令牌端点必须同源')
    }
  }
}

function fields(value:unknown) {
  if (value===undefined) return []
  requireValue(value && typeof value==='object' && !Array.isArray(value))
  return Object.entries(value)
}

const maxBytes=2*1024*1024
async function resolveHost(name:string,signal:AbortSignal) {
  if (isIP(name)) return [{address:name,family:isIP(name)}]
  signal.throwIfAborted()
  // System lookup is not cancellable. Stop waiting immediately and never open a
  // socket for late results after the request deadline or a permission change.
  let cancel!:()=>void
  const cancelled=new Promise<never>((_,reject)=>{
    cancel=()=>reject(signal.reason)
    signal.addEventListener('abort',cancel,{once:true})
  })
  try { return await Promise.race([dns.lookup(name,{all:true}),cancelled]) }
  finally { signal.removeEventListener('abort',cancel) }
}

// A fresh socket uses one checked DNS result. Keep the original hostname for Host, SNI and certificate verification.
async function connect(u:URL,local:boolean,method:string,headers:Record<string,string>,body:string|undefined,signal:AbortSignal) {
  const {address,family}=await pin(u,local,signal)
  return new Promise<http.IncomingMessage>((resolve,reject)=>{
    const client=u.protocol==='https:'?https:http
    const req=client.request(u,{
      method, headers, signal, agent:false, family, rejectUnauthorized:true,
      lookup:(_,__,cb)=>cb(null,address,family), maxHeaderSize:32768
    },res=>{
      res.on('error',()=>{}) // The async iterator reports errors to the consumer.
      resolve(res)
    })
    req.on('error',reject)
    req.on('upgrade',(_,socket)=>{ socket.destroy(); reject(new Failure('NETWORK_INPUT')) })
    req.end(body)
  })
}

async function pin(u:URL,local:boolean,signal:AbortSignal) {
  const answers=await resolveHost(host(u),signal)
  requireValue(answers.length && answers.every(a=>validAddress(a.address,local)),'NETWORK_DENIED')
  signal.throwIfAborted()
  return answers[0]
}

async function send(...args:Parameters<typeof connect>) {
  const res=await connect(...args)
  const chunks:Buffer[]=[]
  let size=0
  for await (const chunk of res) {
    size+=chunk.length
    requireValue(size<=maxBytes,'NETWORK_SIZE')
    chunks.push(chunk)
  }
  return {status:res.statusCode!,headers:res.headers,bytes:Buffer.concat(chunks)}
}

const sessionId=/^[a-zA-Z0-9_-]{1,48}$/
const forbidden=/^(?:host|cookie2?|connection|keep-alive|content-length|transfer-encoding|upgrade|te|trailer|expect|accept-encoding|proxy-.*|sec-.*|x-pc-.*)$/i
const redirects=[301,302,303,307,308]
export interface NetworkLog { origin:string; method:string; time:string; status?:number; error?:string }

export class NetworkBroker {
  private info:PluginInfo
  private vault:Vault
  private recent:number[]=[]
  private active=0
  private channels=new Map<string,{owner:AbortSignal;channel:Channel;reading:boolean;close:()=>void}>()
  log:NetworkLog[]=[]
  constructor(info:PluginInfo,vault:Vault) {
    this.info=info
    this.vault=vault
  }

  // Only this host object has access to the vault. Neither raw cookies nor the key enter the VM.
  async handle(raw:string,abort:AbortSignal) {
    let counted=false
    try {
      requireValue(!abort.aborted,'NETWORK_CANCELLED')
      const input=JSON.parse(raw)
      if (typeof input?.channel==='string') {
        const entry=this.channels.get(input.channel)
        requireValue(entry?.owner===abort,'NETWORK_CLOSED')
        const {channel,close}=entry
        if (input.op==='close') {close();return {}}
        if (input.op==='send') {
          requireValue(channel.send)
          await channel.send(input.text)
          return {}
        }
        requireValue(input.op==='read' && !entry.reading)
        const timeout=input.timeoutMs
        requireValue(timeout===undefined || (Number.isInteger(timeout) && timeout>=1 && timeout<=900000))
        entry.reading=true
        let timer:NodeJS.Timeout|undefined
        try {
          const read=channel.read()
          const result=timeout===undefined?await read:await Promise.race([read,new Promise<never>((_,reject)=>{
            timer=setTimeout(()=>reject(new Failure('NETWORK_TIMEOUT')),timeout).unref()
          })])
          if (result===null) close()
          return {result}
        } catch(e) {close();throw e}
        finally {clearTimeout(timer);entry.reading=false}
      }
      requireValue(this.active+this.channels.size<4,'NETWORK_LIMIT')
      this.active++
      counted=true
      if (typeof input?.clearSession==='string') {
        requireValue(sessionId.test(input.clearSession))
        const id=this.info.manifest.id
        const value=this.vault.load(id)
        for (const key of Object.keys(value.jars)) if (key.startsWith(input.clearSession+' ')) delete value.jars[key]
        this.vault.save(id,value)
        return {}
      }
      requireValue(input?.request && typeof input.request.url==='string')
      const timeout=input.request.timeoutMs ?? 12000
      requireValue(Number.isInteger(timeout) && timeout>=100 && timeout<=20000)
      const kind=input.open
      if (kind!==undefined) {
        requireValue(this.info.manifest.network?.realtime && ['stream','socket','events'].includes(kind),'NETWORK_DENIED')
        requireValue(input.request.session===undefined && input.request.redirect===undefined && input.request.encoding===undefined)
      }
      const controller=new AbortController()
      const timer=setTimeout(()=>controller.abort(),timeout).unref()
      const signal=AbortSignal.any([abort,controller.signal])
      try {
        const result=await this.request(input.request,signal,kind)
        if (!('read' in result)) return {result}
        if (signal.aborted) {result.close();signal.throwIfAborted()}
        const id=randomUUID()
        const close=()=>{
          abort.removeEventListener('abort',close)
          this.channels.delete(id)
          result.close()
        }
        this.channels.set(id,{owner:abort,channel:result,reading:false,close})
        abort.addEventListener('abort',close,{once:true})
        return {result:{id,status:result.status}}
      } catch (e) {
        if (signal.aborted) throw new Failure(abort.aborted?'NETWORK_CANCELLED':'NETWORK_TIMEOUT')
        throw e
      } finally {clearTimeout(timer)}
    } catch (e) {
      return {error:e instanceof Failure?e.message:'NETWORK_FAILED'}
    } finally { if (counted) this.active-- }
  }

  private async request(input:NetworkRequest,signal:AbortSignal,open?:string):Promise<NetworkResponse|Channel> {
    const {manifest:m}=this.info
    const n=m.network!
    const target=URL.parse(input.url)
    if (open==='socket') {
      requireValue(target && ['ws:','wss:'].includes(target.protocol))
      target.protocol=target.protocol==='wss:'?'https:':'http:'
    }
    requireValue(target && origins(n).includes(target.origin) && !this.info.access?.blockedOrigins?.includes(target.origin),'NETWORK_DENIED')
    let u=target
    let method=input.method ?? 'GET'
    const mode=input.redirect ?? 'follow'
    const encoding=input.encoding ?? 'utf-8'
    requireValue(['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(method) &&
      ['follow','error','manual'].includes(mode) && ['utf-8','gbk','gb18030','base64'].includes(encoding))
    const session=input.session
    if (session!==undefined) requireValue(typeof session==='string' && sessionId.test(session))
    for (const [key,v] of fields(input.query)) {
      requireValue(typeof v==='string')
      u.searchParams.set(key,v)
    }
    const sensitive=new Set<string>()
    const inject=(v:unknown)=>{
      if (typeof v==='string') return v
      requireValue(v && typeof v==='object' && 'secret' in v)
      const prefix='prefix' in v?v.prefix:''
      requireValue(typeof prefix==='string' && typeof v.secret==='string')
      requireValue(n.secrets?.some(s=>s.id===v.secret && s.origin===target.origin),'NETWORK_DENIED')
      const state=this.vault.load(m.id)
      const secret=state.secrets[v.secret]
      requireValue(typeof secret==='string','SECRET_MISSING')
      requireValue((state.expires?.[v.secret]??Infinity)>Date.now(),'SECRET_EXPIRED')
      sensitive.add(secret)
      return prefix+secret
    }
    let headers:Record<string,string>=Object.create(null)
    const pairs=fields(input.headers)
    requireValue(pairs.length<=64)
    for (const [key,v] of pairs) {
      requireValue(/^[a-zA-Z0-9-]{1,64}$/.test(key) && !forbidden.test(key))
      headers[key.toLowerCase()]=inject(v)
    }
    let body=input.body
    requireValue([body,input.form,input.json].filter(v=>v!==undefined).length<=1)
    if (input.json!==undefined) {
      body=JSON.stringify(input.json)
      headers['content-type']??='application/json'
    }
    if (input.form!==undefined) {
      const form=fields(input.form)
      requireValue(form.length<=256)
      body=new URLSearchParams(form.map(([k,v])=>[k,inject(v)])).toString()
      headers['content-type']='application/x-www-form-urlencoded'
    }
    requireValue(body===undefined || (typeof body==='string' && !['GET','HEAD'].includes(method) && Buffer.byteLength(body)<=1024*1024))
    for (let hop=0; ;hop++) {
      signal.throwIfAborted()
      const origin:string=u.origin
      requireValue(hop<=5 && u.href.length<=8192 && !u.username && !u.password &&
        (u.protocol==='http:' || u.protocol==='https:') && origins(n).includes(origin) &&
        !this.info.access?.blockedOrigins?.includes(origin),'NETWORK_DENIED')
      const now=Date.now()
      this.recent=this.recent.filter(t=>now-t<60000)
      requireValue(this.recent.length<60,'NETWORK_LIMIT')
      this.recent.push(now)
      const entry:NetworkLog={origin,method,time:new Date(now).toISOString()}
      this.log.unshift(entry)
      this.log.length=Math.min(this.log.length,50)
      const key=session+' '+origin
      const jar=()=> {
        const stored=this.vault.load(m.id).jars[key]
        return stored?CookieJar.deserializeSync(stored):new CookieJar()
      }
      const outbound={...headers,'accept-encoding':'identity'} as Record<string,string>
      if (session) {
        const cookies=jar().getCookiesSync(u.href)
        if (cookies.length) outbound.cookie=cookies.map(c=>c.cookieString()).join('; ')
        for (const c of cookies) if (c.value.length>=8) sensitive.add(c.value)
      }
      if (open) {
        const local=!!n.localOrigins?.includes(origin)
        try {
          let channel:Channel
          if (open==='socket') {
            requireValue(method==='GET' && body===undefined)
            entry.method='WS'
            const pinned=await pin(u,local,signal)
            signal.throwIfAborted()
            channel=await socket(u,outbound,signal,sensitive,pinned)
          } else {
            if (open==='events') outbound.accept='text/event-stream'
            const res=await connect(u,local,method,outbound,body,signal)
            channel=stream(res,open==='events',sensitive)
          }
          entry.status=channel.status
          return channel
        } catch(e) {entry.error='连接失败';throw e}
      }
      const response=await send(u,!!n.localOrigins?.includes(origin),method,outbound,body,signal).catch(e=>{
        entry.error=signal.aborted?'已中断':'请求失败'
        throw e
      })
      signal.throwIfAborted()
      const {status,headers:received,bytes}=response
      entry.status=status
      if (session && received['set-cookie']?.length) {
        const cookies=jar()
        for (const line of received['set-cookie']) {
          const c=cookies.setCookieSync(line,u.href,{ignoreError:true})
          if (c && c.value.length>=8) sensitive.add(c.value)
        }
        const state=this.vault.load(m.id)
        state.jars[key]=JSON.stringify(cookies.serializeSync())
        this.vault.save(m.id,state)
      }
      if (redirects.includes(status) && received.location && mode!=='manual') {
        requireValue(mode==='follow','NETWORK_REDIRECT')
        const next:URL=new URL(received.location,u)
        if (status===303 && method!=='HEAD' || (status===301 || status===302) && method==='POST') {
          method='GET'
          body=undefined
          delete headers['content-type']
        }
        if (origin!==next.origin) {
          requireValue((method==='GET'||method==='HEAD') && next.protocol==='https:','NETWORK_DENIED')
          headers=Object.create(null)
        }
        u=next
        continue
      }
      const result:NetworkResponse={status,headers:{},body:encoding==='base64'?bytes.toString('base64'):new TextDecoder(encoding).decode(bytes)}
      for (const k of ['content-type','location','etag','last-modified','retry-after','cache-control','date','link']) {
        const v=received[k]
        if (typeof v==='string') result.headers[k]=v
      }
      for (const value of sensitive) {
        requireValue(!bytes.includes(value) && !Object.values(result.headers).some(v=>v.includes(value)),'NETWORK_SENSITIVE')
      }
      return result
    }
  }
}
