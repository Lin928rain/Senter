import { useState, useEffect } from 'react'
import { defaultAccess, missingAccess, origins, type AgentGrant, type PluginInfo, type NetworkPolicy, type StorageUsage } from '@pc/protocol'
import { Modal, Toggle } from './components'
import { enabled,setDesktop } from './desktop'
import { DiagnosticsPanel } from './DiagnosticsPanel'
import type { ServiceLink, VaultChange } from '@pc/protocol'
import { networkNotice, messageOf, pluginPath, request, useSystem } from './system'

export const permissions = {
  reminders:'定时提醒',
  files:'私有文件与缓存', database:'独立数据库',
  storage:'本地数据存储', system:'系统指标', network:'网络访问', secrets:'凭据注入', filesystem:'文件系统（未开放）'
}
export const descriptions = {
  reminders:'按指定时间向本机通知中心投递提醒',
  files:'只管理本插件的附件和缓存，不能直接读取电脑目录',
  database:'仅可查询和修改本插件的数据集合',
  storage:'仅可读写该插件自己的数据',
  network:networkNotice,
  secrets:'宿主仅向绑定的 HTTPS 地址注入凭据。若服务回传凭据，插件能读取这些内容。',
  system:'处理器、内存、平台和开机时长'
}
const grants = {
  read:'读取内容', write:'普通写入', destructive:'删除或覆盖', external:'对外发送', system:'系统操作'
}

