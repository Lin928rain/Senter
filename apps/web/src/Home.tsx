import { Activity, useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Check, CircleOff, Ellipsis, LayoutDashboard, Plus, Puzzle, Trash2, Undo2, CopyPlus, ChevronRight, Scaling, X } from 'lucide-react'
import { COLUMNS, layoutFor, MAX_WIDGETS, active, defaults, firstSpace, sameSize, sameSlot } from '@pc/protocol'
import { GAP, STEP, compact, join, move, moveCompact, place, remove, reorder, resize, slots, split, type Preview } from './layout'
import { textControl, useGesture, type Point } from './gestures'
import { StackNav, TileMenu } from './TileTools'
import type { SearchHit, Dashboard, Instance, Options, PluginInfo, Widget } from '@pc/protocol'
import { useSystem, messageOf } from './system'
import { Fields, Header, Modal, PluginIcon, SaveButton } from './components'
import { PluginView } from './PluginView'
import { Boards } from './Boards'
import { FlowOptions, Placement } from './Placement'

type TileStyle = CSSProperties & { [name: `--${string}`]: string | number | undefined }

function LayoutSample() {
  return <svg aria-hidden className="layout-sample" viewBox="0 0 144 96" fill="none" strokeWidth="1.5">
    <path d="M0 8h144M0 88h144M16 0v96M128 0v96" stroke="var(--line)"/>
    <g fill="var(--surface)" stroke="var(--control)">
      <rect x="16" y="8" width="112" height="32" rx="4"/>
      <rect x="16" y="48" width="52" height="40" rx="4"/>
    </g>
    <path d="M28 20h30M28 28h56M28 60h14M28 68h26" stroke="var(--control)" strokeLinecap="round"/>
    <rect x="76" y="48" width="52" height="40" rx="4" stroke="var(--accent)" strokeDasharray="4 3" fill="var(--accent-bg)"/>
    <path d="M94 68h16M102 60v16" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round"/>
  </svg>
}

function Empty({ available, open }: { available: boolean; open: () => void }) {
  const { updatePreferences } = useSystem()
  return <div className="empty-home">
    <LayoutSample/>
    <h2>首页还是空的</h2>
    <p>{available ? '选择已安装插件提供的磁贴。' : '安装插件后，就能把常用功能添加到首页。'}</p>
    {available ? <button className="btn primary" onClick={open}><Plus/>选择磁贴</button> :
      <a className="btn primary" href="#/settings"><Puzzle/>安装插件</a>}
    <button className="link hide-hint" onClick={() => updatePreferences({ hint: false })}>隐藏提示</button>
  </div>
}

function Picker({ plugins, add, close, busy, error }: {
  plugins: PluginInfo[]; add: (plugin: PluginInfo, widget: Widget) => void
  close: () => void; busy: boolean; error: string
}) {
  return <Modal title="添加磁贴" close={close} busy={busy}>
    {!plugins.length && <div className="picker-empty">
      <LayoutSample/><h3>还没有可用的磁贴</h3><p>请先安装或启用提供磁贴的插件。</p>
      <a href="#/settings" className="btn primary"><Puzzle/>前往插件管理</a>
    </div>}
    <div className="picker-body">
      {plugins.map(plugin => <section key={plugin.manifest.id}>
        <h3><PluginIcon name={plugin.manifest.icon} size={16}/>{plugin.manifest.name}</h3>
        {plugin.manifest.contributes.widgets!.map(widget =>
          <button className="picker-option" key={widget.id} disabled={busy} onClick={() => add(plugin, widget)}>
            <span><strong>{widget.title}</strong><small>{widget.description}</small></span>
            <small aria-label="默认尺寸">{widget.size.join(' × ')}</small>
            <Plus size={16}/>
          </button>)}
      </section>)}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
    {plugins.length > 0 && <footer className="modal-footer"><a href="#/settings" className="link"><Puzzle size={16}/>前往插件管理<ChevronRight size={15}/></a></footer>}
  </Modal>
}

