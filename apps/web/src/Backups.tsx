import { useState } from 'react'
import { Download, ShieldAlert } from 'lucide-react'
import type { BackupPreview } from '@pc/protocol'
import { Modal } from './components'
import { FileDrop, upload } from './FileDrop'
import { permissions, NetworkDetails } from './PluginAccess'
import { messageOf, request, useSystem } from './system'

const reasons = {rollback:'回滚插件',restore:'恢复备份',reinstall:'重新安装插件'}
export function Backups() {
  const { state, mutate, notify } = useSystem()
  const [preview,setPreview] = useState<{file: File; summary: BackupPreview}>()
  const [busy,setBusy] = useState('')
  const [progress,setProgress] = useState<number>()
  const [error,setError] = useState('')
  const {recovery} = state
  const summary = preview?.summary
  function close() { setPreview(undefined); setError('') }
  async function download(auto = false) {
    setBusy(auto ? 'auto':'export')
    setError('')
    try {
      const bytes = await request<Blob>(auto ? '/backup?recovery=1' : '/backup')
      const link = document.createElement('a')
      link.download = (auto ? 'recovery-' : 'senter-') + new Date().toISOString().replaceAll(':','-') + '.pcbackup'
      link.href = URL.createObjectURL(bytes)
      link.click()
      window.setTimeout(()=>URL.revokeObjectURL(link.href),60_000)
      notify('已生成备份，请查看浏览器下载记录')
    } catch (e) { notify(messageOf(e),true) }
    finally { setBusy('') }
  }
  async function inspect(file:File) {
    setBusy('inspect')
    setError('')
    try {
      if (!/\.pcbackup$/i.test(file.name)) throw new Error('请选择 .pcbackup 文件')
      if (file.size > 128*1024*1024) throw new Error('备份不能超过 128 MiB')
      setProgress(0)
      setPreview({file,summary:await upload<BackupPreview>(file,setProgress,true)})
    } catch (e) { setError(messageOf(e)) }
    finally { setBusy(''); setProgress(undefined) }
  }
  async function restore() {
    if (!preview || busy) return
    setBusy('restore')
    setError('')
    try {
      await mutate('/backup/restore','POST',preview.file,{'content-type':'application/octet-stream',
        'x-pc-digest':preview.summary.digest,'x-pc-version':preview.summary.version,'x-pc-confirm':'restore'})
      close()
      notify('已恢复备份，原数据可从自动备份下载')
    } catch (e) { setError(messageOf(e)) }
    finally { setBusy('') }
  }
  const count = state.dashboards?.length ?? 1
  return <>
    <div className="panel-head"><h2>备份与恢复</h2></div>
    <div className="backup-info">
      <div className="field">
        <div><strong>当前工作台</strong><p>{count} 个主页，{state.plugins.length} 个已安装插件</p></div>
        <button className="btn primary" disabled={!!busy} onClick={()=>download()}><Download/>{busy==='export'?'正在导出…':'导出备份'}</button>
      </div>
      {recovery && <div className="field">
        <div><strong>上次自动备份</strong><p>{new Date(recovery.createdAt).toLocaleString()}，{reasons[recovery.reason]}前</p></div>
        <button className="btn" disabled={!!busy} onClick={()=>download(true)}><Download/>{busy==='auto'?'正在下载…':'下载自动备份'}</button>
      </div>}
    </div>
    <p className="panel-note">备份包含布局、通知、自动化规则、插件代码、设置、数据和回滚点。文件未加密，请妥善保管。主题与固定入口保存在浏览器中。</p>
    <h3 className="group-label">从文件恢复</h3>
    <FileDrop backup inspect={inspect} busy={!!busy || !!preview} progress={progress} error={preview ? '' : error}/>
    {summary && <Modal title="恢复工作台？" close={close} busy={!!busy}>
      <div className="modal-body">
        <p>{new Date(summary.createdAt).toLocaleString()} 的备份将替换当前工作台。</p>
        <dl className="details">
          <div><dt>主页</dt><dd>{summary.dashboards.join('、')}</dd></div>
          <div><dt>内容</dt><dd>{summary.widgets} 张磁贴，{summary.events} 条通知，{summary.automations} 条自动化规则（恢复后暂停）</dd></div>
          <div><dt>插件</dt><dd>{summary.plugins.length} 个已安装{summary.retained > 0 && '，另有 '+summary.retained+' 个已卸载并保留数据'}</dd></div>
          {summary.plugins.map(p=><div key={p.id}><dt>{p.name}</dt><dd>{p.id} v{p.version}（{p.enabled ? '启用' : '停用'}）<br/>{p.permissions.map(k=>permissions[k]).join('、') || '无声明权限'}
            {p.network && <dl className="details"><NetworkDetails policy={p.network}/></dl>}</dd></div>)}
        </dl>
        <div className="warning"><ShieldAlert size={20}/><span>仅恢复可信文件。恢复会保留本机权限限制并清除所有本地凭据和会话，缺少必需权限的插件会停用。恢复前会备份当前库并替换上一次自动备份。</span></div>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer">
        <button className="btn" disabled={!!busy} onClick={close}>取消</button>
        <button className="btn destructive" disabled={!!busy} onClick={restore}>{busy?'恢复中…':'信任并恢复'}</button>
      </footer>
    </Modal>}
  </>
}
