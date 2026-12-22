# Senter 插件接口 v1

本页覆盖第一阶段至 4.6。新建、运行、验收与打包见[开发指南](plugin-development.md)。长期规划见 [设计文档](design.md)。开发时优先查阅 [类型定义](../packages/protocol/index.ts)、[清单校验规则](../packages/protocol/manifest.schema.json)、[SDK](../packages/plugin-sdk/index.ts) 和 [标准插件](standard-plugins.md)。

## 1. 交付方式

插件是独立的 ZIP。根层文件名固定，禁止额外目录、重复项和其他文件。清单必须存在，按功能提供另外两个文件。所有内容均为 UTF-8。

| 文件 | 条件 | 职责 |
| --- | --- | --- |
| `manifest.json` | 必需 | 声明兼容版本、唯一 ID、权限和扩展点 |
| `frontend.mjs` | 提供 pages 或 widgets 时必需 | 默认导出一个接收宿主 React 的工厂 |
| `backend.mjs` | 提供 resources、actions 或 jobs 时必需 | 按名称导出处理函数表 |

ZIP 和每个解压后的模块上限均为 4 MiB，清单上限 128 KiB。预览读取 ZIP、检查 CRC、校验清单及 Schema，不加载入口。安装时再次检查摘要，启动并验证后端，然后写入 SQLite 并注册。前端在打开对应页面或磁贴时按摘要加载。服务端不执行前端代码，前端运行错误由页面或磁贴就地提示。安装包中的代码需自行审查，摘要只用于核对预览和安装的字节是否相同。

开发源码目录可以只含三项。

```text
plugins/my-plugin/
  manifest.json
  frontend.tsx
  backend.ts
```

```powershell
node tools/pack.ts plugins/my-plugin
```

