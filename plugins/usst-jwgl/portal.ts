import {DomUtils,parseDocument} from 'htmlparser2'
import {sha256} from '@noble/hashes/sha2.js'
import {bytesToHex} from '@noble/hashes/utils.js'
import type {Network,NetworkRequest,NetworkResponse} from '@pc/plugin-sdk'

export const portal='https://jwgl.usst.edu.cn'
export const cas='https://ids6.usst.edu.cn'
export const hall='https://ehall.usst.edu.cn'
const adapter=hall+'/amp-auth-adapter/login'
const callback=adapter+'Success'
const entry=portal+'/sso/jziotlogin'
const login=cas+'/authserver/login'
const home=portal+'/jwglxt/xtgl/index_initMenu.html'
const profile=portal+'/jwglxt/xsxxxggl/xsgrxxwh_cxXsgrxx.html?gnmkdm=N100801'
export const session='jwgl'
export class PortalError extends Error {
  pause:boolean
  constructor(message:string,pause=false){super(message);this.pause=pause}
}
export function fail(message:string):never { throw new PortalError(message) }
export function stop(message:string):never { throw new PortalError(message,true) }
export function safeError(e:unknown){
  if(e instanceof PortalError) return e
  const code=(e as {code?:string})?.code
  switch(code){
    case 'SECRET_MISSING': return new PortalError('请在 Senter 插件权限中设置学号与统一身份认证密码。',true)
    case 'NETWORK_DENIED': return new PortalError('请在 Senter 插件权限中检查教务、办事大厅和统一认证地址是否已被禁用。',true)
    case 'NETWORK_LIMIT': return new PortalError('请求频率已达限制，请稍后重试。')
    case 'NETWORK_TIMEOUT': return new PortalError('学校服务响应超时，请稍后重试。')
    default: return new PortalError('暂时无法访问教务系统，请检查网络或稍后重试。')
  }
}
export function request(network:Network,url:string,options:Partial<NetworkRequest>={}){
  return network.request({redirect:'manual',timeoutMs:10000,...options,url,session,
    headers:{'User-Agent':'Senter/1.0 (campus.usst)',Accept:'text/html,application/xhtml+xml,*/*;q=0.8',...options.headers}})
}
const redirect=(res:NetworkResponse)=>[301,302,303,307,308].includes(res.status)

