import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { AgentMode, McpConfig } from '@pc/protocol'
import { Modal, Skeleton } from './components'
import { messageOf, request } from './system'

const modes:Record<AgentMode,string>={
  read:'只开放查询和预览。已启用插件的数据会提供给接入的客户端。',
  write:'允许客户端在预览后执行普通写入，可能触发自动化。禁止删除、外发和系统操作。',
  confirm:'包括删除、外发和系统操作。每次写入都需要你在客户端表单中确认，不支持表单的客户端只能查询和预览。'
}

function snippet(config:McpConfig,mode:AgentMode,format:string) {
  const original=config.mcpServers['personal-center']
  const server={...original,args:[original.args[0],'--mode',mode]}
  if(format==='json') return JSON.stringify({mcpServers:{'personal-center':server}},null,2)
  return ['[mcp_servers.personal-center]','command = '+JSON.stringify(server.command),
    'args = '+JSON.stringify(server.args),'env = { PC_PORT = '+JSON.stringify(server.env.PC_PORT)+' }'].join('\n')
}

export function McpSetup({close}:{close:()=>void}) {
  const [config,setConfig]=useState<McpConfig>()
  const [format,setFormat]=useState('toml')
  const [mode,setMode]=useState<AgentMode>('read')
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const [copied,setCopied]=useState('')
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    let current=true
    setError('')
    request<McpConfig>('/agent/mcp').then(value=>{if(current) setConfig(value)})
      .catch(e=>{if(current)setError(messageOf(e))})
    return ()=>{current=false}
  },[attempt])
  const text=config?snippet(config,mode,format):''
  async function copy(){
    try {
      await navigator.clipboard.writeText(text)
      setCopied(text)
      setFailed(false)
    } catch {setFailed(true)}
  }
  return <Modal title="接入 MCP" wide close={close}>
    <div className="modal-body mcp-setup">
      {error?<p className="error" role="alert">{error} <button className="link" onClick={()=>setAttempt(n=>n+1)}>重试</button></p>
        :!config?<Skeleton/>:<>
          <div className="mcp-choices">
            <label>配置格式<select className="text-input" value={format} onChange={e=>{setFormat(e.target.value);setCopied('')}}>
              <option value="toml">Codex · TOML</option><option value="json">通用 JSON</option>
            </select></label>
            <label>访问模式<select className="text-input" value={mode} onChange={e=>{setMode(e.target.value as AgentMode);setCopied('')}}>
              <option value="read">只读</option><option value="write">普通写入</option><option value="confirm">逐次确认</option>
            </select></label>
          </div>
          <p role="status" className={mode==='read'?'panel-note':'warning'}>{modes[mode]}</p>
          <pre tabIndex={0} aria-label="MCP 配置">{text}</pre>
          <p className="panel-note">将配置合并到{format==='toml'?<span> Codex 的 <code>config.toml</code> </span>:'客户端的 MCP 配置'}中，重新加载客户端。保持本地服务运行，可在项目目录执行 <code>node apps/cli/main.ts mcp-check</code> 检查连接。</p>
          {failed && <p className="error" role="alert">无法访问剪贴板，请选中上方配置手动复制。</p>}
        </>}
    </div>
    <footer className="modal-footer">
      <button className="btn" type="button" onClick={close}>完成</button>
      <button className="btn primary" type="button" disabled={!text} onClick={copy}>
        {text && copied===text?<><Check/>已复制</>:<><Copy/>复制配置</>}
      </button>
    </footer>
  </Modal>
}