输出到 `plugins/my-plugin/dist/my-plugin.zip`，可额外传入目标 ZIP 路径。打包脚本用 esbuild 合并每个入口的依赖，再调用服务端同一套清单校验。不要在前端另打包一个 React。依赖包、图片、样式需打入对应模块。后端仅可引入[允许的模块](#10-权限与隔离)，没有相对文件入口。开发 TypeScript 插件时参考示例的 workspace 依赖声明。

## 2. 最小实例

下列例子是一个仅提供 Agent 读取能力的插件。创建 `manifest.json` 和 `backend.ts` 即可打包。安装后不会新增导航、页面或磁贴。

```json
{
  "apiVersion": 1,
  "id": "demo.clock",
  "name": "本机时间",
  "version": "1.0.0",
  "description": "读取服务端当前时间",
  "icon": "clock",
  "permissions": [],
  "contributes": {
    "resources": [
      {
        "id": "now",
        "title": "当前时间",
        "description": "返回 ISO 8601 UTC 时间",
        "inputSchema": { "type": "object", "additionalProperties": false },
        "outputSchema": { "type": "string", "format": "date-time" }
      }
    ]
  }
}
```

```typescript
export const resources = {
  now() { return new Date().toISOString() }
}
```

安装后运行 `node apps/cli/main.ts read demo.clock now`。如需完整交互界面，参考 [便笺清单](../plugins/quick-notes/manifest.json)、[前端](../plugins/quick-notes/frontend.tsx) 和 [后端](../plugins/quick-notes/backend.ts)。

## 3. 清单与扩展点

- `apiVersion` 固定为整数 1。`version` 按三个十进制段填写。ID 由小写字母开头，可含数字和连字符。插件 ID 至少两段，以点隔开，例如 `personal.notes`。局部 ID 只有一段，同一扩展点内唯一。已发布的 ID 应保持稳定。
- `icon` 从 Schema 的枚举选择。`permissions` 声明 storage、network、filesystem、system 中实际使用的能力。运行时按[权限与隔离](#10-权限与隔离)执行。network 和 filesystem 为预留项。**需要执行本地代码的插件必须可信。**
- `contributes` 至少提供一项有效的扩展。页面、磁贴、设置、资源、操作、任务、搜索源和快捷操作均为数组。不使用的项可省略。
- `pages[]` 含 id、title、可选 navigation 与 resource。navigation 为 true 时注册导航入口。页面地址为 `#/p/<插件ID>/<页面ID>`。没有导航的页面也可通过 `openPage` 打开。
- `widgets[]` 含 id、title、description、size、minSize、可选 config 与 resource。尺寸为 [宽, 高] 网格单位。默认尺寸必须大于等于最小尺寸。范围为宽 1–24、高 2–48。每个实例分别保存 config。
- `settings[]` 和 `widgets[].config[]` 使用同一套表单定义。字段有 id、title、可选 description、type、default。toggle 对应布尔值，text 对应最多 512 个字符，choice 需另给 choices 数组，每项是 value 与 label 字符串。默认值须在选项中。设置通过宿主生成表单，适用于普通配置。不要在普通配置中保存凭据。
- `resources[]` 和 `actions[]` 均含 id、title、description、inputSchema、outputSchema，可选 example 为输入示例。使用同步 JSON Schema Draft 7，输入必须是对象，建议明确 required 与 additionalProperties。可使用标准格式校验。输出必须是可序列化的 JSON。操作另填 risk，允许 write、destructive、external、system。
- `resource` 指同一插件已声明的资源 ID。页面默认传空对象，磁贴传完整 config。资源应接受所有合法配置。同一个读取逻辑供组件和 Agent 的 widget 命令使用。内容型视图应绑定资源，纯输入控件可以省略。

## 4. 运行时

### 前端

开发新插件时请参考[多尺寸布局与插件适配](responsive-layout.md)。按磁贴实际内容宽度变形，测试窄屏主操作。4.1 起 v1 允许可选的 `widgets[].responsive`，如 `{"compactRows":6,"mediumRows":5,"preferWidth":380}`。前两项是单列、双列推荐行数（整数 2–48），缺省使用宽屏实例高度。外框高为行数 × 52 − 12 CSS px。preferWidth 是期望的外框宽度（整数 96–2048），超过双列半行可用宽度时占整行。宽屏超过 12 列的磁贴也默认整行。叠放取成员中最大的高度和宽度需求，实例覆盖优先。旧包无需改动。旧版严格校验清单的宿主不接受新字段。

`frontend.tsx` 默认导出 `Frontend` 工厂，参数必须接收宿主 React。使用经典 JSX 转换，组件定义放在工厂内部。示意结构如下。

```tsx
import type { Frontend, ViewProps } from '@pc/plugin-sdk'

export default ((React) => {
  function Summary({ result, refresh }: ViewProps) {
    return <button onClick={refresh}>{String(result)}</button>
  }
  return { widgets: { summary: Summary } }
}) satisfies Frontend
```

工厂返回 pages 和 widgets 两个可选映射。键和清单中的局部 ID 相同。宿主提供以下 props。

| 属性 | 语义 |
| --- | --- |
| instanceId | 磁贴实例 UUID，页面中缺省 |
| config / settings | 当前实例配置与插件全局设置，按只读方式使用 |
| result | 绑定资源返回值，未绑定时为 null |
| read(id, input?) | 调用同一插件的资源，返回业务结果 |
| call(id, input?) | 调用同一插件的操作。高风险操作由宿主弹出确认，成功后同步数据 |
| refresh() | 重新获取当前视图绑定的资源 |
| openPage(id) / openSettings() | 导航至本插件指定页面或设置 |

磁贴无宿主标题栏，按实际内容区大小布局并自行滚动。叠放组底部为切换区，鼠标端占 24 px，触屏约 32 px。切到后台时 React Activity 隐藏视图并清理副作用，切回时恢复组件状态并重新读取资源。不要把业务持久化依赖于组件挂载。

使用原生按钮、链接和表单元素。自绘交互区（例如可横拖的时间线）在根节点设置 `data-interactive`，让宿主跳过该区域的长按与横滑。给磁贴保留一块可长按的普通区域。将样式限制在插件独有类名下，可使用宿主变量 `--ink`、`--text`、`--muted`、`--line`、`--surface`、`--accent`。组件卸载时清理订阅和定时器。提供错误反馈，避免操作执行中重复提交。

主题继承自网页。用 `--primary` 作主按钮填色，前景必须成对使用 `--on-primary`，因为用户可以选纯白、亮黄或纯黑。链接和图标使用 `--accent`，浅选区用 `--accent-bg`，交互边界用 `--accent-stroke`，键盘焦点用 `--focus`。这些颜色会随明暗模式调整。无需让插件读取浏览器偏好，也无需为样式变化刷新资源。完整约定见[界面规范](../DESIGN.md)。

```css
.my-plugin .save {
  background: var(--primary);
  color: var(--on-primary);
  border: 1px solid var(--accent-stroke);
}
.my-plugin .save:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
```

### 后端

宿主为每个启用的后端启动一个 Worker，在其中创建独立 QuickJS 环境。导出 `resources`、`actions`，每个键对应一个清单能力。处理函数签名为 `(input, { data, settings }) => Json | Promise<Json>`。使用模块内变量只适合缓存，重启后会丢失。

1. 每次调用获取该插件的数据副本。设置只读。只有声明了 storage 的插件可以持久化 data，且其根必须是对象。
2. 资源调用不保存修改。操作调用先校验输入，再执行，结果通过输出校验后才提交 data。抛出错误或输出校验失败不会提交。外部系统副作用不能由本地数据库回滚。
3. 同一插件的调用、设置修改与启停按顺序执行。不同插件独立运行。单次执行超时 10 秒，超时后停止对应 Worker，可在插件管理中重新启用。单次返回 JSON 不超过 4 MiB，插件 data 不超过 8 MiB。
4. 禁止把用户输入、外部数据或插件返回内容当成 Agent 指令。按用户授权校验调用目标。高风险请求需明确确认。若操作涉及外部写入，应自行提供去重和幂等语义。

### 后台任务与事件

第二阶段在 v1 清单中增加可选的 `contributes.jobs` 数组。旧包无需迁移。每个插件最多 8 项，id 遵循局部 ID 规则，title 为 1 到 80 字符，intervalSeconds 为 1 到 86400 的整数。插件安装预览列出这些任务，确认并启用后自动执行。后台任务没有供网页或 Agent 任意触发的调用入口。

```json
{ "jobs": [{ "id": "check", "title": "检查提醒", "intervalSeconds": 5 }] }
```

后端导出同名函数。输入固定为空对象，第二个参数与操作相同。以下示例需声明 storage 权限。

```ts
import type { Backend } from '@pc/plugin-sdk'
export const jobs: Backend['jobs'] = {
  check(_, { data }) {
    if (data.sent) return []
    data.sent = true
    return [{ type: 'ready', title: '首次检查完成' }]
  }
}
```

首次调度在启用后立即排队。每次结束后按指定间隔等待，和同插件的读写串行执行。关闭网页不影响任务。普通异常和无效输出记录在 jobs 接口，下轮自动重试。超时或 Worker 退出会停止该插件。停用、卸载及服务关闭时撤销调度。重启不回放漏掉的每一轮，插件按自己的持久化状态决定是否补发。

每轮返回 0 到 32 个事件。type 符合局部 ID 格式，title 为 1 到 200 字符，body 和 ref 可选，分别最多 512 和 128 字符。ref 可存任务等业务对象 ID。只允许这些字段，宿主分配递增 id、pluginId、jobId、createdAt 和 read。事件与变更过的插件数据在同一 SQLite 事务提交。失败时不会留下部分结果。无状态变化时不写库，内存采样不触发全站重载。仅保留全站最近 500 条，停用和卸载不会撤回已有记录。不要放入凭据或私密原文。

## 5. HTTP 与 CLI

默认前缀为 `http://127.0.0.1:4317/api/v1`。API 请求需要 `X-PC-Client: 1`，同源 ESM 模块加载除外。此标识用于区分普通浏览器请求，不是身份凭证。JSON 写入设置 `Content-Type: application/json`。CLI 与网页调用同一套接口，CLI 命令均接在 `node apps/cli/main.ts` 后。

| 请求 | CLI / 用途 |
| --- | --- |
| GET /state | state，列出安装状态、设置、清单、首页、未读 notifications 和可选 standard 包摘要，本地示例可用时附带 example 摘要 |
| GET /standard/:digest | 从 dist/standard 读取与摘要匹配的独立 ZIP，仍需走预览与确认安装 |
| GET /jobs | jobs，已启用任务的周期、当前启用期运行次数、最近一次结束时间和错误 |
| GET /events | events [插件ID]，按新到旧查询事件，CLI 可筛选来源 |
| PUT /events/:id/read | ack 编号，标记已读，不修改业务数据 |
| GET /example | 读取服务所在项目的可选示例 ZIP，缺失时返回 404。用于开发模式 |
| GET /version | 轻量变更标识，网页检测外部写入 |
| POST /search | search 关键词 [--scope all 或 content 或 commands] [--plugin 插件ID] [--limit 数量] |
| GET /commands | commands [插件ID]，列出插件快捷操作 |
| POST /plugins/:id/commands/:key | command 插件ID 快捷操作ID [JSON 或 -] [--confirm 风险等级] |
| GET /catalog | catalog [关键词]，启用的资源和操作摘要。关键词由 CLI 过滤 |
| GET /plugins/:id | describe ID 读取清单。schema ID read 或 call 能力ID 取单项定义。validate 加输入 JSON 仅校验。settings ID 获取版本与设置 |
| POST /plugins/:id/resources/:key | read ID 资源 [JSON] |
| POST /plugins/:id/actions/:key | call ID 操作 [JSON]，高风险需显式 `--confirm 风险等级` |
| GET /dashboard | dashboard，读取默认主页 home |
| GET /dashboards · GET /dashboards/:id | dashboards 列出有序主页，dashboard ID 读取单页 |
| POST /dashboards | board create 名称，提交 name 和可选小写 UUID id |
| PUT /dashboards/:id | board rename ID revision 名称，或 board up/down ID revision。请求含 action 和 revision，重命名时加 name |
| DELETE /dashboards/:id | board remove ID revision --confirm remove，请求体含 revision |
| PUT /dashboard | layout JSON，提交含 id、revision 和完整 widgets 的布局，省略 id 指 home |
| GET /dashboard/widgets/:id | widget UUID，返回 dashboardId、实例、可用性、资源与业务结果 |
| POST /packages/inspect | inspect 路径，以 application/zip 发送二进制，返回 manifest、digest |
| POST /packages/install | install 路径 digest，发送原包并带 X-PC-Digest |
| PUT /plugins/:id/enabled | enable ID 或 disable ID，发送 `{"enabled":true}` 启用，false 停用 |
| PUT /plugins/:id/settings | settings ID JSON，发送插件 revision 和 settings 完整对象 |
| DELETE /plugins/:id | uninstall ID --confirm uninstall，卸载代码，保留用户数据和实例 |

生产网页构建从同一份 ZIP 生成示例条目和独立文件 `/examples/<digest>.zip`。这是静态资源，不会注册或运行插件。只有点击安装示例才获取 ZIP，并按本地插件的流程调用 `/packages/inspect`，将返回的摘要与网页构建记录的摘要核对。用户确认后，`/packages/install` 再次校验同一份字节。不存在文件或摘要不一致时提示刷新，不回退到其他版本。

资源和操作调用的请求体直接是对应 inputSchema 的对象，返回 `{"result": ...}`。目录中的资源地址可直接用于 CLI，例如 `node apps/cli/main.ts read pc://personal.notes/list`。风险确认使用 HTTP 头 `X-PC-Confirm`，值与实际 risk 相同。UI 和 CLI 的确认只防止误操作，不是鉴权。失败响应通常包含 `error.code` 和 `error.message`。400 表示输入不合法，403 表示来源或确认问题，404 表示目标不存在，409 表示版本冲突、未启用或重复安装，422 表示插件执行失败，502 表示返回值异常，503 表示运行时不可用。

`state.dashboards` 是按显示顺序排列的主页数组，单页含 id、name、revision、widgets。`state.dashboard` 继续返回默认主页 `home`。默认主页可以重命名和排序，不能删除。名称去除两端空白后唯一，长度 1–40。创建时版本为 0，排序同时递增两张主页的版本。删除只移除该页及其磁贴。变更接口返回新快照。启动时旧库自动补齐名称和顺序，保留原布局、插件数据和版本。每页最多 100 个实例，实例 ID 在所有主页中唯一。每项含 id、pluginId、type、config、x、y、w、h。可选 title 为实例自定义名称，最多 40 字符，填写后在磁贴底部显示，与叠放切换控件共用一行，不参与资源查询。新 id 用 UUID。坐标从 0 开始，24 列、最多 500 行。更新时保留其他实例。出现 CONFLICT 后重新读取再合并，不要循环覆盖。

- 同一个 `stackId`（UUID）标识一组叠放磁贴。组内至少两个实例，x、y、w、h 与可选的 `compactOrder`、`responsive` 必须完全相同。只有同组允许重叠。组内顺序沿用 widgets 数组顺序，每个成员仍须满足对应插件的最小尺寸。各层都可以通过 `widget <实例ID>` 独立读取。拆出时清除该成员的 stackId 并移到空位，若组内只剩一张也要清除其 stackId。
- 可选的 `compactOrder` 是 0 至 99 的整数，窄屏按升序排列，未指定的排在后面，同序按 y、x 排列。原有布局缺省这两个字段即可，无需迁移。叠放、移动与排序都通过带 revision 的完整布局提交，切换当前显示层仅影响前端。
- 实例的 `responsive` 可分别含 compact、medium。两者均支持布尔值 hidden、collapsed 和 2–48 的整数 rows，medium 另支持布尔值 full（整行或半行）。均可省略。旧客户端省略整个 responsive 时服务沿用该实例已存覆盖项，显式传空对象可清除。恢复自动排列时删除对应档位和共享 compactOrder。
- `preview-layout 358 [主页ID]` 用指定画布宽度推导 mode、total、boxes。每项包含同一位置的实例 ids、x/y/width/height（CSS px）、hidden、collapsed。隐藏项保留标记且尺寸为零。结果不包含临时展开、当前叠放层及未提交的编辑状态。

## 6. 更新、迁移与备份

### 版本和迁移

- `version` 使用三段十进制数逐段比较，例如 1.10.0 高于 1.9.0。更新包必须与目标插件同 ID 并严格升版。安装接口继续拒绝重复 ID。更新不改变启停状态，停用插件也会在确认后短暂加载新后端以验证入口和迁移。
- `dataVersion` 是可选清单整数，范围 1 至 1000000。旧包及旧库缺省为 1。宿主启动时给旧库增加数据版本与回滚点列，不改写业务数据。卸载保留数据版本，移除当前代码及其回滚点。重装或更新不能降低数据版本。
- 若 dataVersion 大于 1，后端必须导出 `migrate`。已有数据升级时调用一次，输入为 `{from,to,data,settings,widgets}`，输出为 `{data,settings,widgets}`，可异步。新装且无保留数据时从空对象和默认设置开始。相同数据版本不运行迁移，新增设置和磁贴字段由宿主补默认值。改名、删除字段或变更语义时升数据版本，并覆盖所有支持的起始版本。
- widgets 包含所有主页中属于该插件的 `{id,type,config}`。必须完整返回且保持 ID 与类型。宿主负责坐标、标题、叠放、响应式选项和布局版本。目标版本必须仍提供已用类型，并满足最小尺寸及配置校验。
- 迁移在候选 Worker 内处理副本，限时 10 秒，结果最多 32 MiB，data 仍为最多 8 MiB 的对象。非空持久化数据需要 storage 权限。迁移仅处理输入，不应写文件、触发任务或访问外部服务。候选后端和当前后端使用独立的 QuickJS 实例，遵循相同的模块限制。
- 同插件的更新、调用及后台任务串行。候选启动、迁移或校验失败时丢弃候选，保留旧插件。成功时在一次 SQLite 事务中写入代码、设置、数据、受影响的配置和上一个版本的回滚点，提交后切换任务。后端启动成功不保证前端视图正确，发布前需独立运行插件验收。
- `PluginInfo.rollback` 包含上次更新前的 version、createdAt、permissions。回滚恢复该时点代码、设置、数据及仍存在的实例配置。当前启停状态、其他插件、主页排列和通知不变。新增实例必须兼容旧版，否则回滚失败。回滚成功后消耗该点。外部系统副作用无法回退。

### 维护命令

| 命令 | 接口 | 校验与结果 |
| --- | --- | --- |
| `inspect 包.zip` | POST /packages/inspect | 只检查，返回 manifest、digest，已有安装另含 current.version、current.revision、current.permissions。有保留数据时返回旧 dataVersion |
| `update 包.zip digest revision --confirm update` | POST /packages/update | 同一 ZIP，X-PC-Digest 和 X-PC-Revision 来自预览 |
| `rollback 插件ID revision version --confirm rollback` | POST /plugins/:id/rollback | JSON 含插件 revision 与工作台 state.version |
| `backup 文件.pcbackup` | GET /backup | 导出当前库。加 --recovery 读取 /backup?recovery=1。CLI 拒绝覆盖已有文件 |
| `backup-inspect 文件.pcbackup` | POST /backup/inspect | 静态校验，返回摘要 digest、当前工作台 version、备份时间、范围、插件及启停权限 |
| `restore 文件.pcbackup digest version --confirm restore` | POST /backup/restore | 同一备份文件，X-PC-Digest 和 X-PC-Version 来自预览 |

变更操作必须传对应的 X-PC-Confirm 值 update、rollback 或 restore。ZIP 使用 application/zip，备份传输使用 application/octet-stream。版本不匹配时返回 409，重新预览并核对变化。CLI 返回摘要，HTTP 变更返回完整状态。

### 备份边界

`.pcbackup` 为 PersonalCenter/1 格式，首行是格式标识、空格和正文的 SHA-256 十六进制摘要，换行后是 UTF-8 JSON。摘要用于检测损坏，不提供来源认证。文件未加密，最大 128 MiB。内容包括主页与磁贴、插件代码及其状态与数据、保留的卸载数据、回滚点、站内通知和自动化规则。恢复后规则全部暂停。兼容没有 rules 的旧备份。排除运行记录、待投递事件、当前浏览器偏好、临时输入、监控内存样本和历史自动备份。

静态预览不运行代码。确认恢复时先阻止新写入并等待在途调用结束，复核状态版本，启动备份内启用的候选后端。全部成功才在单个事务里保存原库自动备份并替换数据。主页与插件版本递增，旧页面草稿需要重新核对。自动备份仅保留一份，恢复、回滚或带数据重装都会替换它。可用 state.recovery 查看时间和原因。请先导出重要的自动备份。

## 7. 全局搜索与快捷操作

两个可选扩展点互相独立，沿用 apiVersion 1。未接入的插件仍能按页面、磁贴等宿主元数据定位。停用或加载失败的插件不参与检索和调用。

### 内容搜索

```json
{
  "search": [{ "id": "notes", "title": "便笺正文", "page": "notes" }],
  "commands": [{
    "id": "capture", "title": "新建便笺", "action": "create",
    "fields": [{ "id": "body", "title": "便笺内容", "multiline": true }]
  }]
}
```

- 上述字段放在 `contributes` 下。每个插件最多声明 4 个搜索源，page 引用自己的页面 ID。后端导出 `search` 对象，每个同名处理器接收 `({query,limit}, {data,settings})`，返回数组或解析为数组的 Promise。按相关性返回至多 limit 项。宿主可多请求一条判断截断，处理器收到的 limit 最大 51。
- 每项只含 `{ref,title,detail?}`。同一来源内 ref 唯一，使用稳定标识。ref 和 title 都不能是空白，最长分别为 256 和 200 个字符。detail 最长 512 个字符。返回适于展示的纯文本摘要。由宿主构造路径，打开页面时传入 `ViewProps.searchTarget = {source,ref}`，页面据此定位、读取详情。处理同一页面再次选择以及记录已删除的情况。
- HTTP 请求体为 `{query,scope?,pluginId?,limit?}`。query 是最长 160 的字符串，去除首尾空白。limit 默认 30，可取 1–50。scope 默认 all，同时检索宿主条目、快捷操作和插件内容。content 只检索插件内容，commands 只检索快捷操作。指定 pluginId 只查该启用插件。空关键词只列入口，不查业务内容、通知正文和磁贴实例。
- 响应为 `{results,issues,more}`。results 按标题匹配程度排序。kind 为 board、widget、page、settings、event、content、host 或 command。content 命中含 pluginId、source、ref、path，command 含 pluginId、ref、risk、digest。more 表示结果截断。issues 用 pluginId、source、message 报告来源异常。界面数据过期时应重新查询。
- 不建立业务数据副本索引。非空检索词会传给范围内所有声明的搜索源。搜索处理器应只查本地数据，不能写入或向外发送查询。宿主丢弃对 data 副本的更改，模块内临时状态可能保留。跨插件并发查询，同插件串行。1.2 秒后先返回已取得的结果，已在执行的处理器仍受 Worker 的 10 秒限制。

### 快捷操作

- 最多声明 32 个 commands。每个 command 关联当前插件已声明的 action。fields 最多 12 项，id 对应输入 Schema 顶层 properties，title 用作标签，multiline 仅适用于字符串。支持明确声明类型的 string、boolean、integer、number，必须覆盖所有必填字段。没有字段时输入须允许空对象。复杂输入请在插件页处理。
- GET /commands 只列启用插件的快捷操作，附带插件信息、包摘要、风险和输入 Schema。宿主的添加磁贴与编辑布局只作为页面入口，Agent 通过布局接口处理。命令执行只接受 fields 声明的字段，沿用原 action 的输入输出校验、风险确认、事务及结果格式。
- HTTP 调用时传当前包的 `x-pc-digest`，包变化返回 409。CLI 在执行前自动读取当前摘要。除 write 外还要明确确认并传 `x-pc-confirm` 或 CLI 的 `--confirm`，值为实际风险等级。搜索、选择和打开表单均不执行插件操作。

## 8. 跨插件事件和自动化

### 声明与发布

v1 新增可选的 `contributes.events` 和 `commands[].automatable`。未声明的旧插件继续按原方式运行。GET /catalog 和插件安装预览展示事件与允许联动的命令。事件源和目标必须是两个已启用的不同插件。宿主负责传递，插件不需要获得其他插件的存储或调用权限。

- events 最多 32 项，含唯一的局部 id 和 1–80 字符的 title。声明事件需要至少一个操作或后台任务。
- 操作处理器通过第二个参数中的 `emit({type,title,body?,ref?})` 发布，type 须是声明的事件 ID。复用第 4 节的事件条数与字段限制。无效或未声明的事件使本次操作整体失败。只在状态真正变化时发布，避免重试导致重复事件。操作事件仅供联动，不会增加站内通知。
- jobs 仍返回站内通知数组。其中 type 出现在 events 的项同时交给自动化。不会回放启用规则前的历史通知。
- 目标 command 必须显式标记 `automatable: true`，对应 action 的 risk 必须为 write。只开放适合无人值守的本地写入。禁止将外发、破坏性或系统操作标记为 write。规则复用快捷操作允许的字段、输入与输出校验。宿主无法回滚本机代码的外部副作用，仍然只安装可信包。

### 规则与命令

```json
{
  "name": "完成归档",
  "source": "personal.todo",
  "event": "completed",
  "contains": "",
  "acceptAutomated": false,
  "target": "personal.notes",
  "command": "capture",
  "input": { "body": "已完成 {{title}} · {{body}}", "pinned": false }
}
```

name 必填，最多 64 字符。可选 contains 最多 120 字符，不区分大小写，标题或正文包含即匹配。input 只接受已开放字段，支持字符串、数字和布尔值。字符串模板最多 2048 字符，允许 `{{title}}`、`{{body}}`、`{{ref}}`，缺失的可选值替换为空字符串。只展开一次，不解析事件中的模板或代码。编辑时另带 id 和当前 revision，不传 enabled 或旧摘要。最多 64 条规则。

| CLI 子命令 | HTTP | 用途 |
| --- | --- | --- |
| `automations` | GET /automations | rules 与最近 200 条 runs，包含等待、成功、失败和取消状态 |
| `automation preview JSON` | POST /automations/preview | 用示例值校验目标参数并返回 sample、input、双方摘要与 ticket，不执行插件 |
| `automation save JSON ticket --confirm enable` | POST /automations | 原样提交相同 JSON，传 X-PC-Preview 的 ticket、X-PC-Confirm 的 enable，创建或编辑并启用 |
| `automation pause ID revision` | POST /automations/:id/pause | 暂停并取消排队中的写入 |
| `automation resume ID revision --confirm resume` | POST /automations/:id/resume | 确认恢复原规则，插件包变化后要重新编辑预览 |
| `automation remove ID revision --confirm remove` | POST /automations/:id/remove | 删除并取消未提交写入，保留运行记录和已完成的数据 |

CLI 的 JSON 可以用 - 从标准输入传递。后三个接口请求体为 `{"revision":1}`，恢复和删除还需把相应的确认值传入 X-PC-Confirm。预览凭据用于防止误操作和配置变化，不提供身份认证。每次真实执行仍按实际事件值校验输入。规则编辑或插件版本冲突返回 409，应重新核对。

### 执行与恢复

- 服务在本地 SQLite 事务中把源数据与待处理事件一起提交。按入队顺序分派，目标数据与成功状态在同一事务中保存。服务重启继续处理未完成队列。目标失败不回滚来源，不自动重试。队列上限 500，超出记录失败。终态保留最近 200 条，清除事件正文和输入，错误仅保留概括原因。
- 默认只匹配直接操作和任务。要接收上一步自动产生的事件，在后续规则设置 acceptAutomated 为 true。已访问的插件不能重复进入，最多连续三次自动写入，每次自动写入最多再排入四个后续操作。超过边界时终止相应分支并记录原因。
- 暂停、编辑、删除使未完成的旧版本投递失效。停用、卸载、更新或回滚任一关联插件时暂停对应规则。整库备份包含规则及模板，恢复后须复核重新启用。新版本没有改变待办、随手记和系统监控的业务数据结构。

## 9. Agent 预览与 MCP

v1 插件清单无需增加字段。CLI 和 MCP 使用相同的本地 HTTP 服务，沿用原有资源、操作、命令、风险与自动化协议。接入和客户端示例见 [MCP 使用指南](mcp.md)。

| 接口 | 用途 |
| --- | --- |
| GET /agent/mcp | 返回本机 Node、适配器绝对路径与本次连接端口组成的只读 MCP 客户端配置 |
| GET /catalog | resources 增加 acceptsEmpty，使用已编译的输入校验器检查空对象，不执行读取 |
| POST /plugins/:id/actions/:key/preview | CLI `preview 插件ID call 操作ID [JSON或-]` |
| POST /plugins/:id/commands/:key/preview | CLI `preview 插件ID command 快捷操作ID [JSON或-]` |

预览接收原操作的输入对象。服务复用字段限制与输入 Schema，返回 AgentPreview，含最终 action、原 kind 与 key、输入、风险、包摘要、插件 revision、工作台 version 和可能涉及的自动化摘要。不运行插件，不发事件。宿主无法从声明判断一次动作会发布哪些事件或匹配哪些条件，因而按已启用规则列出最多三步的潜在影响，省略参数模板。

原有调用端点保留。提交预览过的操作时，MCP 同时传 X-PC-Version、X-PC-Digest 和 X-PC-Confirm。在插件串行队列中检查工作台版本、包摘要和风险，冲突返回 409。旧客户端可省略工作台版本，快捷操作仍要求摘要。预览不锁定工作台，实际执行仍会校验真实输入和返回值。一次性票据仅由启动它的 MCP 子进程持有，HTTP 服务不接受票据作为独立授权。

## 10. 权限与隔离

### 后端环境

每个后端在自己的 Worker 内使用独立的 [QuickJS WASM](https://github.com/justjake/quickjs-emscripten) 实例。通过 JSON 传递请求和结果。QuickJS 堆限制 96 MiB，栈限制 512 KiB，宿主按次限时 10 秒。迁移、任务和开发预览使用相同限制。接近存储上限时还要考虑编译与序列化开销。

| 接口 | 范围 |
| --- | --- |
| context.data | storage 授权后访问本插件的数据副本。未声明时传空对象，不能持久化 |
| node:os | system 授权后仅提供 cpus、totalmem、freemem、uptime、platform、arch，支持默认和具名导入 |
| crypto.randomUUID() | 也可从 node:crypto 具名导入 randomUUID |
| 异步 | Promise、setTimeout 和 clearTimeout。每次调用最多同时存在 64 个定时器，结束时清理。周期任务使用 contributes.jobs |
| structuredClone | 仅支持 JSON 数据，日期请传 ISO 字符串 |
| 未开放 | Node 进程、环境变量、任意模块、原生扩展、命令、文件和网络。network 和 filesystem 保留用于兼容旧清单 |

前端仍与工作台同源，可访问页面和本地 API。前端、开发工具和包来源都必须可信。当前不提供操作系统级沙箱、远程登录或多用户授权。

### 本机策略

确认安装或更新即接受清单中已开放的必需权限，旧库沿用原声明。撤销 storage 或 system 后，宿主等待当前串行调用结束，停用插件、停止任务并暂停关联规则。保留数据、设置和布局。恢复授权后需手动启用插件，另行恢复规则。

策略按插件 ID 存在本机数据库独立表中。回滚、重装与恢复备份都不能覆盖本机撤销记录。缺少必需权限时保持停用，需要执行迁移时先在原版本恢复授权。跨库恢复采用目标库的策略，空库按首次安装处理。变更会更新插件 revision 和工作台 version。

| 接口 | CLI |
| --- | --- |
| GET /plugins/:id/permissions | `permissions 插件ID` 获取 revision、revoked、agent |
| PUT /plugins/:id/permissions | `permissions 插件ID JSON或- --confirm permissions`，请求头 X-PC-Confirm 为 permissions |

提交完整对象，见 [JSON Schema](../packages/protocol/access.schema.json)。以下示例开放读取和普通写入，未撤销后端权限。使用时替换为最新 revision。

```json
{"revision":3,"revoked":[],"agent":["read","write"]}
```

revoked 只含撤销的 storage 或 system。agent 为空数组时隐藏插件。非空时必须含 read，可以增加 write、destructive、external、system。Agent 的 system 允许提交系统类动作，不能授予后端系统接口。策略错误返回 400，版本冲突返回 409，缺少确认或授权返回 403。

### Agent 调用

CLI 和 MCP 使用值为 1 的 X-PC-Agent 请求头。未配置时保留原有的各风险类别，MCP 默认连接模式仍为只读。目录、搜索、详情、磁贴、通知、任务及自动化按读取权限过滤。禁止用过滤后的布局覆盖含隐藏磁贴的主页。保留读取时可以查询完整清单，能力目录只列允许的动作。

修改配置和管理自动化需普通写入权限。预览、执行和提交前检查动作风险及最多三步可能联动目标的写入权限，即使无法确定是否触发也会拒绝。网页操作、定时任务及其触发的自动化仍按原授权运行。

权限不足返回 AGENT_DENIED，连接模式和风险确认继续生效。请求头用于区分渠道，不提供身份认证。授权管理、整库备份、插件维护属于本机管理操作。拥有终端、同源页面或直接 HTTP 权限的程序仍有本机管理能力。
