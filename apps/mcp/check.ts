import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mcpConfig } from './config.ts'

// Test the generated command with a real read-only session. Do not query plugin data.
export async function checkMcp() {
  const server=mcpConfig(Number(process.env.PC_PORT||4317)).mcpServers['personal-center']
  const client=new Client({name:'personal-center-check',version:'0.1.0'})
  try {
    await client.connect(new StdioClientTransport(server))
    const {tools}=await client.listTools()
    const result=await client.callTool({name:'pc_catalog',arguments:{limit:1}})
    const reply=result.structuredContent as {data?:{total:number};error?:{code:string;message:string}}
    if(!reply?.data || result.isError) {
      throw Object.assign(new Error(reply?.error?.message??'无法读取能力目录'),{code:reply?.error?.code})
    }
    const {resources}=await client.listResources()
    return {connected:true,transport:'stdio',server:client.getServerVersion(),port:Number(server.env.PC_PORT),
      mode:'read',plugins:reply.data.total,resources:resources.length,tools:tools.map(tool=>tool.name)}
  } finally {await client.close()}
}
