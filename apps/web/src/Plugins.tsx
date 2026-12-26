import { useState } from 'react'
import { ShieldCheck, Check, CircleAlert, History, RefreshCw, Plus, Settings2, ShieldAlert, Trash2 } from 'lucide-react'
import { missingAccess, active, newerVersion, type PackagePreview, type RetainKind, type Manifest, type PluginInfo } from '@pc/protocol'
import { descriptions, permissions, PluginAccess, NetworkDetails } from './PluginAccess'
import { Badge, Modal, Toggle } from './components'
import { assetUrl, messageOf, pluginPath, request, useSystem } from './system'
import { upload, FileDrop } from './FileDrop'

interface Preview extends PackagePreview { file: Blob }

async function exampleArchive() {
  if (import.meta.env.DEV) return request<Blob>('/example')
  if (!__PC_EXAMPLE__) throw new Error('当前构建没有示例插件')
  const response = await fetch(__PC_EXAMPLE__.url, { signal: AbortSignal.timeout(18_000) })
  if (!response.ok) throw new Error('示例包不可用，请刷新页面后重试')
  return response.blob()
}

const retentionLabels={credentials:'凭据与会话',links:'服务授权',rules:'自动化规则'}
function Details({preview,keep,toggle}:{preview:Preview;keep:RetainKind[];toggle:(k:RetainKind)=>void}) {
  const {manifest,current,dataVersion} = preview
  const added = current ? manifest.permissions.filter(key=>!current.permissions.includes(key)) : []
  const removed = current?.permissions.filter(key=>!manifest.permissions.includes(key)) ?? []
  const c = manifest.contributes
  const policy=preview.installAccess
  const entries: [string, { title: string }[] | undefined][] = [
    ['页面', c.pages], ['磁贴', c.widgets], ['设置', c.settings], ['资源', c.resources], ['操作', c.actions], ['后台任务', c.jobs],
    ['联动事件', c.events], ['自动化操作', c.commands?.filter(item=>item.automatable)], ['搜索范围', c.search], ['快捷操作', c.commands]
  ]
  return <div className="modal-body">
    <div className="plugin-row plain"><Badge name={manifest.icon}/><div className="grow">
      <h3>{manifest.name}<small>{current && 'v'+current.version+' → '}v{manifest.version}</small></h3><p>{manifest.id}</p></div></div>
    <p>{manifest.description}</p>
    <h3 className="group-label">插件权限</h3>
    <p className="panel-note">{current?'更新后沿用你在本机关闭的权限。':'安装时默认开启以下权限，保留你之前关闭的项目。'}可在「设置 → 插件管理 → 权限」调整。</p>
    <dl className="details">
      {manifest.permissions.map(key=><div key={key}>
        <dt>{permissions[key]}</dt>
        <dd>{key==='filesystem'||key==='network'&&!manifest.network?'当前不可用':<>
          {policy?.revoked.includes(key) && <strong>已关闭 · </strong>}{descriptions[key]}
        </>}</dd>
      </div>)}
      {!manifest.permissions.length && !c.imports?.length && <div><dt>声明权限</dt><dd>无</dd></div>}
      {!!added.length && <div><dt>新增权限</dt><dd><strong>{added.map(k=>permissions[k]).join('、')}</strong></dd></div>}
      {!!removed.length && <div><dt>移除权限</dt><dd>{removed.map(k=>permissions[k]).join('、')}</dd></div>}
      {current?.network?.purpose && current.network.purpose!==manifest.network?.purpose &&
        <div><dt>原联网用途</dt><dd>{current.network.purpose}</dd></div>}
      {manifest.network?.purpose && <div><dt>联网用途</dt><dd>{manifest.network.purpose}</dd></div>}
      {manifest.network?.secrets?.map(s=><div key={'secret/'+s.id}><dt>{s.title}</dt><dd>{s.origin} · {s.oauth?'OAuth 登录':'手动填写'}</dd></div>)}
      {c.imports?.map(i=><div key={'import/'+i.id}><dt>读取服务</dt><dd>{i.plugin} / {i.service} · {current?'按更新选择保留':policy?.links?.some(l=>l.id===i.id)?'默认开启':'未开启，可在服务可用后到设置开启'}</dd></div>)}
      {dataVersion && dataVersion !== (manifest.dataVersion ?? 1) && <div><dt>数据迁移</dt><dd>第 {dataVersion} 版 → 第 {manifest.dataVersion ?? 1} 版</dd></div>}
      {c.jobs?.some(j=>j.timeoutSeconds) && <div><dt>独立任务</dt><dd>{c.jobs.filter(j=>j.timeoutSeconds).map(j=>j.title+'（最长 '+j.timeoutSeconds+' 秒）').join('、')}，启用后立即运行</dd></div>}
      {c.jobs?.some(j=>j.network) && <div><dt>自动联网</dt><dd>{c.jobs.filter(j=>j.network).map(j=>j.title+'（每 '+j.intervalSeconds+' 秒）').join('、')}，启用后立即运行</dd></div>}
    </dl>
    <details className="plugin-details">
      <summary>功能与访问详情</summary>
      <dl className="details">
        {entries.filter(([, items]) => items?.length).map(([name, items]) =>
          <div key={name}><dt>{name}</dt><dd>{items!.map(item => item.title).join('、')}</dd></div>)}
        <NetworkDetails policy={manifest.network} previous={current?.network}/>
        {!!(c.pages?.length || c.widgets?.length) && <div><dt>前端运行</dt><dd>{manifest.sandbox?'强制隔离视图':'默认与工作台同源'}</dd></div>}
        {c.services?.map(s=><div key={s.id}><dt>提供共享</dt><dd>{s.title} · {s.resource??s.file}</dd></div>)}
      </dl>
    </details>
    {current && <p>更新会保留启停状态，并用当前版本替换上次回滚点。</p>}
    {!!preview.retention?.items.length && <>
      <h3>沿用现有设置</h3>
      <p className="panel-note">只为信任的更新开启。未保留的凭据和会话会清除，服务会解除授权，规则会暂停。</p>
      {(Object.keys(retentionLabels) as RetainKind[]).map(kind=>{
        const items=preview.retention!.items.filter(i=>i.kind===kind)
        if(!items.length)return null
        return <div className="field" key={kind}>
          <div>{retentionLabels[kind]}{items.map((i,n)=><small key={n}>{i.label} · {i.compatible?
            (keep.includes(kind)?'保留':'不保留'):'已变更，需重新确认'}</small>)}</div>
          <Toggle label={'保留'+retentionLabels[kind]} checked={keep.includes(kind)}
            disabled={!items.some(i=>i.compatible)} onChange={()=>toggle(kind)}/>
        </div>
      })}
    </>}
    {!current && dataVersion && <p>将沿用上次卸载时保留的数据。安装前会备份当前库，覆盖上一次自动备份。</p>}
  </div>
}

