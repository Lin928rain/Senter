import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { makeServer } from './server.ts'

const args=process.argv.slice(2)
const mode=args.length===0?'read':args.length===2 && args[0]==='--mode'?args[1]:undefined
if(mode!=='read' && mode!=='write' && mode!=='confirm') {
  console.error('用法 node apps/mcp/main.ts [--mode read|write|confirm]')
  process.exitCode=1
} else {
  const mcp=makeServer(mode)
  await mcp.connect(new StdioServerTransport())
}
