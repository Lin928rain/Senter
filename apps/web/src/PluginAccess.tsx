import { useState } from 'react'
import { defaultAccess, missingAccess, type AgentGrant, type PluginInfo } from '@pc/protocol'
import { Modal, Toggle } from './components'
import { messageOf, pluginPath, useSystem } from './system'

export const permissions = {
  storage:'本地数据存储', system:'系统指标', network:'网络访问（未开放）', filesystem:'文件系统（未开放）'
}
const descriptions = {
  storage:'仅可读写该插件自己的数据',
  system:'处理器、内存、平台和开机时长'
}
const grants = {
  read:'读取内容', write:'普通写入', destructive:'删除或覆盖', external:'对外发送', system:'系统操作'
}

export function PluginAccess({plugin,close}:{plugin:PluginInfo;close:()=>void}) {
  const {mutate,notify}=useSystem()
  const {manifest:m,revision}=plugin
  const initial=plugin.access ?? defaultAccess()
  const [revoked,setRevoked]=useState(initial.revoked)
  const [agent,setAgent]=useState(initial.agent)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const reading=agent.includes('read')
  const required=m.permissions.filter(key=>key==='storage' || key==='system')
  const blocked=missingAccess({...plugin,access:{revoked,agent}})
  const changed=revoked.length!==initial.revoked.length || revoked.some(k=>!initial.revoked.includes(k)) ||
    agent.length!==initial.agent.length || agent.some(k=>!initial.agent.includes(k))
  const actions=m.contributes.actions ?? []
  const risks=new Set<AgentGrant>(['read',...actions.map(a=>a.risk)])
  if (m.contributes.settings?.length) risks.add('write')
  async function save() {
    setBusy(true)
    setError('')
    try {
      await mutate(pluginPath(m.id)+'/permissions','PUT',{revision,revoked,agent},{'x-pc-confirm':'permissions'})
      close()
      notify(blocked ? '已保存权限，插件已停用' : '已保存「'+m.name+'」的权限')
    } catch (err) { setError(messageOf(err)) }
    finally { setBusy(false) }
  }
  return <Modal title={m.name+' · 权限'} close={close} busy={busy}>
    <div className="modal-body access">
      <h3>插件后端</h3>
      {required.map(key=><div className="field" key={key}>
        <div>{permissions[key]}<small>{descriptions[key]}</small></div>
        <Toggle label={permissions[key]} checked={!revoked.includes(key)} disabled={busy}
          onChange={on=>setRevoked(on?revoked.filter(k=>k!==key):[...revoked,key])}/>
      </div>)}
      {!required.length && <p className="panel-note">未申请本地数据或系统指标。</p>}
      <p className="panel-note">后端无法联网、访问本机文件或执行命令。插件页面与工作台同源，只安装可信插件。</p>
      {blocked && <p className="warning" role="status">撤销必需权限会停用插件并暂停相关自动化。数据和布局保留，恢复授权后需手动启用。</p>}
      <h3>Agent 访问</h3>
      {Array.from(risks).map(key=>{
        const items=actions.filter(a=>a.risk===key).map(a=>a.title)
        if (key==='write' && m.contributes.settings?.length) items.push('修改设置')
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
