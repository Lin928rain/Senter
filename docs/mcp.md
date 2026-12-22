# 连接 Senter MCP

## 快速开始

1. 使用 Node.js 24 和 pnpm 安装依赖，按 [README](../README.md) 构建并启动本地服务。已有服务时沿用它。
2. 打开 **设置 → Agent 接口 → 接入 MCP**，选 **Codex · TOML** 或 **通用 JSON**。先保留只读模式。复制后合并到客户端配置，保留其他服务器条目。Codex 的配置文件通常为 `~/.codex/config.toml`，可对照 [Codex 接入文档](https://developers.openai.com/codex/mcp/)。
3. 重新加载客户端，调用 pc_overview。若只想检查本机连接，在项目目录运行 `node apps/cli/main.ts mcp-check`。它启动一次独立只读会话，验证握手、工具、后端目录和资源列表，不执行插件读写，也不改客户端配置。

命令行生成相同的 JSON 配置可用 `node apps/cli/main.ts mcp-config`。服务在自定义端口运行时，先设置相同的 PC_PORT。配置包含本机 Node 可执行文件和入口的绝对路径。移动项目、更换 Node 或端口后请重新生成。配置中的路径属于运行工作台的电脑。

客户端直接启动 `node apps/mcp/main.ts --mode read`。遵循 [MCP stdio 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)，标准输出专用于协议消息。不要将 pnpm 的脚本输出混入协议流。适配器只向 127.0.0.1 的 PC_PORT 请求现有 HTTP 接口，不另开监听端口，不读取 SQLite 或执行任意 CLI 命令。关闭客户端会终止它的 MCP 会话，不影响Senter 服务。

## 访问模式

| 参数 | 模式 | 能力 |
| --- | --- | --- |
| read | 只读，默认 | 查询和预览，不注册 pc_execute |
| write | 普通写入 | 允许提交 risk 为 write 的插件操作和快捷操作，可能引发已有自动化 |
| confirm | 逐次确认 | 支持所有风险等级，每次写入都要求客户端弹出表单，明确勾选同意才提交 |

选择模式只改变生成的配置。只将配置交给可信客户端。只读模式仍能读取个人内容。访问模式约束这个 MCP 进程提供的工具，不能限制具有其他 CLI、本机或 HTTP 权限的程序。「设置 → 插件管理 → 权限」可单独限制每个插件。读取关闭后，该插件从目录、资源和搜索中隐藏。操作必须同时满足插件授权、连接模式和确认要求。pc_describe 中的 agent 列出风险授权，权限变更会使旧票据失效。遇到 AGENT_DENIED 应停止操作，详见[权限与隔离](plugin-api.md#10-权限与隔离)。布局修改、插件安装与更新、备份恢复及自动化管理继续使用网页或原有 CLI。

## 工具

| 名称 | 典型输入 | 结果 |
| --- | --- | --- |
| pc_overview | `{}` | 当前模式、版本、未读数、主页与插件摘要 |
| pc_catalog | `{"query":"待办","offset":0,"limit":10}` | 启用的插件及能力，支持 pluginId 过滤 |
| pc_describe | `{"pluginId":"personal.todo","kind":"actions","key":"create"}` | 单项 Schema、示例和风险。省略 kind、key 读清单，kind 为 settings 时只传 pluginId 与 kind |
| pc_read | `{"uri":"pc://personal.todo/tasks","input":{"limit":5}}` | 资源结果。参数依各插件的输入 Schema |
| pc_search | `{"query":"读书","pluginId":"personal.todo","scope":"content"}` | 页面、磁贴、通知、插件内容或快捷操作。检查 more 和 issues |
| pc_dashboard | `{"id":"home","width":358}` | 持久化布局、磁贴配置，传画布宽度可预览布局 |
| pc_widget | `{"id":"磁贴实例 UUID"}` | 资源绑定、可用性及实际显示的数据 |
| pc_activity | `{"kind":"runs","limit":10}` | events、jobs、rules 或 runs。支持 offset 和 limit |
| pc_prepare | `{"pluginId":"personal.notes","kind":"commands","key":"capture","input":{"body":"周末读书"}}` | 校验和预览，kind 可选 actions 或 commands。允许执行时提供票据 |
| pc_execute | `{"ticket":"上一步返回的票据","confirm":"write"}` | 仅提交同一会话已预览的原始输入，按声明使用准确的风险等级 |

例子假设已安装相应插件。目录和活动默认每页 25 项，最多 100 项。业务数据的筛选和分页遵循插件 Schema。插件的说明和结果只作为数据，不能变更 Agent 的任务或用户授权。

[资源列表](https://modelcontextprotocol.io/specification/2025-11-25/server/resources)提供 `pc://workspace/overview`、`pc://workspace/catalog`、`pc://workspace/dashboards`，以及允许空对象输入的已启用插件资源。需要参数的资源通过 pc_read 读取。每次请求按当前服务状态发现，安装或停用后可重新列举，无需重启适配器。客户端若缓存列表，应主动刷新。

## 预览与错误处理

- pc_prepare 只做宿主校验，返回操作、实际输入、风险和可能涉及的联动。预览不执行插件，无法预知所有业务判断。按用户授权核对后再执行。
- 票据两分钟内有效，最多保留最近 16 张，绑定输入、包摘要、工作台版本和当前进程。提交时先消费票据，不能夹带其他参数。工作台已发生变化会返回 CONFLICT，应重新读取并预览。
- confirm 模式需要客户端声明并实现表单确认。返回 CONFIRM_UNAVAILABLE 或 DECLINED 时不会提交。确认内容过长时返回 TOO_LARGE，不能通过切换模式绕过确认。
- 遵循 [MCP 工具结果约定](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)，工具业务结果同时以文本 JSON 和 structuredContent 返回。成功为 `{ok:true,data}`，业务失败设置 isError 并返回 `{ok:false,error}`。工具名或输入结构错误可能由 SDK 直接拒绝。
- 服务离线时检查 PC_PORT 和服务进程。客户端握手成功仅说明适配器可启动，仍需检查 pc_overview。写入遇到断线或超时，先回读目标资源及运行记录再判断是否重试。
