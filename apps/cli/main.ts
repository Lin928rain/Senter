import { readFile, writeFile } from 'node:fs/promises'
import { request } from './client.ts'
import { mcpConfig } from '../mcp/config.ts'
import { type AgentMode, layoutFor, type Snapshot } from '../../packages/protocol/index.ts'

const help = `Senter · 本地客户端
  pc plugin new <插件ID> <目录> [--template full|headless] [--name 名称]
  pc plugin check <目录或ZIP>                静态检查，不运行插件
  pc plugin test <目录或ZIP>                 在临时库安装并测试可信插件
  pc plugin preview <目录或ZIP>              本机临时预览，Ctrl+C 关闭
  pc plugin pack <目录> [输出.zip]           类型检查后打包
  pc mcp-check                               只读启动 MCP 子进程，检查握手、服务与目录
  pc mcp-config [read|write|confirm]          输出本机 MCP 客户端配置，默认只读
  pc preview <插件ID> call|command <能力ID> [JSON|-] 预览风险、输入和联动。networkScope=system 可访问公网、本机及局域网
  pc state                                   插件与布局
  pc automations                             规则与最近的运行记录
  pc automation preview <JSON|->             只读校验，返回示例与 ticket
  pc automation save <JSON|-> <ticket> --confirm enable
  pc automation pause <ID> <revision>
  pc automation resume|remove <ID> <revision> --confirm resume|remove
  pc jobs                                    后台任务运行状态
  pc reminders <插件ID>                       尚未送达的定时提醒
  pc diagnostics <插件ID>                     最近调用耗时、错误代码和服务依赖
  pc job cancel <插件ID> <任务ID> <runId> --confirm cancel  取消本次独立任务
  pc usage <插件ID>                          私有文件、缓存与数据库用量
  pc network <插件ID>                        已配置凭据名称、会话数与最近联网记录
  pc events [插件ID]                         最近的站内事件
  pc ack <事件编号>                          标为已读
  pc search <关键词> [--scope all|content|commands] [--plugin 插件ID] [--limit 数量]
  pc commands [插件ID]                        列出快捷操作、输入格式和风险
  pc command <插件ID> <命令ID> [JSON|-] [--confirm 风险等级]
  pc catalog [关键词]                        查询已启用的能力
  pc describe <插件ID>                       查看完整参数与权限
  pc read <插件ID> <资源ID> [JSON|-]          读取数据
  pc read pc://<插件ID>/<资源ID> [JSON|-]     读取目录中的资源地址
  pc call <插件ID> <操作ID> [JSON|-] [--confirm 风险等级]
  pc dashboards                              查看所有主页
  pc dashboard [主页ID]                      查看指定主页，默认 home
  pc preview-layout <画布宽度> [主页ID]       按 CSS 像素预览实际排布
  pc board create <名称>                     创建主页
  pc board rename <主页ID> <revision> <名称>   重命名
  pc board up|down <主页ID> <revision>        上移或下移
  pc board remove <主页ID> <revision> --confirm remove  删除主页及其布局
  pc schema <插件ID> read|call <能力ID>      单项输入、输出、示例与风险
  pc validate <插件ID> read|call <能力ID> [JSON|-] 只校验输入
  pc permissions <插件ID> [JSON|- --confirm permissions]  读取或修改本机授权
  pc settings <插件ID> [JSON|-]              读取或提交 {revision,settings}
  pc enable|disable <插件ID>                 启用或停用插件
  pc uninstall <插件ID> --confirm uninstall  卸载代码，保留数据
  pc widget <实例ID>                         读取磁贴对应内容
  pc layout <JSON|->                         以当前 revision 保存布局，保留 id、stackId、compactOrder、responsive
  pc inspect <插件.zip>                      预览本地包
  pc backup <文件.pcbackup> [--recovery]      导出当前库或上次自动备份，不覆盖文件
  pc backup-inspect <文件.pcbackup>          校验并列出恢复范围
  pc restore <文件.pcbackup> <digest> <version> --confirm restore
  pc update <插件.zip> <digest> <revision> --confirm update [--keep <retention.token>,credentials,links,rules]
  pc rollback <插件ID> <revision> <version> --confirm rollback
  pc install <插件.zip> <预览所得的digest>   安装确认过的可信包
JSON 可使用 - 从标准输入读取。通过 PC_PORT 指定服务端口，默认 4317。`

