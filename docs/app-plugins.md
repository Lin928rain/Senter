# 应用插件开发

本页配合 [v1 协议](plugin-api.md)和 [SDK 类型](../packages/plugin-sdk/index.ts)使用。所有扩展均为可选项。旧插件的设置、8 MiB 的 data 和已有调用方式保持兼容。

## 选用存储

| 场景 | 清单权限 | 接口 |
| --- | --- | --- |
| 小规模配置外的业务状态 | storage | context.data |
| 附件、生成物、离线缓存 | files | context.files，前端 ViewProps.files |
| 需要按键读写、索引、全文查询、分页的数据 | database | context.db |
| 随包分发的图标、字体、脚本 | 无 | ViewProps.assetUrl |

files 与 database 使用宿主 SQLite 中按插件 ID 隔离的表。后端不接受任意 SQL 和本机路径。单插件文件、缓存及数据库正文和索引内容合计最多 48 MiB、5 万项。该配额按逻辑数据计算，不代表磁盘实际占用。设置 → 插件管理 → 盾牌可查看用量和清除缓存。CLI 运行 `node apps/cli/main.ts usage demo.library`。插件必须通过公开的资源和操作向 Agent 提供业务能力。不得在这些存储中保存口令和令牌。

## 可运行示例

将以下两段分别保存为 manifest.json 和 backend.ts。该示例只追加条目，每条生成一份文本附件，并把标题加入全文索引。

```json
{
  "apiVersion":1,"id":"demo.library","name":"资料库","description":"保存和检索资料","version":"1.0.0","icon":"folder",
  "permissions":["files","database"],
  "contributes":{
    "resources":[{
      "id":"list","title":"搜索","description":"按标题查找资料",
      "inputSchema":{"type":"object","properties":{"query":{"type":"string","maxLength":256}},"additionalProperties":false},
      "outputSchema":{"type":"array","items":{"type":"object"}}
    }],
    "actions":[{
      "id":"add","title":"添加","description":"新增记录和文本附件","risk":"write",
      "inputSchema":{"type":"object","properties":{"title":{"type":"string","minLength":1,"maxLength":120}},"required":["title"],"additionalProperties":false},
      "outputSchema":{"type":"string"},"example":{"title":"植物图鉴"}
    }]
  }
}
```

```ts
import type { Backend } from '@pc/plugin-sdk'

export const actions:Backend['actions'] = {
  async add({title},{db,files}) {
    if (!db || !files || typeof title !== 'string') throw new Error('缺少存储权限或标题')
    const id=crypto.randomUUID()
    const path='notes/'+id+'.txt'
    await files.write(path,title)
    await db.put('notes',id,{title,path},{index:new Date().toISOString(),text:title})
    return id
  }
}
export const resources:Backend['resources'] = {
  async list({query},{db}) {
    if (!db) throw new Error('缺少数据库权限')
    const entries=await db.query('notes',{search:String(query ?? ''),descending:true,limit:20})
    return entries.map(row=>({id:row.key,...row.value}))
  }
}
```

可在源码目录加 plugin.test.json，在独立临时库验收。

```json
{"steps":[{"read":"list","expect":[]},{"call":"add","input":{"title":"植物图鉴"}},{"read":"list","input":{"query":"其他"},"expect":[]}]}
```

## 记录与事务

- `db.get(collection,key)` 返回对象或 null，`db.put(collection,key,value,{index,text})` 新增或替换，`db.remove(collection,key)` 返回是否存在。集合名以小写字母开头，允许小写字母、数字和短横线，最多 48 字符。键长 1–320，value 为 JSON 对象。每条记录含索引和全文字段最多 256 KiB。
- `db.query(collection,{prefix,index,search,descending,limit,offset})` 按键前缀、索引值和全文子串筛选。index 最多 256 字符，默认空串。按 index 和 key 排序，数字排序请用固定长度字符串。全文仅检索写入时显式指定的 text，最多 16384 字符。3 字符及以上使用 FTS5 trigram，短词用子串匹配。每行提供 key、value、index、updatedAt。limit 默认 50，最大 200。结果正文最多 2 MiB。
- 资源与搜索只读。操作和任务在本次调用中可读到已暂存的修改。请 await 每次读写。处理器异常、Schema 校验失败、超时、配额不足均不提交这次业务写入。宿主将私有数据、data、通知和联动事件一起提交。前端直接上传文件是单独一次提交。外部请求的副作用无法撤回。
- 改变已有数据格式时提升 dataVersion。迁移函数的第二个参数提供已声明的 db 和 files，迁移没有网络。失败时继续使用原版本。升级回滚会恢复上个版本的正式附件与数据集合。卸载保留正式数据。旧备份没有 items 时视为空，可直接恢复。整库备份包括正式附件、记录与回滚点，使用未加密的 128 MiB 格式，包含附件的 Base64 编码开销。大库应停服备份数据目录。

