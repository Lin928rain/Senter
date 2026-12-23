# 插件开发与验收

使用 Node.js 24，在仓库根目录执行。首次安装依赖用 `pnpm install`。两个项目级 Skill 分别负责[开发插件](../.agents/skills/personal-center-dev/SKILL.md)和[使用插件](../.agents/skills/personal-center/SKILL.md)。插件协议仍为 [v1](plugin-api.md)。

## 从空目录到可安装 ZIP

```powershell
node apps/cli/main.ts plugin new demo.reading plugins/reading --name 阅读记录
node apps/cli/main.ts plugin check plugins/reading
node apps/cli/main.ts plugin test plugins/reading
node apps/cli/main.ts plugin pack plugins/reading
node apps/cli/main.ts plugin test plugins/reading/dist/reading.zip
```

可用 `pnpm pc plugin ...` 交互执行。程序读取 JSON 请直接用 node 入口。目标目录允许不存在或为空。新 ID 至少两段，例如 demo.reading。生成的源码由你维护，模板不随宿主自动安装。默认 full 演示记录阅读时长，`--template headless` 生成只提供当前时间资源的插件。模板是起点，改名后也要替换示例逻辑、权限和测试。依赖通过 pnpm 工作区管理。插件仅导入 SDK 类型时可直接检查，新增外部依赖后先安装。

| 命令 | 行为 |
| --- | --- |
| plugin check 目录或ZIP | 源码检查 TypeScript、构建和清单，ZIP 检查文件、大小、摘要和清单。均不加载插件入口 |
| plugin pack 目录 [输出.zip] | 同样检查源码，写出可安装包。默认在源码的 dist 下生成同目录名的 ZIP |
| plugin test 目录或ZIP | 在独立临时目录安装并运行可信插件，验证示例、后台任务首次运行及视图，退出后关闭服务并清理 |
| plugin preview 目录或ZIP | 启动独立临时库，输出 JSON 里的 url、port 与包摘要。每次启动都从空库开始。修改源码后关闭并重开 |

