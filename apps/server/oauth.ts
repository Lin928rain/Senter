import { createServer } from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import type { SecretField } from '@pc/protocol'
import type { NetworkBroker } from './network.ts'
import { ensure } from './errors.ts'

type OAuth = NonNullable<SecretField['oauth']>
const nonce=()=>randomBytes(32).toString('base64url')

// A one-use loopback receiver keeps the code and state out of the API request logs.
// The verifier and token response never cross the plugin bridge.
export class Login {
  private abort=new AbortController()
  private server=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:16384})
  private timer?:NodeJS.Timeout
  private used=false
  private stop() {
    clearTimeout(this.timer)
    this.server.close()
    this.abort.abort()
  }
  cancel() {
    this.stop()
    this.server.closeAllConnections()
  }
  get active() {return !this.abort.signal.aborted}

  async start(config:OAuth,broker:NetworkBroker,save:(token:string,expiresAt?:number)=>Promise<void>) {
    const state=nonce(),verifier=nonce()
    const listener=this.server
    listener.maxConnections=8
    listener.listen(0,'127.0.0.1')
    await once(listener,'listening')
    const address=listener.address()
    ensure(this.active && address && typeof address!=='string','授权已取消')
    this.timer=setTimeout(()=>this.cancel(),300000).unref()
    const host='127.0.0.1:'+address.port
    const redirect='http://'+host+'/oauth/callback'
    const url=new URL(config.authorizeUrl)
    url.search=new URLSearchParams({
      client_id:config.clientId,response_type:'code',redirect_uri:redirect,state,
      code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')
    }).toString()
    if (config.scopes.length) url.searchParams.set('scope',config.scopes.join(' '))
    listener.on('request',async(req,res)=>{
      res.setHeader('Cache-Control','no-store')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'")
      res.setHeader('Content-Type','text/plain; charset=utf-8')
      res.setHeader('Connection','close')
      const target=URL.parse(req.url??'',redirect)
      const params=target?.searchParams
      if (req.method!=='GET' || req.headers.host!==host || target?.origin!=='http://'+host ||
        target.pathname!=='/oauth/callback' || this.used || !this.active ||
        params?.getAll('state').length!==1 || params.get('state')!==state || params.getAll('code').length>1) {
        res.statusCode=400
        res.end('此授权请求无效。')
        return
      }
      this.used=true
      try {
        const code=params.get('code')
        ensure(code && code.length<=4096 && !params.has('error'),'授权未完成')
        const response=await broker.handle(JSON.stringify({request:{
          url:config.tokenUrl,method:'POST',redirect:'error',headers:{accept:'application/json'},
          form:{code,client_id:config.clientId,grant_type:'authorization_code',redirect_uri:redirect,code_verifier:verifier}
        }}),this.abort.signal)
        const result=response.result
        ensure(result && typeof result==='object' && 'status' in result && result.status===200 &&
          'body' in result && typeof result.body==='string','授权服务未返回令牌')
        const token=JSON.parse(result.body)
        ensure(this.active && typeof token?.access_token==='string' && /^[A-Za-z0-9._~+\/-]+=*$/.test(token.access_token) &&
          token.access_token.length<=4096 && typeof token.token_type==='string' && token.token_type.toLowerCase()==='bearer','令牌无效')
        const ttl=token.expires_in
        ensure(ttl===undefined || (Number.isSafeInteger(ttl) && ttl>0 && ttl<=315360000),'令牌有效期无效')
        await save(token.access_token,ttl?Date.now()+ttl*1000:undefined)
        res.end('已完成授权。请关闭此页并返回 Senter。')
      } catch {
        res.statusCode=400
        res.end('未完成授权。请返回 Senter 检查权限或重新登录。')
      } finally {this.stop()}
    })
    return {url:url.href}
  }
}