export function Plugins() {
  const { state, mutate, notify } = useSystem()
  const [access,setAccess]=useState<PluginInfo>()
  const [keep,setKeep]=useState<RetainKind[]>([])
  const [preview, setPreview] = useState<Preview>()
  const [rollback, setRollback] = useState<{plugin:PluginInfo; version:string}>()
  const [removing, setRemoving] = useState<PluginInfo>()
  const [installed, setInstalled] = useState<Manifest>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<number>()
  const [uploadError, setUploadError] = useState('')
  const { plugins } = state
  const standard = state.standard?.filter(pack => !plugins.some(p => p.manifest.id === pack.id)) ?? []
  const example = import.meta.env.DEV ? state.example : __PC_EXAMPLE__
  const hasExample = example && plugins.some(p => p.manifest.id === example.id)
  function close() { setRollback(undefined); setPreview(undefined); setRemoving(undefined); setError('') }
  async function run(task: () => Promise<void>, inline = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await task() }
    catch (error) { if (inline) setError(messageOf(error)); else notify(messageOf(error), true) }
    finally { setBusy(false) }
  }
  function inspect(local?: File, digest?: string) {
    void run(async () => {
      setUploadError('')
      try {
        if (local && !/\.zip$/i.test(local.name)) throw new Error('请选择 ZIP 格式的插件包')
        if (local && local.size > 16 * 1024 * 1024) throw new Error('插件包不能超过 16 MiB')
        setProgress(0)
        const blob = local ?? await (digest ? request<Blob>('/standard/' + digest) : exampleArchive())
        const result = await upload<PackagePreview>(blob, setProgress)
        if (digest && digest !== result.digest) throw new Error('标准插件版本已变更，请刷新后重试')
        if (!local && !digest && __PC_EXAMPLE__ && result.digest !== __PC_EXAMPLE__.digest) throw new Error('示例包与当前页面版本不一致，请刷新后重试')
        if (result.current && !newerVersion(result.manifest.version,result.current.version)) throw new Error('已安装 v'+result.current.version+'，请选择更高版本')
        if ((result.dataVersion ?? 1) > (result.manifest.dataVersion ?? 1)) throw new Error('该插件包无法读取现有数据版本')
        setKeep([])
        setPreview({ ...result, file: blob })
      } catch (err) { setUploadError(messageOf(err)) }
      finally { setProgress(undefined) }
    })
  }
  function install() {
    if (!preview) return
    void run(async () => {
      if (preview.current) {
        await mutate('/packages/update','POST',preview.file,{'x-pc-confirm':'update','x-pc-digest':preview.digest,'x-pc-revision':String(preview.current.revision),
          ...(keep.length && preview.retention?{'x-pc-keep':[preview.retention.token,...keep].join(',')}:{})})
        setInstalled(undefined)
        notify('已更新「'+preview.manifest.name+'」至 v'+preview.manifest.version)
        close()
        return
      }
      await mutate('/packages/install', 'POST', preview.file, { 'x-pc-digest': preview.digest })
      setInstalled(preview.manifest)
      if (!preview.manifest.contributes.widgets?.length) notify('已安装「' + preview.manifest.name + '」')
      close()
    }, true)
  }
  function enable(p: PluginInfo, enabled: boolean) {
    void run(async () => {
      await mutate(pluginPath(p.manifest.id) + '/enabled', 'PUT', { enabled })
      setInstalled(undefined)
      notify(enabled ? '插件已启用' : '插件已停用，数据和布局已保留')
    })
  }
  function uninstall() {
    if (!removing) return
    void run(async () => {
      await mutate(pluginPath(removing.manifest.id), 'DELETE')
      close()
      setInstalled(undefined)
      notify('已卸载插件，保留了数据和布局')
    }, true)
  }
  function undo() {
    if (!rollback) return
    const {plugin,version} = rollback
    void run(async () => {
      await mutate(pluginPath(plugin.manifest.id)+'/rollback','POST',{revision:plugin.revision,version},{'x-pc-confirm':'rollback'})
      setInstalled(undefined)
      close()
      notify('已回滚至 v'+plugin.rollback!.version)
    },true)
  }
  return <>
    <div className="panel-head"><h2>插件管理</h2></div>
    <FileDrop inspect={inspect} busy={busy || !!access || !!preview || !!removing || !!rollback} progress={progress} error={uploadError}/>
    {installed?.contributes.widgets?.length ? <div className="success" role="status">
      <Check size={16}/>已安装，可在首页添加磁贴。<a href="#/" className="link">返回首页</a>
    </div> : null}
    {plugins.length > 0 && <h3 className="group-label">已安装 <span>{plugins.length}</span></h3>}
    <div className="card">
      {plugins.length === 0 && <p className="empty-list">尚未安装插件</p>}
      {plugins.map(plugin => {
        const m = plugin.manifest
        const pack = state.standard?.find(p=>p.id===m.id)
        const update = pack ?? (example && example.id===m.id ? example : undefined)
        return <div key={m.id} className="plugin-row">
          <Badge name={m.icon} src={m.iconAsset && active(plugin)?assetUrl(m.id,plugin.digest,m.iconAsset):undefined}/>
          <div className="grow"><h3>{m.name}<small>v{m.version}</small></h3>
            <p className={plugin.error ? 'error' : ''}>{plugin.error || (missingAccess(plugin) ? '已停用，请先恢复必需权限' : plugin.enabled ? m.description : '已停用，重新启用即可恢复')}</p>
          </div>
          <div className="tools">
            {update && newerVersion(update.version,m.version) && <button className="btn" disabled={busy}
              onClick={()=>inspect(undefined,pack?.digest)}><RefreshCw/>更新</button>}
            <button className="btn" aria-label={m.name+'权限'} title="管理权限" disabled={busy}
              onClick={()=>setAccess(plugin)}><ShieldCheck/>权限</button>
            {plugin.rollback && <button className="icon-btn" title={'回滚至 v'+plugin.rollback.version}
              aria-label={'回滚'+m.name} disabled={busy} onClick={()=>setRollback({plugin,version:state.version})}><History/></button>}
            {active(plugin) && m.contributes.settings?.length ? <a className="icon-btn" aria-label={'设置' + m.name} title="插件设置" href={'#/settings/plugin/' + m.id}><Settings2/></a> : null}
            <button className="icon-btn danger" aria-label={'卸载' + m.name} title="卸载" disabled={busy} onClick={() => setRemoving(plugin)}><Trash2/></button>
            <Toggle label={'启用' + m.name} checked={active(plugin)} disabled={busy || missingAccess(plugin)} onChange={enabled => enable(plugin, enabled)}/>
          </div>
        </div>
      })}
    </div>
    {standard.length > 0 && <h3 className="group-label">标准插件</h3>}
    {standard.map(pack => <div className="plugin-row" key={pack.digest}>
      <Badge name={pack.icon}/>
      <div className="grow"><h3>{pack.name}<small>v{pack.version}</small></h3><p>{pack.description}</p></div>
      <button className="btn" aria-label={'安装' + pack.name} disabled={busy} onClick={() => inspect(undefined, pack.digest)}><Plus/>安装</button>
    </div>)}
    {example && !hasExample && <>
      <h3 className="group-label">示例插件</h3>
      <div className="card plugin-row">
        <Badge name={example.icon}/>
        <div className="grow"><h3>{example.name}<small>v{example.version}</small></h3><p>{example.description}</p></div>
        <button className="btn" disabled={busy} onClick={() => inspect()}><Plus/><span>安装示例</span></button>
      </div>
    </>}
    {access && <PluginAccess plugin={access} close={()=>setAccess(undefined)}/>}
    {rollback && <Modal title={'回滚「'+rollback.plugin.manifest.name+'」？'} close={close} busy={busy}>
      <div className="modal-body">
        <p>v{rollback.plugin.manifest.version} → v{rollback.plugin.rollback!.version}</p>
        <dl className="details">
          <div><dt>回滚点</dt><dd>{new Date(rollback.plugin.rollback!.createdAt).toLocaleString()}</dd></div>
          <div><dt>旧版权限</dt><dd>{rollback.plugin.rollback!.permissions.map(k=>permissions[k]).join('、') || '无'}</dd></div>
          <NetworkDetails policy={rollback.plugin.rollback!.network}/>
        </dl>
        <p>恢复更新前的代码、数据、设置和仍在使用的磁贴配置。保留当前布局和启停状态。</p>
        {rollback.plugin.manifest.network && <p>回滚将清除当前凭据和会话。</p>}
        <div className="warning"><ShieldAlert size={20}/><span>此后写入的插件数据会被替换。操作前会自动备份当前库，覆盖上一次自动备份。</span></div>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer">
        <button className="btn" disabled={busy} onClick={close}>取消</button>
        <button className="btn destructive" disabled={busy} onClick={undo}>{busy ? '回滚中…' : '确认回滚'}</button>
      </footer>
    </Modal>}
    {preview && <Modal title={preview.current ? '更新插件' : '安装插件'} close={close} busy={busy}>
      <Details preview={preview} keep={keep} toggle={k=>setKeep(keep.includes(k)?keep.filter(v=>v!==k):[...keep,k])}/>
      {error && <p className="error modal-error" role="alert">{error}</p>}
      <footer className="modal-footer">
        <button className="btn" disabled={busy} onClick={close}>取消</button>
        <button className="btn primary" disabled={busy} onClick={install}>{preview.current ? (busy ? '更新中…' : '信任并更新') : (busy ? '安装中…' : '信任并安装')}</button>
      </footer>
    </Modal>}
    {removing && <Modal title={'卸载「' + removing.manifest.name + '」？'} close={close} busy={busy}>
      <div className="modal-body"><p>插件代码、回滚点和入口将移除，数据、设置和磁贴位置会保留。重新安装相同 ID 的兼容插件后可恢复。</p>
        {removing.manifest.network && <p>本地凭据和登录会话将永久删除。</p>}
        {error && <p className="error" role="alert"><CircleAlert size={16}/>{error}</p>}</div>
      <footer className="modal-footer">
        <button className="btn" disabled={busy} onClick={close}>取消</button>
        <button className="btn destructive" disabled={busy} onClick={uninstall}>确认卸载</button>
      </footer>
    </Modal>}
  </>
}