## 文件与目录

- 私有逻辑路径用斜线分段，最长 320 字符，禁止绝对路径、反斜线、冒号、空段和点路径。cache/ 下均为可再生数据，不进备份，在换包、卸载或清缓存后丢弃。
- 后端 `files.list(prefix?,limit?,offset?)` 返回 path、size、updatedAt。用 `files.write(path,value,encoding?)` 创建或替换文件，`files.read(path,options?)` 读取，`files.remove(path)` 删除。编码默认 utf8，可选 base64。单次读取最多 512 KiB，按字节传 offset 和 length 分块读取时建议用 base64。单次宿主调用的 JSON 输入最多 1 MiB。一个处理器内最多 1024 次宿主调用，同时最多 16 次，网络上限仍独立生效。
- 前端 `files.upload(path,blob,signal?)` 新建最大 16 MiB 的附件，同名返回冲突。可用 `files.download(path,signal?)` 获取 Blob，`files.list()` 查元数据，`files.remove(path)` 经确认后删除。上传、下载可通过 AbortSignal 中止等待，已提交的写入不会撤销。
- 在用户点击事件里使用 `await files.pickDirectory('read')` 请求浏览器目录选择器，默认只读，可选 readwrite。目录句柄交给前端，后端不获得系统目录。浏览器不支持时可使用原生文件输入框。不要将目录句柄或本机路径写入业务记录。插件页面仍同源，必须信任其代码。

## 资源与导航

源码目录下的 assets/ 会复制进 ZIP。使用 `assetUrl('assets/mark.png')` 生成与当前插件包摘要绑定的 URL。资源名使用英文字母、数字、点、短横线和下划线，各段首字符不能为点，不允许符号链接。允许 png、jpg、jpeg、webp、gif、avif、css、js、mjs、json、txt、woff、woff2、ttf、wasm、mp3、ogg 和 wav。请将独立 CSS 放入 assets 并自行限定样式范围。前端动态 import 会自动生成模块分包。WASM 供浏览器加载，QuickJS 不开放原生扩展。

- 在原 icon 枚举之外加 `"iconAsset":"assets/mark.png"`，启用后导航和插件管理会显示自定义图标。支持 png、webp、jpg。安装预览使用枚举图标。
- 在 pages 条目上加 `"keepAlive":true`，工作台按完整路由保留最近 5 个开启缓存的页面。隐藏期间 React Activity 清理副作用，恢复时再次读取绑定资源。刷新浏览器、插件失效或更换版本后需要重新加载，重要草稿应写入插件存储。
- `openPage('detail',{id:'a 1'})` 导航至本插件页面。目标通过 params.id 读取字符串，浏览器前进和返回可恢复地址。第三参数 true 表示替换当前历史项。参数编码后最多 4096 字符，不要放入隐私内容。页面绑定的资源仍接收空对象，需要详情时用 read 单独查询。
- 页面设置 `"fullscreen":true` 后可从工作台顶栏隐藏导航与标题栏。按 Esc 或退出按钮恢复。面向单视图的开发预览仅模拟参数切换，页面缓存和全屏请在临时工作台验收。
- 宿主通过 /changes 推送工作台版本变更，网页按原权限重新读取数据。原有轮询保留作断线回退。该订阅不传输插件正文。外部 WebSocket、SSE 和流式请求使用[后端联网接口](network.md)。