async function json(input: string) {
  let raw = input
  if (input === '-') {
    raw = ''
    process.stdin.setEncoding('utf8')
    for await (const part of process.stdin) raw += part
  }
  return JSON.stringify(JSON.parse(raw.replace(/^\uFEFF/, '')))
}

function id(value: string) {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(value || '')) throw new Error('缺少 ID 或 ID 格式错误')
  return value
}

async function main(args: string[]) {
  const [command, first, second] = args
  if (command === 'read' && first?.startsWith('pc://')) {
    const parts = first.slice(5).split('/')
    if (parts.length !== 2) throw new Error('资源地址格式为 pc://插件ID/资源ID')
    return main(['read', id(parts[0]), id(parts[1]), ...args.slice(2)])
  }
  switch (command) {
    case 'mcp-check':
      if(args.length!==1) throw new Error('mcp-check 不接受参数')
      return (await import('../mcp/check.ts')).checkMcp()
    case 'mcp-config':
      if(args.length>2) throw new Error('多余的参数')
      return mcpConfig(Number(process.env.PC_PORT||4317),first as AgentMode)
    case 'preview': {
      if(!['call','command'].includes(second) || args.length>5) throw new Error('请指定 call 或 command 与能力 ID')
      const kind=second==='call'?'actions':'commands'
      return request('/plugins/'+id(first)+'/'+kind+'/'+id(args[3])+'/preview','POST',await json(args[4]??'{}'))
    }
    case 'plugin': return (await import('../../tools/plugin.ts')).pluginCommand(args.slice(1))
    case 'schema': case 'validate': {
      if (!['read','call'].includes(second) || args.length>(command==='schema'?4:5)) throw new Error('请指定插件、read 或 call 以及能力 ID')
      const kind = second==='read' ? 'resources' : 'actions'
      const key = id(args[3])
      const { manifest,enabled,error } = await request('/plugins/'+id(first))
      const capability = manifest.contributes[kind]?.find((a:{id:string})=>a.id===key)
      if (!capability) throw Object.assign(new Error('未声明该能力'),{code:'UNKNOWN_CAPABILITY'})
      const info = {pluginId:first,enabled,error,kind,permissions:manifest.permissions,network:manifest.network}
      if (command==='schema') return {...info,...capability}
      const {parseManifest,validatePayload}=await import('../server/validation.ts')
      const {checks}=parseManifest(manifest)
      validatePayload(checks.get(kind+'/'+key)!.input,JSON.parse(await json(args[4] ?? '{}')))
      return {...info,id:key,risk:capability.risk,valid:true,executed:false}
    }
    case 'usage': return request('/plugins/'+id(first)+'/usage')
    case 'diagnostics':case 'reminders':return request('/plugins/'+id(first)+'/'+command)
    case 'job':
      if (args.length!==7 || first!=='cancel' || args[5]!=='--confirm' || args[6]!=='cancel') throw new Error('取消独立任务需要 runId 和 --confirm cancel')
      return request('/plugins/'+id(second)+'/jobs/'+id(args[3])+'/cancel','POST',JSON.stringify({runId:id(args[4])}),{'x-pc-confirm':'cancel'})
    case 'network': return request('/plugins/'+id(first)+'/network')
    case 'permissions': {
      const path='/plugins/'+id(first)+'/permissions'
      if (args.length===2) return request(path)
      if (args.length!==5 || args[3]!=='--confirm' || args[4]!=='permissions') throw new Error('修改权限需要 --confirm permissions')
      await request(path,'PUT',await json(second),{'x-pc-confirm':'permissions'})
      return request(path)
    }
    case 'settings': {
      if (args.length>3) throw new Error('多余的参数')
      const path='/plugins/'+id(first)
      if (second!==undefined) await request(path+'/settings','PUT',await json(second))
      const {settings,revision}=await request(path)
      return {revision,settings}
    }
    case 'enable': case 'disable': {
      if (args.length!==2) throw new Error('请指定插件 ID')
      const enabled=command==='enable'
      await request('/plugins/'+id(first)+'/enabled','PUT',JSON.stringify({enabled}))
      return {id:first,enabled}
    }
    case 'uninstall': {
      if (args.length!==4 || second!=='--confirm' || args[3]!=='uninstall') throw new Error('卸载需要 --confirm uninstall')
      await request('/plugins/'+id(first),'DELETE')
      return {id:first,installed:false,dataRetained:true}
    }
    case 'state': case 'dashboards': case 'jobs': return request('/' + command)
    case 'dashboard': return request(first ? '/dashboards/' + id(first) : '/dashboard')
    case 'preview-layout': {
      const width = Number(first)
      if (!Number.isSafeInteger(width) || width < 1 || args.length > 3) throw new Error('请指定画布宽度（正整数）及可选主页 ID')
      const state: Snapshot = await request('/state')
      const board = state.dashboards.find(b => b.id === (second ?? 'home'))
      if (!board) throw new Error('主页不存在')
      return { dashboardId: board.id, revision: board.revision, ...layoutFor(board.widgets, state.plugins, width) }
    }
    case 'board': {
      if (first === 'create' && args.length === 3) {
        const key = crypto.randomUUID()
        const state: Snapshot = await request('/dashboards','POST',JSON.stringify({id:key,name:second}))
        return state.dashboards.find(b => b.id === key)
      }
      const path = '/dashboards/' + id(second)
      if (!/^\d+$/.test(args[3])) throw new Error('缺少主页 revision')
      const revision = Number(args[3])
      if (first === 'remove') {
        if (args.length !== 6 || args[4] !== '--confirm' || args[5] !== 'remove') throw new Error('删除主页需要 --confirm remove')
        await request(path,'DELETE',JSON.stringify({revision}))
        return {id:second,removed:true}
      }
      if (!(first === 'rename' && args.length === 5 || ['up','down'].includes(first) && args.length === 4)) throw new Error('主页操作或参数错误')
      const state: Snapshot = await request(path,'PUT',JSON.stringify({action:first,revision,name:args[4]}))
      return state.dashboards.find(b => b.id === second)
    }
    case 'events': {
      const events = await request('/events')
      return first ? events.filter((event: { pluginId: string }) => event.pluginId === id(first)) : events
    }
    case 'ack': {
      if (!/^[1-9]\d*$/.test(first)) throw new Error('需要事件编号')
      await request('/events/' + first + '/read', 'PUT')
      return { id: Number(first), read: true }
    }
    case 'automations': return request('/automations')
    case 'automation': {
      if(first==='preview' && args.length===3) return request('/automations/preview','POST',await json(second))
      if(first==='save' && args.length===6 && args[4]==='--confirm' && args[5]==='enable') {
        return request('/automations','POST',await json(second),{'x-pc-confirm':'enable','x-pc-preview':args[3]})
      }
      if(first==='pause' && args.length===4 || (first==='resume'||first==='remove') && args.length===6 && args[4]==='--confirm' && args[5]===first) {
        return request('/automations/'+id(second)+'/'+first,'POST',JSON.stringify({revision:Number(args[3])}),{'x-pc-confirm':first})
      }
      throw new Error('请核对自动化参数和确认选项')
    }
    case 'search': {
      if (!first?.trim() || args.length%2!==0) throw new Error('请指定关键词及可选的 --plugin、--scope、--limit')
      const body:Record<string,string|number>={query:first}
      for(let i=2;i<args.length;i+=2) {
        const value=args[i+1]
        if (args[i]==='--plugin') body.pluginId=id(value)
        else if (args[i]==='--scope') body.scope=value
        else if (args[i]==='--limit') body.limit=Number(value)
        else throw new Error('未知搜索选项')
      }
      return request('/search','POST',JSON.stringify(body))
    }
    case 'commands': {
      const all=await request('/commands')
      return first ? all.filter((c:{pluginId:string})=>c.pluginId===id(first)) : all
    }
    case 'catalog': {
      const all = await request('/catalog')
      const query = args.slice(1).join(' ').toLowerCase()
      return all.filter((plugin: unknown) => JSON.stringify(plugin).toLowerCase().includes(query))
    }
    case 'describe': return request('/plugins/' + id(first))
    case 'widget': return request('/dashboard/widgets/' + id(first))
    case 'layout': return request('/dashboard', 'PUT', await json(first))
    case 'command': case 'read': case 'call': {
      const inputs = args.slice(3)
      const flag = inputs.indexOf('--confirm')
      const headers: Record<string, string> = {}
      if (flag >= 0 && inputs[flag + 1]) {
        headers['x-pc-confirm'] = inputs[flag + 1]
        inputs.splice(flag, 2)
      }
      if (inputs.length > 1) throw new Error('多余的参数')
      const path = '/plugins/' + id(first) + (command === 'read' ? '/resources/' : command==='command' ? '/commands/' : '/actions/') + id(second)
      if (command==='command') headers['x-pc-digest']=(await request('/plugins/'+id(first))).digest
      return request(path, 'POST', await json(inputs[0] ?? '{}'), headers)
    }
    case 'backup': {
      if (!first || args.length > 3 || second && second !== '--recovery') throw new Error('请提供备份目标路径，可选 --recovery')
      const bytes = await request('/backup'+(second ? '?recovery=1' : ''))
      await writeFile(first,bytes,{flag:'wx',mode:0o600})
      return {path:first,bytes:bytes.length,recovery:!!second}
    }
    case 'backup-inspect': {
      if (args.length !== 2) throw new Error('请指定备份文件')
      return request('/backup/inspect','POST',await readFile(first),{'content-type':'application/octet-stream'})
    }
    case 'restore': case 'update': case 'rollback': {
      const keep=command==='update' && args.length===8 && args[6]==='--keep' ? args[7] : undefined
      if ((!keep && args.length !== 6) || args[4] !== '--confirm' || args[5] !== command) throw new Error('需要完整参数和 --confirm '+command)
      const confirm = {'x-pc-confirm':command}
      const state:Snapshot = command === 'rollback'
        ? await request('/plugins/'+id(first)+'/rollback','POST',JSON.stringify({revision:Number(second),version:args[3]}),confirm)
        : command === 'restore'
        ? await request('/backup/restore','POST',await readFile(first),{...confirm,'x-pc-digest':second,'x-pc-version':args[3],'content-type':'application/octet-stream'})
        : await request('/packages/update','POST',await readFile(first),{...confirm,'x-pc-digest':second,'x-pc-revision':args[3],...(keep?{'x-pc-keep':keep}:{})})
      return {version:state.version,recovery:state.recovery,plugins:state.plugins.map(p=>({
        id:p.manifest.id,version:p.manifest.version,revision:p.revision,enabled:p.enabled,rollback:p.rollback
      }))}
    }
    case 'inspect': case 'install': {
      if (!first || (command === 'install' && !second)) throw new Error('需要本地插件路径，安装还需提供预览时的 digest')
      return request('/packages/' + command, 'POST', await readFile(first), second ? { 'x-pc-digest': second } : {})
    }
    default: throw new Error(help)
  }
}

const args = process.argv.slice(2)
if (!args.length || ['--help', '-h', 'help'].includes(args[0])) console.log(help)
else {
  try { console.log(JSON.stringify(await main(args), null, 2)) }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const details = error as {code?:string;status?:number}
    console.error(JSON.stringify({code:details?.code ?? (message==='fetch failed'?'OFFLINE':'CLI_ERROR'),status:details?.status,error: message === 'fetch failed' ? '无法连接服务，请检查启动状态和 PC_PORT' : message }))
    process.exitCode = 1
  }
}
