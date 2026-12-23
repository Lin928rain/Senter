import { useEffect, useRef, useState } from 'react'
import { CircleAlert, FileArchive, FileUp, LoaderCircle } from 'lucide-react'
import { API, type BackupPreview, type PackagePreview } from '@pc/protocol'

export function upload<T extends PackagePreview | BackupPreview>(file: Blob, progress: (percent: number) => void, backup = false): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = new XMLHttpRequest()
    req.open('POST', API + (backup ? '/backup/inspect' : '/packages/inspect'))
    req.timeout = backup ? 120_000 : 18_000
    req.responseType = 'json'
    req.setRequestHeader('x-pc-client', '1')
    req.setRequestHeader('content-type', backup ? 'application/octet-stream' : 'application/zip')
    req.upload.onprogress = event => {
      if (event.lengthComputable) progress(Math.round(event.loaded * 100 / event.total))
    }
    req.onload = () => req.status === 200 && req.response?.digest
      ? resolve(req.response)
      : reject(new Error(req.response?.error?.message || '无法读取文件，请重新选择'))
    req.onerror = req.ontimeout = () => reject(new Error('无法检查文件，请检查本地服务后重试'))
    req.send(file)
  })
}

export function FileDrop({ inspect, busy, progress, error, backup = false }: {
  backup?: boolean
  inspect: (file: File) => void; busy: boolean; progress?: number; error: string
}) {
  const label = backup ? '备份文件' : '插件包'
  const format = backup ? 'PCBACKUP' : 'ZIP'
  const file = useRef<HTMLInputElement>(null)
  const zone = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<'window' | 'over' | 'reject'>()
  const [problem, setProblem] = useState('')
  useEffect(() => {
    function handle(event: DragEvent) {
      const transfer = event.dataTransfer
      if (!transfer?.types.includes('Files')) return
      event.preventDefault()
      const inside = event.target instanceof Node && zone.current?.contains(event.target)
      const files = Array.from(transfer.items).filter(t => t.kind === 'file')
      const reject = files.length > 1 || !backup && files.some(f => f.type && !['application/octet-stream', 'application/zip', 'application/x-zip-compressed'].includes(f.type))
      if (event.type === 'drop') {
        setDrag(undefined)
        if (busy || !inside) return
        if (transfer.files.length !== 1) setProblem('请一次选择一个 '+format+' 文件')
        else { setProblem(''); inspect(transfer.files[0]) }
      } else {
        transfer.dropEffect = inside && !busy ? 'copy' : 'none'
        if (!busy) setDrag(!inside ? 'window' : reject ? 'reject' : 'over')
      }
    }
    function leave(event: DragEvent) { if (!event.relatedTarget) setDrag(undefined) }
    window.addEventListener('dragover', handle)
    window.addEventListener('dragenter', handle)
    window.addEventListener('drop', handle)
    window.addEventListener('dragleave', leave)
    return () => {
      window.removeEventListener('dragover', handle)
      window.removeEventListener('dragenter', handle)
      window.removeEventListener('drop', handle)
      window.removeEventListener('dragleave', leave)
    }
  }, [busy, inspect, backup, format])
  const pending = progress !== undefined
  const Icon = pending ? LoaderCircle : drag === 'reject' ? CircleAlert : drag ? FileUp : FileArchive
  return <>
    <input ref={file} type="file" accept={backup ? '.pcbackup' : '.zip,application/zip'} hidden onChange={e => {
      const chosen = e.currentTarget.files?.[0]
      e.currentTarget.value = ''
      if (chosen) { setProblem(''); inspect(chosen) }
    }}/>
    <div className="dropzone" ref={zone} data-drag={drag} aria-busy={pending}>
      <Icon className={pending ? 'spin' : ''} size={24}/>
      <div className="grow" role="status">
        <strong>{pending ? (progress === 100 ? '正在检查'+label : '正在读取 ' + progress + '%') :
          drag === 'reject' ? '仅接受单个 '+format+' 文件' : drag === 'over' ? '松开以检查'+label :
          drag === 'window' ? '拖到此处检查' : <><span className="drop-desktop">拖放{label}到这里</span><span className="drop-touch">{backup ? '检查备份后再恢复' : '选择插件包'}</span></>}</strong>
        <p>{backup ? 'PCBACKUP 格式，最大 128 MiB' : 'ZIP 格式，最大 16 MiB · 支持更新'}</p>
      </div>
      <button className={backup ? 'btn' : 'btn primary'} disabled={busy} onClick={() => file.current?.click()}><FileUp/><span>{backup ? '选择备份文件' : '安装本地插件'}</span></button>
    </div>
    {(problem || error) && <p className="upload-error error" role="alert">{problem || error}</p>}
  </>
}