export function PluginAccess({plugin,close}:{plugin:PluginInfo;close:()=>void}) {
  const {mutate,notify,reload,state}=useSystem()
  const {manifest:m,revision}=plugin
  const initial=plugin.access ?? defaultAccess()
  const [sandbox,setSandbox]=useState(!!initial.sandbox)
  const [desktop,setAlerts]=useState(()=>enabled(plugin))
  const [links,setLinks]=useState<ServiceLink[]>(initial.links??[])
  const [revoked,setRevoked]=useState(initial.revoked)
  const [agent,setAgent]=useState(initial.agent)
  const [blockedOrigins,setBlocked]=useState(initial.blockedOrigins ?? [])
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const reading=agent.includes('read')
  const required=m.permissions.filter(key=>key!=='filesystem').filter(key=>key!=='network' || m.network)
  const blocked=missingAccess({...plugin,access:{revoked,agent}})
  const changed=sandbox!==!!initial.sandbox || JSON.stringify(links)!==JSON.stringify(initial.links??[]) ||
    revoked.length!==initial.revoked.length || revoked.some(k=>!initial.revoked.includes(k)) ||
    agent.length!==initial.agent.length || agent.some(k=>!initial.agent.includes(k)) ||
    blockedOrigins.length!==(initial.blockedOrigins?.length ?? 0) || blockedOrigins.some(k=>!initial.blockedOrigins?.includes(k))
  const [status,setStatus]=useState<{configured:string[];expires?:Record<string,number>;sessions:number;log:{time:string;method:string;origin:string;status?:number;error?:string}[]}>()
  const [values,setValues]=useState<Record<string,string>>({})
  const filled=Object.entries(values).filter(([,value])=>value.length>0)
  const [usage,setUsage]=useState<StorageUsage>()
  const size=(n:number)=>n<1024?n+' B':n<1024*1024?(n/1024).toFixed(1)+' KiB':(n/1024/1024).toFixed(1)+' MiB'
  useEffect(()=>{
    if (!m.permissions.some(k=>k==='files'||k==='database')) return
    void request<StorageUsage>(pluginPath(m.id)+'/usage').then(setUsage).catch(e=>setError(messageOf(e)))
  },[m])
  async function clearCache() {
    if (!window.confirm('清除「'+m.name+'」的缓存？附件和数据库记录会保留。')) return
    setBusy(true)
    try {
      await request(pluginPath(m.id)+'/files/cache','DELETE',undefined,{'x-pc-confirm':'destructive','x-pc-digest':plugin.digest})
      await reload()
      close()
      notify('已清除插件缓存')
    } catch(e) { setError(messageOf(e)) }
    finally {setBusy(false)}
  }
  useEffect(()=>{
    if (!m.network) return
    let live=true
    void request<NonNullable<typeof status>>(pluginPath(m.id)+'/network')
      .then(result=>{if (live) setStatus(result)}).catch(e=>{if (live) setError(messageOf(e))})
    return ()=>{live=false}
  },[m])
  async function vault(input:VaultChange) {
    setBusy(true)
    try {
      await mutate(pluginPath(m.id)+'/vault','PUT',{revision,...input},{'x-pc-confirm':'vault'})
      close()
      notify('clearSessions' in input?'已清除本地会话':'凭据已更新，关联会话已清除')
    } catch(e) { setError(messageOf(e)) }
    finally { setBusy(false) }
  }
  async function login(key:string) {
    const popup=window.open('about:blank','_blank')
    if (!popup) return setError('请允许 Senter 打开登录页面。')
    popup.opener=null
    setBusy(true)
    try {
      const {url}=await request<{url:string}>(pluginPath(m.id)+'/oauth/'+key,'POST',{},{
        'x-pc-confirm':'oauth','x-pc-digest':plugin.digest
      })
      popup.location.replace(url)
      close()
      notify('请在新页面完成授权，返回后可在插件权限中查看登录状态')
    } catch(e) {popup.close();setError(messageOf(e))}
    finally {setBusy(false)}
  }
  const actions=m.contributes.actions ?? []
  const risks=new Set<AgentGrant>(['read',...actions.map(a=>a.risk)])
  const canCancel=m.contributes.jobs?.some(j=>j.timeoutSeconds)
  if (m.contributes.settings?.length || canCancel) risks.add('write')
  async function save() {
    setBusy(true)
    setError('')
    try {
      const current=links.filter(link=>link.consumer===plugin.digest && state.plugins.some(target=>
        target.digest===link.provider && m.contributes.imports?.some(i=>i.id===link.id && i.plugin===target.manifest.id)))
      await mutate(pluginPath(m.id)+'/permissions','PUT',{revision,revoked,agent,blockedOrigins,sandbox,links:current},{'x-pc-confirm':'permissions'})
      close()
      notify(blocked ? '已保存权限，插件已停用' : '已保存「'+m.name+'」的权限')
    } catch (err) { setError(messageOf(err)) }
    finally { setBusy(false) }
  }
  return <Modal title={m.name+' · 权限'} close={close} busy={busy}>
    <div className="modal-body access">
      <h3>插件权限</h3>
      <p className="panel-note">安装时默认开启。关闭必需权限会停用插件。</p>
      {required.map(key=><div className="field" key={key}>
        <div>{permissions[key]}<small>{descriptions[key]}</small></div>
        <Toggle label={permissions[key]} checked={!revoked.includes(key)} disabled={busy}
          onChange={on=>setRevoked(on?revoked.filter(k=>k!==key):[...revoked,key])}/>
      </div>)}
      {!required.length && <p className="panel-note">未申请可用的后端权限。</p>}
      {!!(m.contributes.pages?.length || m.contributes.widgets?.length) && <div className="field">
        <div>隔离视图<small>{m.sandbox?'插件要求在独立框架中运行。':'开启后限制页面访问工作台和本机接口。旧插件可能需要重新打包，保存后请刷新已打开的标签页。'}</small></div>
        <Toggle label="隔离视图" checked={!!m.sandbox||sandbox} disabled={busy||!!m.sandbox} onChange={setSandbox}/>
      </div>}
      {!!(m.permissions.includes('reminders')||m.contributes.jobs?.length) && <div className="field">
        <div>桌面通知<small>本浏览器立即生效。工作台打开时显示标题和正文，更新插件后需重新开启。</small></div>
        <Toggle label="桌面通知" checked={desktop} disabled={busy || !window.Notification} onChange={on=>{
          setError('')
          void setDesktop(plugin,on).then(()=>setAlerts(on)).catch(e=>setError(messageOf(e)))
        }}/>
      </div>}
      {!!m.contributes.imports?.length && <><h3>读取其他插件</h3>
        <p className="panel-note">首次安装时默认开启已就绪的服务。可逐项关闭，更新时可选择保留兼容项。</p>
        {m.contributes.imports.map(i=>{
          const target=state.plugins.find(p=>p.manifest.id===i.plugin)
          const service=target?.manifest.contributes.services?.find(s=>s.id===i.service)
          const checked=!!service && links.some(l=>l.id===i.id && l.consumer===plugin.digest && l.provider===target?.digest)
          return <div key={i.id} className="field">
            <div>{target?.manifest.name??i.plugin} · {service?.title??i.service}
              <small>{i.plugin} / {i.service} · {service?.resource??service?.file??'尚未安装此服务'}</small></div>
            <Toggle label={'授权读取 '+i.id} checked={checked} disabled={busy||!service} onChange={on=>{
              const next=links.filter(l=>l.id!==i.id)
              if (on && target) next.push({id:i.id,consumer:plugin.digest,provider:target.digest})
              setLinks(next)
            }}/>
          </div>
        })}
      </>}
      {blocked && <p className="warning" role="status">撤销必需权限会停用插件并暂停相关自动化。数据和布局保留，恢复授权后需手动启用。</p>}
      {usage && <><h3>插件存储</h3>
        <p className="panel-note">{usage.files} 个附件 · {size(usage.fileBytes)}，{usage.records} 条记录 · {size(usage.recordBytes)}</p>
        <div className="field"><div>缓存 · {size(usage.cacheBytes)}<small>共用 {size(usage.fileBytes+usage.recordBytes+usage.cacheBytes)} / {size(usage.quota)}</small></div>
          {m.permissions.includes('files') && <button className="btn" disabled={!plugin.enabled || changed || busy || !usage.cacheBytes} onClick={clearCache}>清除缓存</button>}
        </div></>}
      {m.network && <>
        <h3>联网用途与地址</h3>
        {m.network.purpose && <p>{m.network.purpose}</p>}
        <p className="panel-note">关闭单个地址仅阻止该协议、主机和端口的组合。要禁止所有访问，请撤销网络权限。</p>
        {m.network.realtime && <p className="panel-note">允许使用流式请求、服务器推送和 WebSocket。</p>}
        {origins(m.network).map(o=><div className="field" key={o}>
          <div>{o}<small>{m.network?.localOrigins?.includes(o)?'本机或局域网':'预计访问'}{o.startsWith('http:')?' · 明文传输':''}</small></div>
          <Toggle label={'允许访问 '+o} checked={!blockedOrigins.includes(o)} disabled={busy || revoked.includes('network')}
            onChange={on=>setBlocked(on?blockedOrigins.filter(k=>k!==o):[...blockedOrigins,o])}/>
        </div>)}
        <h3>凭据与会话</h3>
        <p className="panel-note">凭据仅保存在本机，不随备份导出。留空保留原值，保存会清除关联会话，未分组的凭据会清除全部会话。{changed && '请先保存权限。'}</p>
        {m.network.secrets?.map(s=>s.oauth?<div className="vault-row" key={s.id}>
          <div className="quick-field"><span>{s.title} · {status?.configured.includes(s.id)?
            (status.expires?.[s.id]??Infinity)<=Date.now()?'已过期':'已授权':'未授权'}</span>
            <small>登录地址 {new URL(s.oauth.authorizeUrl).origin} · 令牌仅发送至 {s.origin}</small>
            <small>申请范围 {s.oauth.scopes.join('、') || '默认'}</small>
          </div>
          <button className="btn" disabled={busy || changed || !plugin.enabled || blockedOrigins.includes(s.origin) ||
            blockedOrigins.includes(new URL(s.oauth.tokenUrl).origin)} onClick={()=>login(s.id)}>授权登录</button>
          {status?.configured.includes(s.id) && <button className="btn" disabled={busy || changed} onClick={()=>vault({key:s.id,value:null})}>清除授权</button>}
        </div>:<div className="vault-row" key={s.id}>
          <label className="quick-field"><span>{s.title}<small>{status?.configured.includes(s.id)?'已设置':'未设置'} · {s.origin}</small></span>
            <input className="text-input" type="password" autoComplete="new-password" aria-label={s.title} maxLength={4096}
              value={Object.hasOwn(values,s.id)?values[s.id]:''} disabled={busy || changed} onChange={e=>setValues({...values,[s.id]:e.target.value})}/>
          </label>
          {status?.configured.includes(s.id) && <button className="btn" disabled={busy || changed} onClick={()=>vault({key:s.id,value:null})}>删除凭据</button>}
        </div>)}
        {m.network.secrets?.some(s=>!s.oauth) && <button className="btn primary" disabled={busy || changed || !filled.length}
          onClick={()=>vault({values:Object.fromEntries(filled)})}>保存凭证</button>}
        {status && <div className="field"><div>本地会话 · {status.sessions}</div>
          <button className="btn" disabled={busy || changed || !status.sessions} onClick={()=>vault({clearSessions:true})}>清除会话</button>
        </div>}
        {!!status?.log.length && <details><summary>近期网络访问（{status.log.length}）</summary>
          {status.log.map((l,i)=><p className="panel-note" key={i}>{new Date(l.time).toLocaleString()} · {l.method} {l.origin} · {l.status ?? l.error ?? '请求中'}</p>)}
        </details>}
      </>}
      <DiagnosticsPanel id={m.id}/>
      <h3>Agent 访问</h3>
      {Array.from(risks).map(key=>{
        const items=actions.filter(a=>a.risk===key).map(a=>a.title)
        if (key==='write' && m.contributes.settings?.length) items.push('修改设置')
        if (key==='write' && canCancel) items.push('取消本次独立任务')
        return <div className="field" key={key}>
          <div>{grants[key]}<small>{key==='read'?'关闭后隐藏插件并禁止调用':items.join('、')}</small></div>
          <Toggle label={grants[key]} checked={agent.includes(key)} disabled={busy || (!reading && key!=='read')}
            onChange={on=>setAgent(on?[...agent,key]:key==='read'?[]:agent.filter(k=>k!==key))}/>
        </div>
      })}
      <p className="panel-note">仅限制 CLI 和 MCP 的插件调用。MCP 仍受连接模式和确认要求限制。</p>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
    <footer className="modal-footer">
      <button className="btn" disabled={busy} onClick={close}>取消</button>
      <button className="btn primary" disabled={busy || !changed} onClick={save}>{blocked && plugin.enabled?'保存并停用':'保存权限'}</button>
    </footer>
  </Modal>
}

