import { active, type SearchHit, type SearchResponse, type SearchItem, type Snapshot, type Notification } from '@pc/protocol'
import { ensure } from './errors.ts'

export interface SearchRequest {
  query: string
  scope?: 'all' | 'commands' | 'content'
  limit?: number
  pluginId?: string
}
type Lookup = (pluginId:string, source:string, query:string, limit:number, signal:AbortSignal) => Promise<SearchItem[]>

export function commands(state: Snapshot) {
  return state.plugins.filter(active).flatMap(({manifest:m,digest}) => (m.contributes.commands ?? []).map(command => {
    const action = m.contributes.actions!.find(a=>a.id===command.action)!
    return {...command, pluginId:m.id, plugin:m.name, risk:action.risk, digest, inputSchema:action.inputSchema}
  }))
}

export async function search(state:Snapshot, events:Notification[], request:SearchRequest, lookup:Lookup):Promise<SearchResponse> {
  ensure(request && typeof request.query==='string' && request.query.length<=160,'查询长度不能超过 160 个字符')
  const {scope='all',limit=30,pluginId} = request
  ensure(['all','commands','content'].includes(scope) && Number.isInteger(limit) && limit>=1 && limit<=50,'无效的搜索范围或数量')
  const query = request.query.trim()
  const key = query.toLowerCase()
  const plugins = state.plugins.filter(p=>active(p) && (pluginId===undefined || p.manifest.id===pluginId))
  if (pluginId!==undefined) ensure(plugins.length,'插件不存在或未启用',404,'INACTIVE')
  const matched:{hit:SearchHit; rank:number}[] = []
  function add(hit:SearchHit, extra='') {
    if (pluginId!==undefined && hit.pluginId!==pluginId) return
    const name = hit.title.toLowerCase()
    const text = [name,hit.detail,hit.pluginId,extra].join(' ').toLowerCase()
    if (hit.kind!=='content' && !text.includes(key)) return
    const rank = !key || name===key ? 0 : name.startsWith(key) ? 1 : name.includes(key) ? 2 : hit.kind==='content' ? 3 : 4
    matched.push({hit,rank})
  }
  if (scope!=='content') {
    for (const cmd of commands(state)) {
      add({kind:'command',pluginId:cmd.pluginId,ref:cmd.id,title:cmd.title,detail:cmd.plugin,risk:cmd.risk,digest:cmd.digest},cmd.action+' '+cmd.id)
    }
    add({kind:'host',ref:'add',title:'添加磁贴',detail:'主页'})
    if (state.dashboards.some(b=>b.widgets.length)) add({kind:'host',ref:'edit',title:'编辑布局',detail:'主页'})
  }
  if (scope==='all') {
    for (const b of state.dashboards) {
      const path = b.id==='home' ? '' : 'home/'+b.id
      add({kind:'board',title:b.name,dashboardId:b.id,path},'主页 首页')
    }
    for (const [path,title] of [['settings','插件管理'],['settings/preferences','外观与首页'],['settings/automations','自动化'],['settings/backup','备份与恢复'],['settings/agent','Agent 接口']]) {
      add({kind:'settings',path,title},'设置')
    }
    if (events.length || plugins.some(p=>p.manifest.contributes.jobs?.length)) add({kind:'page',path:'events',title:'通知'})
    for (const {manifest:m} of plugins) {
      for (const p of m.contributes.pages ?? []) {
        add({kind:'page',pluginId:m.id,title:p.title,detail:m.name,path:'p/'+m.id+'/'+p.id},p.id)
      }
      if (m.contributes.settings?.length) add({kind:'settings',title:m.name+'设置',pluginId:m.id,path:'settings/plugin/'+m.id})
    }
    if (query) {
      for (const b of state.dashboards) for (const w of b.widgets) {
        const m = plugins.find(p=>p.manifest.id===w.pluginId)?.manifest
        const def = m?.contributes.widgets?.find(t=>t.id===w.type)
        if (!def || !m) continue
        add({kind:'widget',title:w.title ?? def.title,ref:w.id,pluginId:w.pluginId,dashboardId:b.id,
          path:b.id==='home' ? '' : 'home/'+b.id,detail:b.name+' · '+m.name},def.title)
      }
      for (const e of events) {
        const m = plugins.find(p=>p.manifest.id===e.pluginId)?.manifest
        if (m) add({kind:'event',pluginId:e.pluginId,ref:String(e.id),path:'events',title:e.title,detail:e.body},m.name)
      }
    }
  }
  const issues: SearchResponse['issues'] = []
  let truncated = false
  if (query && scope!=='commands') {
    // Discard late results without cancelling another operation sharing the same worker.
    const controller = new AbortController()
    let timer: NodeJS.Timeout
    const deadline = new Promise<null>(resolve=>{
      timer=setTimeout(()=>{controller.abort();resolve(null)},1200)
    })
    const sources = plugins.flatMap(({manifest:m})=>(m.contributes.search ?? []).map(source=>({m,source})))
    const responses = await Promise.all(sources.map(({m,source})=>Promise.race([
      lookup(m.id,source.id,query,limit+1,controller.signal).catch(()=>false as const),deadline
    ])))
    clearTimeout(timer!)
    responses.forEach((items,i)=>{
      const {m,source} = sources[i]
      if (!items) {
        issues.push({pluginId:m.id,source:source.id,message:items===null?'搜索超时':'搜索失败'})
        return
      }
      if (items.length>limit) truncated=true
      for (const item of items) add({...item,kind:'content',pluginId:m.id,source:source.id,path:'p/'+m.id+'/'+source.page})
    })
  }
  matched.sort((a,b)=>a.rank-b.rank)
  return {results:matched.slice(0,limit).map(({hit})=>hit),issues,more:truncated || matched.length>limit}
}
