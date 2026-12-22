import { useState } from 'react'
import { McpSetup } from './McpSetup'
import { Automations } from './Automations'
import { Plug, Workflow, Blocks, DatabaseBackup, Terminal, Copy, Palette, Check, ChevronDown, List } from 'lucide-react'
import { active, type PluginInfo } from '@pc/protocol'
import { Fields, Header, Modal, PluginIcon, SaveButton } from './components'
import { messageOf, pluginPath, useSystem } from './system'
import { Backups } from './Backups'
import { Plugins } from './Plugins'
import { Appearance } from './Appearance'

function PluginSettings({ plugin }: { plugin: PluginInfo }) {
  const { mutate, notify } = useSystem()
  const [settings, setSettings] = useState(plugin.settings)
  const [busy, setBusy] = useState(false)
  const saved = JSON.stringify(plugin.settings) === JSON.stringify(settings)
  async function save() {
    if (busy) return
    setBusy(true)
    try {
      await mutate(pluginPath(plugin.manifest.id) + '/settings', 'PUT', { revision: plugin.revision, settings })
      notify('插件设置已保存')
    } catch (error) { notify(messageOf(error), true) }
    finally { setBusy(false) }
  }
  return <form onSubmit={e => { e.preventDefault(); void save() }}>
    <div className="panel-head"><h2>{plugin.manifest.name}</h2><SaveButton busy={busy} disabled={saved} label="保存设置"/></div>
    <p className="panel-note">应用于该插件的页面和所有磁贴。</p>
    <div className="card"><Fields fields={plugin.manifest.contributes.settings!} values={settings}
      change={(key, value) => setSettings({ ...settings, [key]: value })}/></div>
  </form>
}

const riskNames={write:'写入',destructive:'破坏性',system:'系统',external:'外发'}
function Agent() {
  const { state, notify } = useSystem()
  const [copied, setCopied] = useState(false)
  const [setup,setSetup]=useState(false)
  const [filter,setFilter]=useState('')
  const command = 'node apps/cli/main.ts catalog'
  const capable = state.plugins.filter(p => active(p) && (p.access?.agent.includes('read') ?? true) &&
    (p.manifest.contributes.actions?.length || p.manifest.contributes.resources?.length))
  const query=filter.trim().toLowerCase()
  const results=capable.map(({manifest:m,access})=>{
    const items=[
      ...(m.contributes.resources??[]).map(cap=>({cap,risk:undefined})),
      ...(m.contributes.actions??[]).filter(a=>!access || access.agent.includes(a.risk)).map(cap=>({cap,risk:cap.risk}))
    ].filter(({cap})=>[m.id,m.name,cap.id,cap.title,cap.description].join(' ').toLowerCase().includes(query))
    return {m,items}
  }).filter(r=>r.items.length)
  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2200)
    } catch { notify('浏览器未允许复制，请手动选择命令', true) }
  }
  return <>
    <div className="panel-head"><h2>Agent 接口</h2>
      <button className="btn primary" onClick={()=>setSetup(true)}><Plug/>接入 MCP</button>
    </div>
    {setup && <McpSetup close={()=>setSetup(false)}/>}
    <p className="panel-note">用 <code>$personal-center</code> 查询插件能力，或在项目根目录运行</p>
    <div className="cmd"><Terminal size={16}/><code>{command}</code><button className="icon-btn" onClick={copy} aria-label="复制命令" title="复制命令">
      {copied ? <Check className="checked"/> : <Copy/>}<span role="status" className="sr-only">{copied && '已复制'}</span></button></div>
    {state.plugins.some(p=>active(p) && p.access && (!p.access.agent.includes('read') ||
      p.manifest.contributes.actions?.some(a=>!p.access!.agent.includes(a.risk)))) &&
      <p className="panel-note">部分能力已关闭，可在<a className="link" href="#/settings">插件管理</a>中调整权限。</p>}
    {capable.length === 0 && <div className="uninstalled"><h3>暂时没有已注册的能力</h3>
      <a className="link" href="#/settings">前往插件管理</a></div>}
    {!!capable.length && <div className="agent-filter">
      <h3>插件能力</h3>
      <input type="search" className="text-input" aria-label="筛选插件能力" placeholder="按名称或 ID 筛选" value={filter} onChange={e=>setFilter(e.target.value)}/>
    </div>}
    {!!capable.length && !results.length && <p role="status" className="empty-list">没有匹配的能力</p>}
    {results.map(({m,items}) => <div key={m.id} className="card capabilities">
      <h3>{m.name}<small>{m.id}</small></h3>
      {items.map(({cap,risk}) =>
        <details key={(risk?'action/':'resource/') + cap.id}>
          <summary><span className={risk && risk!=='write'?'agent-risk':''}>{risk?riskNames[risk]:'读取'}</span>
            <strong>{cap.title}</strong><code>{cap.id}</code><ChevronDown size={16}/></summary>
          <div className="schema"><p>{cap.description}</p>
            <pre tabIndex={0}>{JSON.stringify(cap, null, 2)}</pre>
          </div>
        </details>)}
    </div>)}
  </>
}

export function Settings({ section, id }: { section?: string; id?: string }) {
  const { state } = useSystem()
  const configured = state.plugins.filter(p => active(p) && p.manifest.contributes.settings?.length)
  const plugin = section === 'plugin' && configured.find(p => p.manifest.id === id)
  const current = plugin ? 'plugin' : section === 'automations' || section === 'backup' || section === 'agent' || section === 'preferences' ? section : 'plugins'
  const [directory, setDirectory] = useState(false)
  const nav = <nav aria-label="设置导航" className="settings-nav" onClick={e => {
    if ((e.target as Element).closest('a')) setDirectory(false)
  }}>
        <a href="#/settings" aria-current={current === 'plugins' ? 'page' : undefined}><Blocks/><span>插件管理</span></a>
        <a href="#/settings/preferences" aria-current={current === 'preferences' ? 'page' : undefined}><Palette/><span>外观与首页</span></a>
        <a href="#/settings/automations" aria-current={current === 'automations' ? 'page' : undefined}><Workflow/><span>自动化</span></a>
        <a href="#/settings/backup" aria-current={current === 'backup' ? 'page' : undefined}><DatabaseBackup/><span>备份与恢复</span></a>
        <a href="#/settings/agent" aria-current={current === 'agent' ? 'page' : undefined}><Terminal/><span>Agent 接口</span></a>
        {configured.length > 0 && <h3>插件设置</h3>}
        {configured.map(p => <a key={p.manifest.id} title={p.manifest.name} href={'#/settings/plugin/' + p.manifest.id}
          aria-current={p === plugin ? 'page' : undefined}><PluginIcon name={p.manifest.icon} size={16}/><span>{p.manifest.name}</span></a>)}
      </nav>
  return <>
    <Header title="设置"><button className="btn settings-open" onClick={() => setDirectory(true)}><List/>设置目录</button></Header>
    <div className="settings-layout">
      <div className="settings-index">{nav}</div>
      {directory && <Modal title="设置目录" close={() => setDirectory(false)}>{nav}</Modal>}
      <div className="scroll settings-main" key={current + (id ?? '')}>
        <div className="panel">
          {plugin ? <PluginSettings key={plugin.manifest.id + JSON.stringify(plugin.settings)} plugin={plugin}/> :
            current === 'automations' ? <Automations/> : current === 'preferences' ? <Appearance/> : current === 'agent' ? <Agent/> : current === 'backup' ? <Backups/> : <Plugins/>}
        </div>
      </div>
    </div>
  </>
}