export function NetworkDetails({policy,previous}:{policy?:NetworkPolicy;previous?:NetworkPolicy}) {
  if (!policy) return null
  return <>
    <div><dt>联网范围</dt><dd>{networkNotice}</dd></div>
    {policy.purpose && <div><dt>联网用途</dt><dd>{policy.purpose}</dd></div>}
    {origins(policy).map(o=><div key={o}><dt>{policy.localOrigins?.includes(o)?'本机或局域网':'预计访问'}</dt>
      <dd>{o}{o.startsWith('http:')?'（明文）':''}{previous && !origins(previous).includes(o) && <strong> · 新增地址</strong>}</dd></div>)}
    {policy.realtime && <div><dt>实时连接</dt><dd>流式请求、服务器推送和 WebSocket</dd></div>}
    {!!policy.secrets?.length && <div><dt>响应内容</dt><dd>插件能读取服务回传的凭据或会话信息。</dd></div>}
    {policy.secrets?.map(s=><div key={s.id}><dt>{s.title}</dt><dd>{s.oauth ? <>在 {new URL(s.oauth.authorizeUrl).origin} 使用 OAuth 登录，申请范围 {s.oauth.scopes.join('、') || '默认'}。 </> : '手动填写。'}宿主仅向 {s.origin} 注入凭据</dd></div>)}
  </>
}
