# Senter

Senter 是一个本地优先的个人网页工作台。首页从空白开始，按需安装插件，把待办、便笺和系统监控放在一起。网页、CLI 和 Agent 共用同一个服务。

![Senter 首页示例，已添加待办清单和系统负载磁贴](docs/images/standard-widgets.png)

[产品与架构设计](docs/design.md) · [界面规范](DESIGN.md) · [插件接口 v1](docs/plugin-api.md) · [插件清单 Schema](packages/protocol/manifest.schema.json) · [Agent 使用 Skill](.agents/skills/personal-center/SKILL.md) · [Agent 开发 Skill](.agents/skills/personal-center-dev/SKILL.md)

## 开始使用

开发环境使用 Node.js 24.18 和 pnpm 11。请使用 Node.js 24.14 或更高版本。首次运行时，克隆仓库并安装依赖。

```powershell
git clone https://github.com/Lin928rain/Senter.git
cd Senter
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

打开 [http://127.0.0.1:4317](http://127.0.0.1:4317)。已经安装依赖并构建过时，直接运行 `pnpm start` 或 `node apps/server/main.ts` 即可。前台启动的服务可用 Ctrl+C 结束。

1. 首次打开时首页画布为空。点击 **添加磁贴** 可进入插件管理。可在 **设置 → 外观与首页** 启用空白引导或关闭点阵背景。
2. 打开 **设置 → 插件管理**。点击 **安装示例**，也可以选择或拖入自己制作的 ZIP。核对插件、权限与来源，确认信任后安装。
3. 「随手记」安装完成后，导航出现独立页面，设置中出现插件配置。此时首页依然没有磁贴。
4. 返回 **首页 → 添加磁贴**，分别添加「快速记录」和「便笺列表」。试着输入一条便笺，用 Ctrl+Enter 保存。可以再添加一个列表，将磁贴名称改为「重要事项」，显示范围设为「仅置顶」。
5. 右键点击磁贴或长按非交互区域打开操作栏，可选 **磁贴设置** 或 **编辑布局**。自定义名称显示在磁贴底部，留空时隐藏。长按后继续按住即可直接拖动。用键盘聚焦磁贴后按 Enter 或 Shift+F10 也能打开操作栏。
6. 编辑时拖动磁贴，拖右下角缩放。浮动按钮可复制、移除或输入位置与尺寸。界面行列从 1 开始，CLI 和 API 从 0 开始。单列下上下拖动只调整窄屏顺序，输入数值仍可调整宽屏布局。
7. 快速拖过其他磁贴可以重新排序。对准同尺寸磁贴停留约 0.3 秒，出现 **松开叠放** 时放手就会合并，移开即可取消叠放。也可从操作栏选 **叠放到…**。叠放后点击底部三角、圆点或在触屏左右滑动切换，聚焦磁贴时可用左右键。操作栏的 **拆出当前磁贴** 将当前一张移到空位。移动和缩放作用于整组，配置、复制和移除只作用于当前一张。
8. **保存布局** 提交草稿，**取消** 丢弃布局更改。移除磁贴会保留插件数据。
9. 点击顶栏的主页名称切换或管理主页。新主页从空白开始。各页独立排布，插件设置和业务数据共享。默认主页不能删除。
10. 窗口窄于 720 px 时导航移到底部。**全部** 可搜索插件和页面、查看最近使用、固定至多两个常用入口及打开通知。窄屏设置入口在 **设置目录**。
11. 画布按可用宽度切换单列、双列和宽屏。编辑时点 **布局选项** 调整单列和双列共用的顺序、当前布局高度、默认收起或隐藏。双列可指定整行。编辑模式会显示隐藏项。**恢复自动排列** 清除当前档位覆盖和单、双列共用顺序，仍需保存。详见[多尺寸规则](docs/responsive-layout.md)。

**仅安装你信任的本地代码。** 插件后端在独立 QuickJS 环境中运行，前端默认与工作台同源，可在清单或权限设置中启用隔离视图。打开 **设置 → 插件管理**，点击对应插件的盾牌可查看和撤销后端权限，也可单独调整 Agent 的读取与写入范围。联网插件还可按地址禁用访问、配置凭据、清除会话和查看访问记录。更新、回滚、卸载和恢复备份会清除受影响的凭据和会话。参阅[联网插件](docs/network.md)和[权限与隔离](docs/plugin-api.md#10-权限与隔离)。服务仅监听 IPv4 回环地址，未提供登录和多用户隔离。本机其他进程可调用 API。请勿直接暴露到公网、反向代理或导入来源不明的插件。

## 全局搜索与快捷操作

点顶部放大镜，或按 **Ctrl / ⌘ + K**。输入关键词查找主页、磁贴、页面、设置、通知和插件提供的内容。用 ↑ ↓ 选择，Enter 打开，Esc 关闭。搜索磁贴时会切到对应主页和叠放层。编辑布局时先保存或取消，再搜索。

点 **操作**、输入 `>` 或按 **Ctrl / ⌘ + Shift + K** 只看快捷操作。可添加磁贴、编辑布局，或填写插件提供的简短表单。选择插件操作后仍需提交。普通搜索会把非空关键词发给所有已启用且声明搜索源的插件，操作模式不调用内容搜索。

随手记和待办从 1.0.1 起支持内容搜索和快捷新建。已安装的旧版保留原功能，在插件管理中更新后即可使用新入口。插件可独立选择接入哪些能力，见[搜索与快捷操作协议](docs/plugin-api.md#7-全局搜索与快捷操作)。

## 跨插件自动化

在 **设置 → 自动化** 中新建规则。默认没有规则，安装插件不会自动建立关联。以完成待办后归档为例。

1. 在插件管理中安装或更新待办和随手记至 1.0.2。
2. 新建规则，触发事件选「待办 · 完成待办」，执行操作选「随手记 · 新建便笺」。可用关键词限定标题或正文。
3. 在便笺内容里填 `已完成 {{title}}`，点击 **预览规则**，核对示例后 **保存并启用**。
4. 完成一项待办，检查随手记和运行记录。暂停或删除规则不会撤销已写入的内容。

服务运行期间，关闭网页也能联动。默认只响应直接事件，串联下一步时在后续规则打开「接收其他规则产生的事件」。单条链最多三步，禁止循环。插件停用、卸载、更新和回滚会暂停相关规则，恢复整库后全部规则暂停。包发生变化时需重新编辑并预览。Agent 入口为 `node apps/cli/main.ts automations`，详见[自动化协议](docs/plugin-api.md#8-跨插件事件和自动化)。

## 插件更新与数据恢复

- 在 **设置 → 插件管理** 选择或拖入更高版本的 ZIP。核对版本、数据迁移和新增权限后点击 **信任并更新**。本地构建提供更高版本的标准或示例包时，也可以直接点对应行的 **更新**。
- 更新成功后点击插件行的回滚图标，可恢复上一次更新前的代码、数据、设置和仍存在的磁贴配置。保留当前主页排布和插件启停状态。新版本写入的内容会被替换。只保留一个回滚点，连续更新前建议先导出备份。
- 在 **设置 → 备份与恢复** 导出或选择 `.pcbackup` 文件。恢复会替换整个工作台，含全部主页、通知、插件代码、状态、设置、数据、保留的卸载数据和回滚点。浏览器偏好、内存采样和未提交的输入不在备份中。文件未加密，恢复会运行已启用的插件，请妥善保存且仅恢复可信文件。
- 恢复、回滚或重装保留数据的插件前会生成一份自动备份。它不包含更早的自动备份。需要撤销时先点 **下载自动备份**，再选该文件预览恢复。自动备份和当前库在同一数据库内，请另存一份到其他位置以防磁盘损坏。
- 在线备份上限为 128 MiB，超出时请停服备份整个数据目录。插件迁移和本地事务无法撤销文件系统或外部服务上的操作。详见[更新与迁移协议](docs/plugin-api.md#6-更新迁移与备份)。

## 第二阶段 · 标准插件

运行 `pnpm build` 并启动新版服务后，在 [设置 → 插件管理](http://127.0.0.1:4317/#/settings) 的 **标准插件** 中按需安装。也可手动选择 构建生成的 `dist/standard/todo.zip` 或 `dist/standard/monitor.zip`。安装不会改动首页。通过 **添加磁贴** 放置「待办清单」和「系统负载」。

- **待办** 支持项目、优先级、备注、截止时间、提醒时间、勾选完成与恢复。点任务名称即可编辑。页面可组合筛选和翻页。多个清单磁贴可分别配置项目、完成状态与日期范围。
- **系统监控** 每两秒读取本机 CPU 和物理内存。页面与磁贴可选最近 1、5、15 分钟，页面还显示逻辑处理器数量和系统运行时间。只在内存中保留最近 15 分钟，重启或停用会清空曲线。两项高负载告警默认关闭，可在插件设置中分别开启。
- **通知** 在安装带后台任务或定时提醒的插件后出现。未读消息、历史记录和后台任务状态可从左栏查看。站内通知保留最新 500 条。只要本地服务运行，关掉网页仍会采样和检查提醒。服务停止期间不采样，重新启用时补发未完成且尚未提醒的任务。只设置截止时间不会发送提醒。可在插件权限面板单独开启桌面通知，需保持工作台标签页打开。支持跳转的通知可以直接进入对应详情。

完整示例、筛选规则、运行边界见[第二阶段使用说明](docs/standard-plugins.md)。

## 更改外观

打开 [设置 → 外观与首页](http://127.0.0.1:4317/#/settings/preferences)，选择浅色、深色或跟随系统。主题色默认海蓝 `#1167D8`。可以点选色样、点吸管调色，或输入三位、六位 HEX。三位简写按 Enter 或离开输入框后生效，Esc 丢弃无效输入。**恢复默认** 只重置主题色。