function Config({ instance, definition, save, close, busy, error }: {
  instance: Instance; definition: Widget; save: (values: Options, title?: string) => void; close: () => void; busy: boolean; error: string
}) {
  const [config, setConfig] = useState(instance.config)
  const [title, setTitle] = useState(instance.title ?? '')
  return <Modal title="磁贴设置" close={close} busy={busy}>
    <form onSubmit={e => { e.preventDefault(); save(config, title.trim() || undefined) }}>
      <div className="modal-body">
        <label className="field">
          <span><strong>磁贴名称</strong><small>填写后显示在磁贴底部，留空隐藏</small></span>
          <input className="text-input" aria-label="磁贴名称" maxLength={40} placeholder="可选"
            value={title} onChange={event => setTitle(event.target.value)}/>
        </label>
        <Fields fields={definition.config ?? []} values={config} change={(key, value) => setConfig({ ...config, [key]: value })}/>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer">
        <button type="button" className="btn" onClick={close}>取消</button><SaveButton busy={busy}/>
      </footer>
    </form>
  </Modal>
}

const getWidget = (plugin: PluginInfo | undefined, instance: Instance) =>
  plugin?.manifest.contributes.widgets?.find(widget => widget.id === instance.type)

export function Home({ board, target }: { board: Dashboard; target?: SearchHit }) {
  const { state, mutate, notify, preferences } = useSystem()
  const [draft, setDraft] = useState<Dashboard>()
  const [picker, setPicker] = useState(false)
  const [editing, setEditing] = useState<Instance>()
  const [expanded,setExpanded] = useState<string[]>([])
  const [options,setOptions] = useState<Instance>()
  const [placing, setPlacing] = useState<Instance>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [menu, setMenu] = useState<{id:string; point:Point}>()
  const closeMenu = useCallback(()=>setMenu(undefined),[])
  const [joining, setJoining] = useState<Instance>()
  const [faces, setFaces] = useState<Record<string,string>>({})
  const [drag, setDrag] = useState<Preview & {id:string; resizing:boolean; extent:number; candidate?:Instance}>()
  const [slide, setSlide] = useState<{from:string;to:string;direction:number;offset:number}>()
  useLayoutEffect(()=>{
    if (!slide) return
    // A second interaction, a hidden tab or a motion preference change can cancel animationend.
    const timer = window.setTimeout(()=>setSlide(undefined),350)
    return ()=>window.clearTimeout(timer)
  },[slide])
  const [width, setWidth] = useState(0)
  const grid = useRef<HTMLDivElement>(null)
  const focusLayer = useRef<string | null>(null)
  useLayoutEffect(()=>{
    const id = focusLayer.current
    if (!id) return
    focusLayer.current = null
    grid.current?.querySelector<HTMLElement>(`[data-instance="${CSS.escape(id)}"]`)?.focus({preventScroll:true})
  },[faces])
  const bind = useGesture()
  useLayoutEffect(() => {
    const el = grid.current!
    const measure = () => setWidth(el.clientWidth)
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [])
  const pitch = (width + GAP) / COLUMNS
  const dashboard = draft ?? board
  const widgets = dashboard.widgets
  const byId = new Map(state.plugins.map(p => [p.manifest.id, p]))
  const choices = state.plugins.filter(p => active(p) && p.manifest.contributes.widgets?.length)
  const configured = editing && getWidget(byId.get(editing.pluginId), editing)
  const shown = drag?.items ?? widgets
  const projection = layoutFor(shown, state.plugins, width, !!draft, expanded)
  const { mode, total } = projection
  const narrow = mode !== 'wide'
  useLayoutEffect(() => { setOptions(undefined); setPlacing(undefined); setExpanded([]) }, [mode])
  // Anchor the first visible slot while switching between differently packed rows.
  const previous = useRef(projection)
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = projection
    const canvas = grid.current?.parentElement
    if (!canvas || before.width === width || !before.width || !canvas.scrollTop || drag) return
    const anchor = before.boxes.filter(b => b.height && b.y+b.height > canvas.scrollTop)
      .sort((a,b) => a.y-b.y || a.x-b.x)[0]
    const after = anchor && projection.boxes.find(b => b.ids.includes(anchor.ids[0]))
    if (after?.height) canvas.scrollTop += after.y - anchor.y
  }, [projection, width, drag])
  const original = drag ? layoutFor(widgets, state.plugins, width, true) : projection
  const boxFor = (item:Instance, layout = projection) => layout.boxes.find(box => box.ids.includes(item.id))!
  const handled = useRef<SearchHit>(undefined)
  useLayoutEffect(()=>{
    if (!target || !width || handled.current===target || drag) return
    handled.current=target
    if (target.kind==='host') {
      if (target.ref==='add') setPicker(true)
      if (target.ref==='edit') setDraft(board)
    }
    if (target.kind!=='widget') return
    const item=widgets.find(w=>w.id===target.ref)
    if (!item) return notify('磁贴已移除',true)
    if (item.stackId) setFaces(old=>({...old,[item.stackId!]:item.id}))
    const box=boxFor(item)
    if (box.collapsed) setExpanded(old=>[...old,item.stackId ?? item.id])
    if (box.hidden) {
      setDraft(board)
      notify('磁贴在当前尺寸下隐藏，已进入编辑布局')
    }
    requestAnimationFrame(()=>{
      const tile=grid.current?.querySelector<HTMLElement>('[data-instance="'+CSS.escape(item.id)+'"]')
      tile?.focus({preventScroll:true})
      tile?.scrollIntoView({block:'center'})
    })
  },[target,width,drag])
  const order = narrow ? compact(shown) : slots(shown)
  const layers = (item:Instance) => shown.filter(a => sameSlot(a,item))
  const face = (item:Instance) => layers(item).find(a=>a.id===faces[item.stackId!]) ?? layers(item)[0]
  const name = (item:Instance) => item.title ?? getWidget(byId.get(item.pluginId),item)?.title ?? item.type
  const compatible = (item:Instance) => order.filter(a => !sameSlot(a,item) && sameSize(a,item))
  const context = widgets.find(a => a.id === menu?.id)
  function minimum(item:Instance):[number,number] {
    return layers(item).reduce<[number,number]>(([x,y],a) => {
      const [w,h] = getWidget(byId.get(a.pluginId),a)?.minSize ?? [1,2]
      return [Math.max(x,w), Math.max(y,h)]
    },[1,1])
  }
  function stage(items:Instance[]) { setDraft({...dashboard, widgets:items}) }
  function stack(source:Instance, target:Instance) {
    const items = join(widgets,source,target)
    const id = items.find(a=>a.id===source.id)!.stackId!
    setFaces(old=>({...old,[id]:source.id}))
    stage(items)
    setJoining(undefined)
  }
  function start(item:Instance, resizing:boolean) {
    setMenu(undefined)
    setSlide(undefined)
    setDraft(dashboard)
    const min = minimum(item)
    const canvas = grid.current!.parentElement!
    // Room to land below the old last row, fixed for this gesture to prevent runaway scrolling.
    const extent = Math.max(total,canvas.clientHeight) + (narrow ? 0 : Math.max(item.h*STEP,canvas.clientHeight*.75))
    const baseline = layoutFor(widgets, state.plugins, width, true)
    let preview:Preview = {items:widgets}
    let armed:Instance | undefined
    let timer = 0
    let lastCell = ''
    let painted = ''
    function paint() {
      // The floating layer follows the pointer directly. Only render a changed grid.
      const rendered = preview.target ? widgets : preview.items
      const key = [armed?.id,preview.target?.id,...rendered.map(a=>[a.x,a.y,a.w,a.h,a.compactOrder])].join('|')
      if (painted===key) return
      painted=key
      setDrag({id:item.id,resizing,extent,items:rendered,target:armed,candidate:preview.target})
    }
    return {
      move(dx:number, dy:number) {
        const cols = dx/pitch, rows = dy/STEP
        const key = narrow ? Math.round(dx)+'/'+Math.round(dy) : Math.round(cols*10)+'/'+Math.round(rows*10)
        if (key===lastCell) return
        lastCell = key
        const next = narrow ? moveCompact(widgets,item,dy,dx,baseline)
          : resizing ? {items:resize(widgets,item,item.w+Math.round(cols),item.h+Math.round(rows),min)}
          : move(widgets,item,item.x+cols,item.y+rows)
        const target = next.target
        if (target!==preview.target) {
          window.clearTimeout(timer)
          armed = undefined
          if (target) timer = window.setTimeout(()=>{ armed=target; paint() },300)
        }
        preview = next
        paint()
      },
      end(cancel:boolean) {
        window.clearTimeout(timer)
        setDrag(undefined)
        if (cancel) return
        if (armed) stack(item,armed)
        else stage(preview.items)
      }
    }
  }
  function bounds(item:Instance, layout=projection):TileStyle {
    const box = boxFor(item, layout)
    return {'--x':box.x+'px', '--y':box.y+'px', width:box.width, height:box.height}
  }
  const moving = drag && shown.find(a=>a.id===drag.id)
  function position(item:Instance):TileStyle {
    if (!drag || drag.id!==item.id || drag.resizing) return bounds(item)
    const origin = bounds(item,original)
    if (!drag.target) return origin
    const landing = bounds(drag.target)
    return {...origin,'--merge-x':landing['--x'],'--merge-y':landing['--y']}
  }
  function close() { setPicker(false); setEditing(undefined); setError('') }
  async function save(items: Instance[], message: string) {
    if (busy) return
    setBusy(true)
    try {
      await mutate('/dashboard', 'PUT', { ...dashboard, widgets: items })
      setDraft(undefined)
      close()
      notify(message)
    } catch (e) {
      if (picker || editing) setError(messageOf(e))
      else notify(messageOf(e), true)
    } finally { setBusy(false) }
  }

  function add(plugin: PluginInfo, widget: Widget, copy?: Instance) {
    const slot = firstSpace(widgets, copy ? [copy.w, copy.h] : widget.size)
    if (!slot || widgets.length >= MAX_WIDGETS) {
      if (picker) setError('首页没有足够的空间')
      else notify('首页没有足够的空间', true)
      return
    }
    const next = [...widgets, {
      ...slot, id: crypto.randomUUID(), pluginId: plugin.manifest.id, type: widget.id,
      title: copy?.title, config: copy?.config ?? defaults(widget.config)
    }]
    if (draft) setDraft({ ...draft, widgets: next })
    else void save(next, '已添加磁贴')
  }
  return <>
    <Header editing={!!draft} title={board.name ?? '首页'} heading={!draft && state.dashboards ? <Boards board={board}/> : undefined}>
      {draft ? <>
        {mode !== 'wide' && widgets.some(w => w.compactOrder !== undefined || w.responsive?.[mode]) &&
          <button className="btn compact-tool" aria-label="恢复自动排列" title="恢复当前布局和单、双列顺序" onClick={() => {
            stage(widgets.map(w => ({...w, compactOrder:undefined, responsive:{...w.responsive,[mode]:undefined}})))
            setExpanded([])
          }}><Undo2/><span>恢复自动排列</span></button>}
        <span className="edit-note">{narrow ? '拖动排序，停留叠放' : '拖动让位，对准同尺寸磁贴停留叠放，右下角缩放。'}</span>
        <button className="btn compact-tool" aria-label="取消" title="取消" disabled={busy} onClick={() => setDraft(undefined)}><X/><span>取消</span></button>
        <button className="btn primary compact-tool" aria-label="保存布局" title="保存布局" disabled={busy} onClick={() => save(widgets, '布局已保存')}><Check/><span>保存布局</span></button>
      </> : <>
        {widgets.length > 0 && <button className="btn compact-tool" aria-label="编辑布局" title="编辑布局" disabled={busy} onClick={() => setDraft(dashboard)}><LayoutDashboard/><span>编辑布局</span></button>}
        <button className="btn primary compact-tool" aria-label="添加磁贴" title="添加磁贴" onClick={() => setPicker(true)}><Plus/><span>添加磁贴</span></button>
      </>}
    </Header>
    <div className={'scroll canvas' + (preferences.dots || draft ? ' dots' : '') + (draft ? ' edit' : '')}
      style={{ '--step-x': (narrow ? 24 : pitch / Math.max(1, Math.round(pitch / (STEP/2)))) + 'px', '--step-y': STEP/2 + 'px' } as CSSProperties}>
      {!draft && !widgets.length && preferences.hint && <Empty available={!!choices.length} open={() => setPicker(true)}/>}
      <div ref={grid} className="grid-area" style={{height:drag?.extent ?? total}}>
        {moving && !drag.resizing && <div className="tile-ghost" style={bounds(drag.candidate ?? moving)}/>}
        {width>0 && (narrow ? order.flatMap(layers) : shown).map(item => {
          const plugin = byId.get(item.pluginId)
          const widget = getWidget(plugin, item)
          const available = active(plugin) && widget
          const members = layers(item)
          const index = members.findIndex(a=>a.id===item.id)
          const box = boxFor(item)
          const visible = face(item).id === item.id && (!!draft || !box.hidden)
          const collapsed = box.collapsed && !draft
          const lifted = drag?.id===item.id
          const entering = slide?.to===item.id && visible
          const leaving = slide?.from===item.id && !visible && members.some(a=>a.id===slide.to)
          function select(i:number, offset=0) {
            const id = members[(i+members.length)%members.length].id
            if (id===item.id) return
            if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
              setSlide({from:item.id,to:id,direction:i>index?1:-1,offset})
            }
            const focused = document.activeElement?.matches(':focus-visible') && document.activeElement.closest('.stack-nav,.tile')
            setFaces(old=>({...old,[item.stackId!]:id}))
            if (focused) focusLayer.current = id
          }
          const open = (point:Point) => setMenu({id:item.id,point})
          return <Activity key={item.id} mode={visible || leaving ? 'visible':'hidden'}>
            <div data-instance={visible?item.id:undefined} data-search-match={target?.kind==='widget' && target.ref===item.id || undefined}
              role="group" aria-label={name(item)} tabIndex={0}
              inert={leaving} aria-hidden={leaving || undefined}
              className={visible ? 'tile'+(lifted ? (drag.resizing?' resizing':' lifted') : '')+
                (lifted && drag.target?' merging':'')+(drag?.target && sameSlot(item,drag.target)?' stack-target':'')+
                (entering?' entering':'') : leaving ? 'tile-layer leaving' : 'tile-layer'}
              style={{...position(item), '--direction':slide?.direction,'--swipe-start':(slide?.offset ?? 0)+'px'} as TileStyle}
              {...bind({edit:!!draft, menu:open, drag:resizing=>start(item,resizing),
                swipe:item.stackId && !draft ? (direction,offset)=>select(index+direction,offset) : undefined})}
              onContextMenu={event=>{
                if ((event.target as Element).closest(textControl+',.tile-controls,.stack-nav')) return
                event.preventDefault()
                if ((event.nativeEvent as PointerEvent).pointerType==='touch') return
                if (!drag) open({x:event.clientX,y:event.clientY})
              }}
              onKeyDown={event=>{
                if (event.target!==event.currentTarget) return
                if (item.stackId && (event.key==='ArrowLeft' || event.key==='ArrowRight')) {
                  event.preventDefault()
                  select(index+(event.key==='ArrowLeft'?-1:1))
                }
                if (event.key==='ContextMenu' || (event.shiftKey && event.key==='F10') || event.key==='Enter') {
                  event.preventDefault()
                  const rect = event.currentTarget.getBoundingClientRect()
                  open({x:rect.left+16,y:rect.top+8})
                }
              }}>
              {collapsed && <button className="expand-tile" onClick={() => setExpanded(old => [...old,item.stackId ?? item.id])}>
                <PluginIcon name={plugin?.manifest.icon ?? 'blocks'} size={16}/><span>{name(item)}</span><ChevronRight size={16}/>
              </button>}
              <Activity mode={collapsed ? 'hidden' : 'visible'}>
              <div className="tile-body" inert={!!draft} onAnimationEnd={event=>{
                if (entering && event.animationName==='stack-in') setSlide(undefined)
              }}>
                {available ? <PluginView plugin={plugin!} definition={widget!} instance={item}/> :
                  <div className="problem"><CircleOff size={20}/>{plugin ? '插件不可用' : '插件已卸载'}<a href="#/settings" className="link">插件管理</a></div>}
              </div>
              {(item.title || item.stackId) && <div className="tile-footer">
                {item.title && <span className="tile-caption" title={item.title}>{item.title}</span>}
                {item.stackId && !leaving && <StackNav names={members.map(name)} index={index} select={select}/>}
              </div>}
              </Activity>
              {draft && <>
                {(box.hidden || box.collapsed) && <span className="flow-status">{box.hidden ? '此布局已隐藏' : '默认收起'}</span>}
                <div className={narrow ? 'tile-controls flow-controls' : 'tile-controls'}>
                  {narrow && <button className="tile-size" title="布局选项" aria-label="布局选项" onClick={() => setOptions(item)}>
                    <LayoutDashboard size={16}/><span>布局</span>
                  </button>}
                  <button className={narrow ? 'icon-btn' : 'tile-size'} title={narrow ? '宽屏位置与尺寸' : '位置与尺寸'} aria-label="位置与尺寸" onClick={() => setPlacing(item)}>
                    <Scaling size={16}/>{!narrow && <span>{item.w} × {item.h}</span>}
                  </button>
                  {available && <button className="icon-btn" title="复制磁贴" aria-label="复制磁贴" onClick={() => add(plugin!, widget!, item)}><CopyPlus/></button>}
                  <button className="icon-btn danger" title="从此主页的所有尺寸移除" aria-label="移除磁贴"
                    onClick={() => stage(remove(widgets,item))}><Trash2/></button>
                  <button className="icon-btn" title="磁贴操作" aria-label="磁贴操作" onClick={e=>{
                    const rect = e.currentTarget.getBoundingClientRect()
                    open({x:rect.left,y:rect.bottom})
                  }}><Ellipsis/></button>
                </div>
                {!narrow && <span aria-hidden className="tile-resize"/>}
                {lifted && drag.target && <span className="drop-hint">松开叠放</span>}
              </>}
            </div>
          </Activity>
        })}
      </div>
      {draft && !widgets.length && <button className="btn restore" onClick={() => setDraft(board)}><Undo2/>撤销全部修改</button>}
    </div>
    {menu && context && <TileMenu title={name(context)} point={menu.point} close={closeMenu}
      edit={!draft ? ()=>{ closeMenu(); setDraft(dashboard) } : undefined}
      flow={narrow ? () => { closeMenu(); setOptions(context) } : undefined}
      placement={draft ? ()=>{ closeMenu(); setPlacing(context) } : undefined}
      settings={active(byId.get(context.pluginId)) && getWidget(byId.get(context.pluginId),context)
        ? ()=>{ closeMenu(); setEditing(context) } : undefined}
      join={compatible(context).length ? ()=>{ closeMenu(); setJoining(context) } : undefined}
      split={context.stackId ? ()=>{
        closeMenu()
        const items = split(widgets,context)
        if (items) stage(items)
        else notify('没有空位，请先腾出空间',true)
      } : undefined}/>}
    {joining && <Modal title="叠放到同尺寸磁贴" close={()=>setJoining(undefined)}>
      <div className="modal-body">
        <p>选择「{name(joining)}」{joining.stackId?'整组':''}的叠放位置，保存布局后生效。</p>
        {compatible(joining).map(item=><button key={item.id} className="picker-option" onClick={()=>stack(joining,item)}>
          <span>{name(face(item))}{item.stackId && ' · '+layers(item).length+' 张'}</span>
          <small>{narrow?'第 '+(order.indexOf(item)+1)+' 项':`第 ${item.y+1} 行 · 第 ${item.x+1} 列`}</small>
          <ChevronRight size={16}/>
        </button>)}
      </div>
    </Modal>}
    {picker && <Picker plugins={choices} add={add} close={close} error={error} busy={busy}/>}
    {mode !== 'wide' && options && widgets.some(w => w.id === options.id) && <FlowOptions key={mode} item={options} mode={mode}
      index={order.findIndex(a => sameSlot(a,options))} count={order.length} close={() => setOptions(undefined)}
      apply={(values,to) => {
        const items = order.findIndex(a => sameSlot(a,options)) === to ? widgets : reorder(widgets,options,to)
        stage(items.map(w => sameSlot(w,options) ? {...w, responsive:{...w.responsive,[mode]:values}} : w))
        setExpanded([])
        setOptions(undefined)
      }}/>}
    {draft && placing && <Placement item={placing} widgets={widgets} minSize={minimum(placing)}
      close={() => setPlacing(undefined)} apply={position => {
        stage(place(widgets,placing,position))
        setPlacing(undefined)
      }}/>}
    {editing && configured && <Config instance={editing} definition={configured} busy={busy} error={error}
      save={(config, title) => {
        const items = widgets.map(w => w.id === editing.id ? { ...w, title, config } : w)
        if (draft) { stage(items); close() }
        else void save(items, '磁贴设置已保存')
      }} close={close}/>}
  </>
}
