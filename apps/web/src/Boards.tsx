import { createPortal } from 'react-dom'
import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronDown, Pencil, Plus, Trash2 } from 'lucide-react'
import type { Dashboard } from '@pc/protocol'
import { Modal } from './components'
import { goto, messageOf, useSystem } from './system'

export const boardPath = (id: string) => id === 'home' ? '' : 'home/' + id

export function Boards({ board }: { board: Dashboard }) {
  const { state, mutate } = useSystem()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Dashboard>()
  const [removing, setRemoving] = useState<Dashboard>()
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  function reset() {
    setEditing(undefined)
    setRemoving(undefined)
    setName('')
    setError('')
  }
  function close() { reset(); setOpen(false) }
  function select(id: string) { close(); goto(boardPath(id)) }
  async function change(action: 'create' | 'up' | 'down' | 'rename' | 'delete', target?: Dashboard) {
    setBusy(true)
    setError('')
    try {
      if (!target) {
        const id = crypto.randomUUID()
        await mutate('/dashboards', 'POST', {id, name})
        select(id)
      } else {
        await mutate('/dashboards/' + target.id, action === 'delete' ? 'DELETE' : 'PUT',
          {action, revision:target.revision, name})
        if (action === 'delete' && target.id === board.id) select('home')
        else reset()
      }
    } catch(e) { setError(messageOf(e)) }
    finally { setBusy(false) }
  }
  return <>
    <button className="board-switch" aria-label="切换主页" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <span>{board.name}</span><ChevronDown size={16}/>
    </button>
    {open && createPortal(<Modal title="管理主页" close={close} busy={busy}>
      <div className="modal-body board-list">
        {state.dashboards.map((item,i) => <div className="board-row" key={item.id}>
          <button className="board-name" disabled={busy} aria-current={board.id === item.id ? 'page' : undefined} onClick={() => select(item.id)}>
            <span>{item.name}</span>{board.id === item.id && <Check size={16}/>}
          </button>
          <button className="icon-btn" aria-label={'上移 ' + item.name} title="上移" disabled={busy || !i} onClick={() => change('up', item)}><ArrowUp/></button>
          <button className="icon-btn" aria-label={'下移 ' + item.name} title="下移" disabled={busy || i === state.dashboards.length-1} onClick={() => change('down', item)}><ArrowDown/></button>
          <button className="icon-btn" aria-label={'重命名 ' + item.name} title="重命名" disabled={busy}
            onClick={() => { reset(); setEditing(item); setName(item.name) }}><Pencil/></button>
          <button className="icon-btn danger" aria-label={'删除 ' + item.name} title={item.id === 'home' ? '默认主页不能删除' : '删除'}
            disabled={busy || item.id === 'home'} onClick={() => { reset(); setRemoving(item) }}><Trash2/></button>
        </div>)}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      {removing ? <>
        <p className="modal-body">删除「{removing.name}」和其中的 {removing.widgets.length} 张磁贴？插件数据会保留，主页布局无法恢复。</p>
        <footer className="modal-footer"><button className="btn" disabled={busy} onClick={reset}>取消</button>
          <button className="btn destructive" disabled={busy} onClick={() => change('delete', removing)}>确认删除</button></footer>
      </> : <form className="modal-footer board-form" onSubmit={e => { e.preventDefault(); void change(editing ? 'rename' : 'create', editing) }}>
        <input required maxLength={40} className="text-input" aria-label="主页名称" placeholder="新主页名称" value={name} onChange={e => setName(e.target.value)}/>
        {editing && <button className="btn" type="button" disabled={busy} onClick={reset}>取消</button>}
        <button className="btn primary" disabled={busy || !name.trim()}>{editing ? '保存名称' : <><Plus/>新建主页</>}</button>
      </form>}
    </Modal>, document.body)}
  </>
}