偏好保存在当前浏览器的 `pc.preferences` 中，同源标签页自动同步。旧版设置保留原有模式、点阵和提示开关。首次打开仍是空白画布，右上角一直有添加入口。**空白首页提示** 只控制画布中央的引导。

[外观设置预览](docs/images/appearance.png) · [深色预览](docs/images/appearance-dark.png) · [安装随手记后的磁贴示例](docs/images/widgets.png)

## 从 Agent 使用

项目 Skill 放在 [`.agents/skills/personal-center`](.agents/skills/personal-center/SKILL.md)。在加载了项目 Skill 的会话中可请求「用 $personal-center 看看首页有哪些磁贴」。已有会话尚未发现该 Skill 时可以直接让 Agent 阅读这个文件。没有安装到全局目录。

使用 CLI 时保持服务运行，在项目根目录另开终端。以下命令展示随手记的查询方式，实际能力以本机已启用插件为准。

```powershell
node apps/cli/main.ts state
node apps/cli/main.ts catalog
node apps/cli/main.ts search 读书 --scope content --limit 10
node apps/cli/main.ts commands
node apps/cli/main.ts dashboard
node apps/cli/main.ts dashboards
node apps/cli/main.ts preview-layout 358
node apps/cli/main.ts describe personal.notes
node apps/cli/main.ts read personal.notes list
```

