import type { DatabaseSync } from 'node:sqlite'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { AppError, ensure } from './errors.ts'

export interface VaultState {
  expires?:Record<string,number>
  secrets: Record<string,string>
  jars: Record<string,string>
}

// Wrap only the random database key. No plugin input, key or password in argv.
function windowsKey(input:Buffer, protect:boolean) {
  const shell=join(process.env.SystemRoot!, 'System32','WindowsPowerShell','v1.0','powershell.exe')
  const operation=protect?'Protect':'Unprotect'
  const script=[
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$out=[Security.Cryptography.ProtectedData]::'+operation+'($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Write([Convert]::ToBase64String($out))'
  ].join(';')
  const result=execFileSync(shell,['-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true, input:input.toString('base64'),timeout:5000,stdio:['pipe','pipe','pipe']
  })
  return Buffer.from(result.toString(),'base64')
}

// Cookie jars are keyed by session name and origin, or * for a session-wide jar. A group can span several SSO origins.
export function resetSessions(state:VaultState, sessions?:string[]) {
  if (!sessions) { state.jars={}; return }
  for (const key of Object.keys(state.jars)) if (sessions.includes(key.split(' ')[0])) delete state.jars[key]
}

export class Vault {
  private db:DatabaseSync
  private key?:Buffer
  constructor(db:DatabaseSync) {
    this.db=db
    db.exec('CREATE TABLE IF NOT EXISTS vault_key (id INTEGER PRIMARY KEY CHECK(id=1), wrapped BLOB NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS plugin_vault (id TEXT PRIMARY KEY, payload BLOB NOT NULL)')
  }

  private master() {
    if (this.key) return this.key
    try {
      let key:Buffer
      if (process.platform==='win32') {
        const row=this.db.prepare('SELECT wrapped FROM vault_key WHERE id=1').get()
        if (row) key=windowsKey(Buffer.from(row.wrapped as Uint8Array),false)
        else {
          key=randomBytes(32)
          const wrapped=windowsKey(key,true)
          if (!wrapped.length) throw new Error()
          this.db.prepare('INSERT INTO vault_key VALUES (1,?)').run(wrapped)
        }
      } else {
        key=Buffer.from(process.env.PC_VAULT_KEY ?? '', 'base64')
      }
      if (key.length!==32) throw new Error()
      this.key=key
      return key
    } catch {
      throw new AppError(503,'VAULT_LOCKED','无法使用本机凭据库，请检查系统账户或密钥配置')
    }
  }

  load(id:string):VaultState {
    const row=this.db.prepare('SELECT payload FROM plugin_vault WHERE id=?').get(id)
    if (!row) return {secrets:{},jars:{}}
    const bytes=Buffer.from(row.payload as Uint8Array)
    const key=this.master()
    try {
      const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
      decipher.setAAD(Buffer.from(id))
      decipher.setAuthTag(bytes.subarray(12,28))
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString())
    } catch { throw new AppError(503,'VAULT_LOCKED','无法解锁该插件的凭据') }
  }

  save(id:string, value:VaultState) {
    if (!Object.keys(value.jars).length && !Object.keys(value.secrets).length) return this.remove(id)
    const raw=Buffer.from(JSON.stringify(value))
    ensure(raw.length<=512*1024,'凭据和会话总量超限')
    const nonce=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',this.master(),nonce)
    cipher.setAAD(Buffer.from(id))
    const body=Buffer.concat([cipher.update(raw),cipher.final()])
    this.db.prepare('INSERT OR REPLACE INTO plugin_vault VALUES (?,?)')
      .run(id,Buffer.concat([nonce,cipher.getAuthTag(),body]))
  }

  remove(id:string) { this.db.prepare('DELETE FROM plugin_vault WHERE id=?').run(id) }
  removeAll() { this.db.exec('DELETE FROM plugin_vault') }
}
