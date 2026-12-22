import { fileURLToPath } from 'node:url'
import type { AgentMode, McpConfig } from '../../packages/protocol/index.ts'

export function mcpConfig(port:number,mode:AgentMode='read'):McpConfig {
  if (!Number.isInteger(port) || port<1 || port>65535) throw new Error('无效的 PC_PORT')
  if (!['read','write','confirm'].includes(mode)) throw new Error('MCP 模式应为 read、write 或 confirm')
  return {mcpServers:{'personal-center':{
    command:process.execPath,
    args:[fileURLToPath(new URL('./main.ts',import.meta.url)),'--mode',mode],
    env:{PC_PORT:String(port)}
  }}}
}