需要写入一条便笺时，可在 PowerShell 7 中使用 JSON 管道。

```powershell
@{body='整理本周计划'; pinned=$true} | ConvertTo-Json -Compress | node apps/cli/main.ts call personal.notes create -
```

`node apps/cli/main.ts --help` 显示所有命令。也可以使用 `pnpm pc catalog`。脚本需要纯 JSON 时优先直接使用 Node 入口。Web 端会定期检查服务版本并在窗口恢复焦点时同步外部改动。

### 通过 MCP 接入

在 **设置 → Agent 接口 → 接入 MCP** 选择 Codex TOML 或通用 JSON，复制配置并合并到可信客户端。默认只读。客户端在本机通过标准输入输出启动适配器，Senter 服务仍需运行。适配器不直接访问数据库，不额外监听网络端口。

```powershell
node apps/cli/main.ts mcp-check
node apps/cli/main.ts mcp-config
node apps/cli/main.ts mcp-config write
node apps/cli/main.ts preview personal.notes call create '{"body":"测试预览"}'
```

第一条命令启动临时只读 MCP 进程，检查握手、能力目录和资源发现。第二、三条生成不同访问模式的配置。最后一条需要先安装随手记，只验证输入并列出可能联动，不会创建记录。生成配置不会修改客户端或启用写入。模式范围、接入与排错见 [MCP 使用指南](docs/mcp.md)。

## 数据与运行

| 项目 | 约定 |
| --- | --- |
| 端口 | 默认 `4317`，用 `PC_PORT` 覆盖。CLI 与服务使用同一个端口 |
| 数据目录 | 默认项目根目录的 `.data/`。用 `PC_DATA_DIR` 指定其他目录。同一目录同时只能有一个服务 |
| 持久化 | `center.sqlite` 包含安装包内容、插件启停、数据、设置和布局。浏览器单独保存主题、点阵背景和引导偏好 |
| 备份 | 运行时使用「设置 → 备份与恢复」导出整库。备份整个数据目录时先关闭服务，避免漏掉 WAL 文件 |
| 移除磁贴 | 只删实例，业务数据不变 |
| 停用与卸载 | 停用时取消入口，卸载时移除插件代码。两者均保留数据、设置和布局占位。重装兼容的同 ID 插件可恢复 |
| 连接问题 | 确认使用 `127.0.0.1` 和对应端口。若数据目录已被占用，先连接已有服务或用另一个测试目录 |
| 服务日志 | 需要调试时设置 `PC_LOG=1`，分享日志前检查私人数据 |