test 和 preview 在临时库、随机回环端口启动插件与后台任务。后端使用与生产相同的 [QuickJS 环境](plugin-api.md#10-权限与隔离)。源码打包会检查外部导入，运行验收才会实际加载入口。旧插件依赖原生 Node 模块时需先改写，联网插件使用[宿主请求接口](network.md)。test 和 preview 禁用后端网络，联网任务在 test 中列入 skipped。独立任务使用 timeoutSeconds 单独指定执行时限，验收器会延长本地任务的等待时间。实时连接、撤权中断与 OAuth 回调请用临时服务、虚构凭据和本机模拟端点验证，示例见[服务端验收](../tests/server.test.ts)。私有文件和数据集合使用[应用插件 SDK](app-plugins.md)，后端不可访问任意本机路径。仅运行已审查的可信插件。默认网页预览使用宿主的 React、主题、动态加载和数据接口，入口仅在开发服务可用。

## 调试网页和 Agent

```powershell
node apps/cli/main.ts plugin preview plugins/reading
```

打开返回的 url。拖动滑块或输入数字调整磁贴内容宽高，点选并排对照可同时操作两个独立实例。配置分别生效，数据与全局设置共享。关掉终端前用 Ctrl+C 正常结束服务。无界面插件可直接使用终端。

在另一个临时 PowerShell 窗口将端口替换成预览返回的 port。结束后关闭该窗口，避免以后误连。

```powershell
$env:PC_PORT = '替换为预览端口'
node apps/cli/main.ts catalog
node apps/cli/main.ts schema demo.reading call log
@{title='园林笔记';minutes=25} | ConvertTo-Json -Compress | node apps/cli/main.ts validate demo.reading call log -
@{title='园林笔记';minutes=25} | ConvertTo-Json -Compress | node apps/cli/main.ts call demo.reading log -
node apps/cli/main.ts read pc://demo.reading/recent
```

validate 只根据已安装插件的输入 Schema 检查参数，不调用处理函数。网页操作后用 read 验证，CLI 写入后网页在轮询或刷新数据时同步。独立验收另可给宿主指定新的 PC_DATA_DIR 和 PC_PORT，按[项目说明](../README.md)启动并通过 inspect、install 安装。日常库不会自动接收测试插件。

## 验证搜索与快捷操作

`plugin test` 会用 test 一词检查搜索源的响应格式，并核对快捷操作是否可发现。它不会自动提交快捷表单。完整模板把阅读记录的 log 操作注册为快捷操作，演示文本和整数输入。内容搜索与页面定位示例见 [随手记](../plugins/quick-notes) 和 [待办](../plugins/todo)。按[扩展协议](plugin-api.md#7-全局搜索与快捷操作)添加声明，在临时预览服务中用下面的命令核对字段和结果。示例假设已预览随手记，PC_PORT 指向该预览服务。

```sh
node apps/cli/main.ts commands personal.notes
node apps/cli/main.ts command personal.notes capture '{"body":"阅读笔记"}'
node apps/cli/main.ts search 阅读 --plugin personal.notes --scope content
```

打开临时服务的工作台，在全局搜索中选中结果，确认能定位到刚刚创建的便笺。重复搜索同一页的不同记录，检查空结果、超长标题、手机键盘和深色模式。

## 开发可联动的插件

完整模板在 log 操作中发布 logged 事件，并开放记录阅读的命令。复用模板时检查触发条件、可共享的正文范围、幂等性和操作风险。操作处理器示例见 [阅读记录](../templates/full/backend.ts)。只读资源没有 emit。后台任务返回的通知需要在 events 声明对应 type 才参与联动。

在同一个临时服务里安装两个可信测试包，通过 [规则接口](plugin-api.md#8-跨插件事件和自动化) 预览、确认并触发一次。核对来源和目标资源、运行记录，再检查过滤、暂停、错误输出和重复操作。不把自动化确认写入插件安装步骤。

## 在 MCP 中验收

插件沿用现有清单。填写容易区分的标题和描述，提供可复现的输入示例，核对必填项与风险。以临时预览服务返回的端口为 PC_PORT 运行 `node apps/cli/main.ts mcp-check`。检查 pc_catalog 和 pc_describe，允许空对象的资源应出现在 resources/list，必填参数资源用 pc_read 调用。用 pc_prepare 检查快捷操作、风险与潜在联动，勿在日常库试写。参见 [MCP 指南](mcp.md)。

## 编写自动验收用例

在源码目录放可选的 `plugin.test.json`。它只由开发工具读取，不放入 ZIP。例子见[阅读记录用例](../templates/full/plugin.test.json)。

```json
{
  "widths": [359, 360, 361],
  "ui": [{ "view": "widget/summary", "width": 240, "fill": { "书名": "长街" }, "button": "记录", "text": "长街" }],
  "steps": [
    { "read": "recent", "expect": [] },
    { "call": "log", "input": { "title": "园林笔记", "minutes": 25 } },
    { "read": "recent", "expect": [{ "title": "园林笔记", "minutes": 25 }] }
  ]
}
```

每步只能指定 read 或 call，输入默认 {}，可选 expect 对 result 做 JSON 深比较。步骤按顺序在同一个临时库运行，经过真实的输入、输出与存储校验。仅执行用例明确列出的 write 操作，拒绝 destructive、external、system。其余资源优先使用清单 example，缺省时尝试通过校验的空输入。返回 skipped 列出没有直接调用的能力。ZIP 不含源码用例，打包前后应分别验收。运行失败退出码非零，错误在 stderr。

可选 ui 用例在 steps 和视图宽度检查后执行，使用同一个临时库。view 为 widget/局部ID 或 page/局部ID，width 为内容区像素宽。fill 按可访问标签填写输入框，button 按按钮名称点击，text 等待精确匹配的可见结果。请选用能验证本次操作的新结果，避免断言已存在的文本。自动验收不确认高风险弹窗。自写浏览器测试可从仓库已有依赖 `@playwright/test` 导入 chromium。

视图检查使用 Playwright，Windows 默认优先使用已安装的 Edge，也可配置 PC_BROWSER。缺少浏览器时用 `pnpm exec playwright install chromium`。默认检查内容宽 240、280、320、360、480、720 px，可在 widths 中补充 96–2048 的整数宽度，建议包含变形阈值左右各一像素。横向溢出、异常收缩的文本或数字输入框、空视图、未实现入口和渲染错误会失败。自动检查不能替代检查触屏手感、业务含义和复杂交互。

![深色模式对照预览](images/plugin-preview-dark.png)

4.1 起完整模板在 widgets[].responsive 提供单列和双列推荐行数与首选宽度。声明后，预览器可按 358 和 676 px 画布推导磁贴尺寸。用「单列」「双列」按钮检查对应视图，必要时扣除边框和叠放底部 24–32 px 再试。支持范围见[布局规则](responsive-layout.md)。

完整模板建议最小 240 × 196 px，内容可纵向滚动。书名和时长输入在窄屏分行，宽度达到 360 时表单并排，达到 520 时趋势条与文字同行。更窄时保留输入和提交，列表减少同一行的信息。检查两个实例独立输入、读写同步、长内容、设置与错误状态。模板以外的插件应在各自说明里记录尺寸范围和降级路径。

## 发布需要迁移的版本

保持插件和磁贴 ID 稳定。已有数据需要变形时，先列出支持的来源版本，再提升清单 version 与 dataVersion。下面的示例把旧的书目字段从 items 改为 books，假设全局设置与磁贴配置保持兼容。

```typescript
import type { Backend } from '@pc/plugin-sdk'

export const migrate: Backend['migrate'] = ({from,to,data,settings,widgets}) => {
  if (from !== 1 || to !== 2) throw new Error('不支持此数据版本')
  if (data.items !== undefined && !Array.isArray(data.items)) throw new Error('旧书目格式异常')
  if (data.books !== undefined) throw new Error('已有同名字段，需先合并')
  data.books = data.items ?? []
  delete data.items
  return { data,settings,widgets }
}
```

首次安装没有旧数据，不会调用 migrate。读取端要接受空 data。跨多个版本时在同一次调用中按顺序完成每一步。不要在迁移时产生外部副作用。

单独的 plugin test 只验证全新临时库。升级验收另建临时库，装入旧包，用操作生成测试数据，在多个主页放置磁贴。按[维护命令](plugin-api.md#6-更新迁移与备份)预览和更新，检查设置、读写、磁贴、任务与重启，再回滚对比原值。还要验证停用、卸载后重装和迁移故意抛错。参考 [tests/maintenance.test.ts](../tests/maintenance.test.ts)。

## 隔离与诊断

新插件可在清单顶层声明 sandbox。打包工具会将动态模块合并到独立入口。plugin test 在框架内进行尺寸与交互检查，返回 diagnostics。临时库只装当前插件，其他插件的服务在 skipped 中列为 imports/别名。需要处理未安装、未授权与失效情况。服务联调另建临时数据目录，依次安装双方，核对权限、撤销和换包。plugin check 返回 sandbox、services 与 imports。plugin preview 的运行诊断和 CLI 共用[接口](plugin-api.md#16-隔离视图与诊断)。
