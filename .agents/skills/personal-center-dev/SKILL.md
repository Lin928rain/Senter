---
name: personal-center-dev
description: 在 Senter 项目中为用户新建、修改、预览、测试和打包独立插件，或诊断清单、SDK 和视图问题。读取或操作已安装插件的数据用 personal-center。
---

# 开发 Senter 插件

在项目根目录用 Node.js 24 和 pnpm。下文命令接在 `node apps/cli/main.ts` 后。`plugin` 子命令无需启动日常服务。优先阅读 [插件协议](../../../docs/plugin-api.md)、[SDK 类型](../../../packages/plugin-sdk/index.ts) 和[开发工具说明](../../../docs/plugin-development.md)。

1. 先明确 Agent 要读的资源、能执行的操作及其副作用。检查同名 ID 与数据兼容性。新增业务写入独立插件，不修改宿主去导入它。修改已有插件时先读现有清单、实现和测试，保留 ID、数据结构及已有调用约定，数据变化先设计迁移。
2. 新建时用 `plugin new demo.reading plugins/reading --name 阅读记录` 生成带页面、磁贴、设置、读写和测试的模板。无界面插件加 `--template headless`。替换示例业务、描述、权限、输入输出 Schema、测试和尺寸说明。非空目录不可覆盖。
3. 把可查询内容声明为 resources，改写操作声明为 actions 并标注真实 risk。提供有意义的 example，限制输入字段。页面绑定资源的输入为 {}，磁贴为完整 config。前端从工厂参数接收 React，共用资源和操作。后端处理器依赖 data 和 settings，普通 data 持久化需 storage 权限。私有文件、缓存、数据集合、分包、页面参数和状态保留见[应用插件开发](../../../docs/app-plugins.md)。使用 files 和 database 时验证隔离、失败回滚、迁移与重新加载。遵循[后端运行约束](../../../docs/plugin-api.md#10-权限与隔离)。仅可从 node:crypto 导入 randomUUID，使用 node:os 的六项指标需 system 权限。不要依赖 Node 进程、任意本机文件、命令或原生网络。联网按[宿主请求接口](../../../docs/network.md)声明用途，凭据绑定精确 HTTPS 源，只能在 external 操作或显式联网任务中使用 context.network。test 和 preview 不开放后端联网，联网测试使用独立临时库和本机模拟服务。任务启用时立即运行，注意幂等和外部影响。实时连接声明 network.realtime，长任务声明 timeoutSeconds 并验证取消、冲突和回滚。公共 OAuth 客户端使用 secrets 字段的 oauth 配置，按[联网指南](../../../docs/network.md)验证回调和过期。
4. 有界面时按[多尺寸约定](../../../docs/responsive-layout.md)写明最小可用宽高、窄屏主操作与降级路径。按容器宽度重排，保留输入和键盘访问。避免强制缩放、横向溢出和固定桌面宽度。自绘手势区域用 data-interactive。可在 widgets[].responsive 声明 compactRows、mediumRows（2–48 行）和 preferWidth（96–2048 CSS px）。用预览器检查单列、双列、叠放高度和各变形阈值。首选宽度不保证最小宽度，内容仍需适配实际空间。不要在 v1 清单添加未定义字段。
5. 先 `plugin check 目录`。审查代码后，对可信插件用 `plugin test 目录`，根据 `skipped` 补足测试。用 plugin.test.json 在临时库验证写后读取，配置边界宽度。高风险操作不自动执行。需要交互时，以 `plugin preview 目录` 返回的 url 预览，在独立子进程用其 port 设置 PC_PORT 调 CLI。结束预览用 Ctrl+C。后端运行于独立 QuickJS，默认前端与宿主同源，清单 sandbox 可强制隔离。预览时查看运行诊断，检查服务依赖和失败记录，不要使用真实凭据或触发未获授权的外部操作。
6. `plugin pack 目录` 输出 ZIP、路径和摘要。交付前对 ZIP 运行 `plugin test 路径.zip`，必要时用临时服务核对网页和 CLI。修改宿主工具时运行 `pnpm verify`。报告交付路径、版本、验收结果和未覆盖项。

需要搜索或快速录入时参照[扩展协议](../../../docs/plugin-api.md#7-全局搜索与快捷操作)。声明 search 并实现同名只读处理器，通过页面 searchTarget 定位。commands 复用已有 action 和风险等级，只暴露需要的简单字段。在临时库检查 search、commands、command 和窄屏跳转。不得把用户搜索词传给外部服务。

联动按[自动化协议](../../../docs/plugin-api.md#8-跨插件事件和自动化)声明 contributes.events。只在状态变化时由 action 调用 emit，jobs 返回相同 type 的通知也可联动。仅允许适合后台本地写入的 write 命令显式声明 automatable。不得把敏感数据放进事件，不要直接访问其他插件存储。用临时库测试正常和循环分支。

MCP 自动发现启用插件，无需注册单独的服务器。按 [MCP 指南](../../../docs/mcp.md) 检查资源 URI、空对象可读性、必填参数、风险和联动预览。使用临时库对应的 PC_PORT 做 mcp-check。

升级已有插件时提升 version。若数据、设置或磁贴配置不兼容，先设计迁移，再提高 dataVersion（默认 1）并导出 Backend['migrate']。按[迁移指南](../../../docs/plugin-development.md)在临时库验证旧数据升级、跨版本、失败不落库及回滚。不得在迁移中调用外部服务。首次安装不会调用 migrate。

仅当用户要求安装到日常库时，按 personal-center 的 inspect 与 install 流程执行。同 ID 已安装时不要自动卸载。安装、启用、调用与加入首页分别按请求处理。

按[提醒与跨插件服务协议](../../../docs/plugin-api.md#14-定时提醒与桌面通知)使用 reminders、services 和 imports。验证停用补发、重复编号覆盖、只读服务的授权、兼容更新时选择保留和不兼容时解除授权。在临时库联调，不修改日常插件授权。