## 第三阶段 · 让 Agent 开发插件

告诉 Agent 你希望添加的功能、首页展示什么，以及希望它能读取和执行什么。可直接说「用 personal-center-dev 做一个读书插件，支持登记、查询和窄屏磁贴，先在临时库验收并交付 ZIP」。两个 Skill 都随项目提供，无需全局安装。

```powershell
pnpm pc plugin new demo.reading plugins/reading
pnpm pc plugin check plugins/reading
pnpm pc plugin test plugins/reading
pnpm pc plugin pack plugins/reading
pnpm pc plugin preview plugins/reading
```

最后一条命令输出临时预览地址，用 Ctrl+C 结束。可以连续调节宽高、并排比较实例及切换明暗模式。test 和 preview 会执行本机代码，仅对可信插件使用。需要纯后端插件时创建命令加 `--template headless`。详见[开发与验收说明](docs/plugin-development.md)。

![同一磁贴在 600 与 280 像素宽度下共用数据](docs/images/plugin-preview.png)

## 开发与测试

```powershell
pnpm dev
```

开发网页默认在 [http://127.0.0.1:4318](http://127.0.0.1:4318)，代理到 4317 的服务。修改后端需重启开发命令。开发、生产默认共用数据目录，建议开发时使用独立目录和端口，例如：

```powershell
$env:PC_PORT='4417'
$env:PC_DATA_DIR='.local/dev-data'
pnpm dev
```

此时打开 4418。配置仅影响当前终端及其子进程。

### 更新可选示例

- **正常使用** 时运行 `pnpm build`，刷新页面即可。网页构建会附带这次打包的独立 ZIP，点击 **安装示例** 才下载、检查并显示确认窗口。网页和后台服务可以分开更新。
- **开发模式** 下运行 `pnpm build:example` 后刷新页面。新版开发服务会在下次读取时识别更新。
- **安装本地插件** 可以直接选择 `dist/example.zip` 或其他符合协议的 ZIP，无需重建网页。已经安装的插件保持原版本。同 ID 且版本更高的 ZIP 会进入更新预览。

| 命令 | 作用 |
| --- | --- |
| `pnpm check` | TypeScript 检查 |
| `pnpm build:example` | 独立打包示例到 `dist/example.zip` |
| `pnpm build:standard` | 打包两个标准插件到 `dist/standard/` |
| `pnpm build:web` | 只构建网页。没有示例 ZIP 时隐藏示例入口 |
| `pnpm test` | 临时数据库下检验安装、校验、持久化、并发与异常路径 |
| `pnpm test:e2e` | 构建生产包，在隔离数据目录中用 Playwright 验收 |
| `pnpm verify` | 顺序执行上述检查与测试 |

Windows 上优先使用已安装的 Edge。没有可用浏览器时可以执行 `pnpm exec playwright install chromium`。可用 `PC_BROWSER` 指定 Playwright 的浏览器通道。

## 工程结构与范围

- `apps/web` 为 React 应用外壳、插件页面、设置与 24 列布局。
- `apps/server` 为 Fastify 服务、注册表、Worker 运行时和 SQLite 持久化。
- `apps/cli` 为本地 JSON 命令行客户端。
- `packages/protocol` 与 `packages/plugin-sdk` 分别定义跨端契约和插件开发类型。
- `plugins/quick-notes` 为独立示例。它在安装前不会注册任何业务功能。
- `templates/` 提供完整与无界面模板，`tools/plugin.ts` 接入开发工具，`tools/pack.ts` 保留独立打包入口。相关开发流程见 [插件接口](docs/plugin-api.md)。

当前已实现前三阶段和第四阶段的 4.1 至 4.20。参阅[提醒、跨插件服务、隔离和诊断](docs/plugin-api.md#14-定时提醒与桌面通知)。插件可按声明使用[流式 HTTP、SSE、WebSocket、独立后台任务和 OAuth 登录](docs/network.md)。在通知页查看独立任务的进度、取消本次运行或立即重跑，在插件权限中授权登录。参阅[应用插件开发](docs/app-plugins.md)了解私有文件、数据库、静态资源和页面导航。插件后台任务可以生成持久站内事件并触发联动。自动检查远程更新、不可信插件托管与远程访问留在后续阶段。当前视图接口覆盖持久布局及磁贴绑定的数据，浏览器内尚未提交的草稿、临时搜索和外部网页 DOM 不在读取范围内。