// The school advertises HTTP callback identifiers. Preserve them inside CAS parameters,
// but only make HTTPS requests to the known endpoints. QuickJS has no URL global.
function httpsRoute(url:string) {
  return url.replace(/^http:\/\/(ehall|jwgl)\.usst\.edu\.cn(?::80)?\//i,'https://$1.usst.edu.cn/')
    .replace(/^https:\/\/(?:ehall|jwgl|ids6)\.usst\.edu\.cn(?::443)?\//i,s=>s.toLowerCase().replace(':443/','/'))
}
function checkService(url:string,path:string) {
  let found=false
  for(const pair of url.slice(path.length+1).split('&')){
    const [key,...rest]=pair.split('=')
    if(decodeURIComponent(key)!=='service')continue
    const value=httpsRoute(decodeURIComponent(rest.join('=')))
    const target=value.split('?')[0]
    if(found || (target!==entry && !(path===login && target===callback)))
      stop('统一身份认证返回地址异常。')
    found=true
  }
}

function plainPath(url:string){
  return url.split('?')[0].replace(/;jsessionid=[^;/]+/ig,'')
}
export function route(base:string,location:string,submitted=false){
  if(!location || location.length>4096 || /[\s\\\x00-\x1f]/.test(location))
    stop('学校返回了无法识别的跳转。')
  location=location.split('#')[0]
  if(!location)stop('学校返回了无法识别的跳转。')
  if(location.startsWith('//'))location='https:'+location
  location=httpsRoute(location)
  if(/^[a-z][a-z0-9+.-]*:/i.test(location) && !location.startsWith('https://'))
    stop('登录跳转协议异常，已停止。')
  const origin=base.startsWith(cas+'/')?cas:base.startsWith(hall+'/')?hall:portal
  const current=base.split('?')[0]
  let url=location.startsWith('/')?origin+location:location.startsWith('?')?current+location:
    location.startsWith('https://')?location:current.slice(0,current.lastIndexOf('/')+1)+location
  // Relative paths on the portal can point back up from /sso/ or /jwglxt/xtgl/.
  if(submitted && origin===portal && url.startsWith(portal+'/')){
    const parts:string[]=[]
    const [pathname,...query]=url.slice(portal.length+1).split('?')
    for(const part of pathname.split('/')){
      if(part==='..')parts.pop()
      else if(part!=='.')parts.push(part)
    }
    url=portal+'/'+[parts.join('/'),...query].join('?')
  }
  const path=plainPath(url)
  // The portal can establish its cookie on an intermediate GET. Never replace
  // a Location with the profile URL. Keep path parameters only on portal GETs.
  if(submitted && url.startsWith(portal+'/') && (origin===portal || path===entry)){
    if(/logout|signout/i.test(path))stop('教务系统返回了退出登录页面，未建立会话。')
    return url
  }
  url=path+url.slice(url.split('?')[0].length)
  if(path!==login && path!==adapter && path!==callback && path!==entry && path!==home && path!==portal+'/jwglxt/' && path!==portal+'/')
    stop(submitted && origin===portal?'教务系统要求跳转到未识别的站点或认证路径，已停止。':'登录跳转超出预期路径，已停止。')
  if(path===login || path===adapter) checkService(url,path)
  return url
}
function loginForm(url:string,html:string){
  const forms=DomUtils.getElementsByTagName('form',parseDocument(html).children)
  for(const form of forms){
    const inputs=DomUtils.getElementsByTagName('input',form.children)
    const field=(name:string)=>inputs.find(n=>n.attribs.name===name)?.attribs
    if(!field('username')||!field('password'))continue
    const action=form.attribs.action?route(url,form.attribs.action):url
    if(action.split('?')[0]!==login || (form.attribs.method||'post').toLowerCase()!=='post')
      stop('统一身份认证表单地址异常。')
    const lt=field('lt')?.value,execution=field('execution')?.value
    if(!lt || !execution || inputs.some(n=>/captcha|otp|sms|verifycode/i.test(n.attribs.name??'') &&
        n.attribs.type!=='hidden' && n.attribs.disabled===undefined && n.attribs.required!==undefined))
      stop('需要额外认证或表单已变化，请使用离线导入。')
    return {action,form:{username:{secret:'username'},password:{secret:'password'},lt,execution,
      dllt:'userNamePasswordLogin',_eventId:field('_eventId')?.value||'submit',rmShown:'1'}}
  }
  return stop('无法识别登录表单，可能需要验证码或额外认证。')
}
export async function authenticate(network:Network,salt:string){
  await network.clearSession(session)
  let url=entry,submitted=false
  let response=await request(network,url)
  for(let step=0;step<20;step++){
    if(redirect(response)){
      url=route(url,response.headers.location,submitted)
      if(submitted && url.split('?')[0]===adapter)stop('教务系统重新要求登录，会话未建立。')
      if(submitted && url.startsWith(cas+'/'))stop('认证未完成，请检查账号或额外认证要求。')
      if(!submitted && url.split('?')[0]===callback)stop('认证回调顺序异常。')
      response=await request(network,url)
    }else if(response.status===200 && url.startsWith(cas+'/') && !submitted){
      const target=loginForm(url,response.body)
      url=target.action
      submitted=true
      response=await request(network,url,{method:'POST',form:target.form,headers:{Referer:url}})
      if([307,308].includes(response.status))stop('认证要求重发登录表单，已停止。')
    }else{
      if(!submitted || response.status!==200 || !url.startsWith(portal+'/'))
        stop('认证未通过，请检查凭据或是否需要额外认证。')
      return identity(network,salt,true)
    }
  }
  stop('登录跳转次数过多，已停止。')
}

export function checked(res:NetworkResponse){
  if(redirect(res)||[401,403].includes(res.status)||/authserver\/login|login_slogin|统一身份认证|用户登录/.test(res.body.slice(0,16384)))
    stop('教务会话已失效，请重新连接。')
  if(res.status!==200) fail('教务服务暂不可用，请稍后重试。')
  return res.body
}
async function profilePage(network:Network,connecting:boolean){
  let url=profile
  for(let step=0;step<4;step++){
    const res=await request(network,url,{headers:{Referer:home}})
    if(redirect(res)){
      const next=route(url,res.headers.location,true)
      const path=plainPath(next)
      if(path===plainPath(profile) && next!==url){url=next;continue}
      const destination=path===login?'统一身份认证':path===adapter||path===callback?'办事大厅':
        path===entry||/login_slogin/i.test(path)?'教务登录页':'其他教务页面'
      stop('本人档案返回 '+res.status+'，跳转至'+destination+'。'+(connecting?'尚未核实登录状态。':'请重新连接。'))
    }
    if(res.status===401||res.status===403)stop('本人档案拒绝访问（'+res.status+'），无法核实登录状态。')
    if(res.status!==200)fail('本人档案暂不可用（'+res.status+'），请稍后重试。')
    return res.body
  }
  return stop('本人档案连续跳转，未能核实登录状态。')
}
export async function identity(network:Network,salt:string,connecting=false){
  const html=await profilePage(network,connecting)
  const doc=parseDocument(html)
  if(DomUtils.getElementsByTagName('input',doc.children).some(el=>el.attribs.type?.toLowerCase()==='password'))
    stop('本人档案返回登录表单，'+(connecting?'教务登录尚未完成。':'请重新连接。'))
  const groups=DomUtils.findAll(el=>el.attribs.class?.split(/\s+/).includes('form-group')??false,doc.children)
  const ids=new Set<string>()
  for(const group of groups){
    if(!DomUtils.getElementsByTagName('label',group.children).some(el=>/^学号\s*[:：]?$/.test(DomUtils.textContent(el).trim())))continue
    const values=DomUtils.findAll(el=>el.name==='input'||['p','span'].includes(el.name)&&
      !!el.attribs.class?.split(/\s+/).includes('form-control-static'),group.children)
    for(const el of values){
      const id=(el.name==='input'?el.attribs.value??'':DomUtils.textContent(el)).trim()
      if(/^[a-zA-Z0-9-]{5,32}$/.test(id))ids.add(id)
    }
  }
  if(ids.size!==1){
    if(/authserver\/login|login_slogin|统一身份认证|用户登录/.test(html.slice(0,16384)))
      stop('本人档案返回登录页，'+(connecting?'教务登录尚未完成。':'请重新连接。'))
    stop('无法从本人档案核对账号，已停止同步。')
  }
  const student=[...ids][0]
  const owner=bytesToHex(sha256(Uint8Array.from((salt+'|'+student).split('').map(c=>c.charCodeAt(0)))))
  return {student,owner}
}

export type Row=Record<string,unknown>
export function object(value:unknown):Row{
  if(!value || typeof value!=='object' || Array.isArray(value))fail('教务数据结构异常，已保留原记录。')
  return value as Row
}
export const field=(r:Row,...keys:string[])=>{
  for(const key of keys){
    const v=r[key]
    if(v==null || v==='null' || v==='')continue
    if(typeof v!=='number' && typeof v!=='string')fail('教务字段格式异常。')
    const s=String(v).trim()
    if(s)return s
  }
  return ''
}
const paths={
  fast:['design/funcData_cxFuncDataList.html?func_widget_guid=9E9DD19148A270AFE0550113465EF1CF','design/viewFunc_cxDesignFuncPageIndex.html?gnmkdm=N255077&layout=default'],
  standard:['kbcx/xskbcx_cxXsgrkb.html','kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151'],
  exam:['kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105','kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105']
}
export type Module='course'|'exam'
export type DayMove={from:string;to:string}
export type Target={kind:Module;year:number;term:1|2;name:string;monday:string;moves?:DayMove[];autoCalendar?:boolean;off?:Record<string,string>}
function validate(row:Row,target:Target,student:string){
  const user=field(row,'xh','XH')
  if(user && user!==student)stop('返回数据的账号与本人档案不一致。')
  const year=field(row,'xnm','XNM','xnmmc','XNMC')
  const term=field(row,'xqm','XQM','xqmmc','XQMMC').replace(/第|学期|\s/g,'').replace('一','1').replace('二','2')
  if((year && ![String(target.year),target.year+'-'+(target.year+1)].includes(year.replace(/学年|\s/g,''))) ||
      term && ![String(target.term),target.term===1?'3':'12'].includes(term))fail('教务返回了不同的学期。')
}
export async function fetchRows(network:Network,target:Target,student:string,mode:keyof typeof paths){
  const [path,referer]=paths[mode],base=portal+'/jwglxt/'
  const headers:Record<string,string>={Referer:base+referer}
  if(mode==='fast')headers['X-Requested-With']='XMLHttpRequest'
  const rows:Row[]=[]
  let total:number|undefined,pages:number|undefined
  const seen=new Set<string>()
  for(let page=1;page<=8;page++){
    const form:Record<string,string>={xnm:String(target.year),xqm:target.term===1?'3':'12'}
    if(mode==='standard')form.kzlx='ck'
    else Object.assign(form,{_search:'false',nd:String(Date.now()),time:'0','queryModel.showCount':'500','queryModel.currentPage':String(page)})
    if(mode==='exam')Object.assign(form,{ksmcdm:'',kspmc:'','queryModel.sortName':'kssj','queryModel.sortOrder':'asc'})
    const body=checked(await request(network,base+path,{method:'POST',headers,form}))
    let json:unknown
    try{json=JSON.parse(body)}catch{stop('教务没有返回有效数据，请重新连接后再试。')}
    const data=object(json)
    validate(data,target,student)
    if(data.xsxx)validate(object(data.xsxx),target,student)
    const list=data[mode==='standard'?'kbList':'items']
    if(!Array.isArray(list))fail('缺少教务列表，已保留原记录。')
    const key=JSON.stringify(list)
    if(seen.has(key))fail('教务返回了重复分页。')
    seen.add(key)
    for(const raw of list){
      const row=object(raw)
      validate(row,target,student)
      rows.push(row)
    }
    if(mode==='standard')return rows
    const current=field(data,'currentPage','pageNumber')
    const count=field(data,'totalCount','totalResult')
    const pageCount=field(data,'totalPage','totalPages')
    if(current && +current!==page || count && total!==undefined && total!==+count ||
       pageCount && pages!==undefined && pages!==+pageCount)fail('教务分页不一致。')
    if(count)total=+count
    if(pageCount)pages=+pageCount
    if([total,pages].some(v=>v!==undefined&&(!Number.isSafeInteger(v)||v<0)))fail('教务分页无效。')
    if(pages!==undefined?page>=pages:total!==undefined?rows.length>=total:list.length<500){
      if(total!==undefined&&total!==rows.length || pages===0&&rows.length)fail('教务数据不完整，请稍后重试。')
      return rows
    }
    if(!list.length)fail('教务分页缺失。')
  }
  return fail('教务分页超过本次同步上限。')
}
