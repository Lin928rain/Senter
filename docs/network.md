# 联网插件开发及验收

## 安装与管理

在设置 → 插件管理里核对联网用途、凭据接收方和自动联网任务，再确认安装。**网络权限允许插件访问公网、本机和局域网，包括清单未列出的地址。** 升级前已授权联网的插件也获得这一范围。只安装可信插件。HTTP 为明文。

点击插件旁的「权限」可禁止单个地址、撤销整个联网权限、配置凭据、清除本地会话或查看最近 50 次访问的源、时间、方法和结果。记录只保存在内存。单独禁用只匹配该协议、主机和端口，其他域名或 IP 仍可能到达同一服务。撤销必需权限会停用插件，恢复后需手动启用。

## 清单与代码

以下是 v1 清单片段。手动同步声明 `risk: "external"`。网页沿用安装时授予的权限，不再逐次确认。可用 `networkReadOnly: true` 标明操作仅查询远端数据。CLI 和 MCP 保留原有确认要求。后台同步单独声明 `network: true`，启用即运行，仅用于用户同意的周期性同步。资源、搜索、迁移、自动化目标和普通写入无法使用联网接口。只从资源读取上次成功写入的缓存，刷新失败时保留旧数据。

```json
{
  "permissions": ["storage", "network", "secrets"],
  "network": {
    "purpose": "从用户选择的服务同步收藏条目",
    "origins": ["https://api.example.org"],
    "secrets": [{"id":"token","title":"访问令牌","origin":"https://api.example.org"}]
  },
  "contributes": {
    "jobs": [{"id":"sync","title":"同步条目","intervalSeconds":1800,"network":true}],
    "resources": [{
      "id":"latest","title":"最近条目","description":"读取上次成功同步的标题",
      "inputSchema":{"type":"object","additionalProperties":false},
      "outputSchema":{"type":"array","items":{"type":"string"}}
    }]
  }
}
```

```ts
import type { Backend } from '@pc/plugin-sdk'

export const jobs: Backend['jobs'] = {
  async sync(_, {network, data}) {
    if (!network) throw new Error('联网功能不可用')
    const response = await network.request({
      url:'https://api.example.org/items',
      query:{limit:'20'},
      headers:{authorization:{secret:'token',prefix:'Bearer '}},
      timeoutMs:10000
    })
    if (response.status !== 200) throw new Error('同步失败，状态码 ' + response.status)
    const items:unknown = JSON.parse(response.body)
    if (!Array.isArray(items) || !items.every(x=>typeof x === 'string')) throw new Error('响应格式错误')
    data.titles = items.slice(0,20)
    return []
  }
}
export const resources: Backend['resources'] = {
  latest(_, {data}) { return data.titles ?? [] }
}
```

## 请求边界

- 新插件可只声明 `"network":{"purpose":"访问用户指定的服务"}` 并申请 `network` 权限。用途为 1–200 字的非空说明。兼容旧包，提供预计访问的地址时可省略用途。`origins` 和 `localOrigins` 各最多列出 32 个规范 HTTP(S) 源，省略默认端口和末尾斜线。禁止通配符、路径和用户信息。普通请求通过 Node 使用系统解析，支持 TUN 的 Fake-IP，不按 IP 范围过滤。HTTPS 仍校验证书。
- [SDK](../packages/plugin-sdk/index.ts) 支持 GET、HEAD、POST、PUT、PATCH、DELETE，query 为字符串映射。body、json、form 互斥。凭据引用仅用于 headers 和 form，使用 `{secret:'字段ID',prefix:'可选前缀'}`。普通 HTTP 请求可通过 `cookies:"manual"` 自设 Cookie。不能自设 Host、连接控制或 X-PC-* 等请求头。请求序列化后最多 1 MiB。
- 返回 status、headers、body。HTTP 错误状态由插件判断。正文默认 UTF-8，可指定 gbk、gb18030 或 base64，响应不设固定字节上限，要求服务端提供未压缩响应。普通响应在内存中完整解码，仍受可用内存、执行时间和操作结果大小约束。普通 HTTP 请求返回小写键名的业务响应头，包括分页、限流、追踪等自定义字段。宿主过滤 Set-Cookie、Set-Cookie2、代理认证和逐跳字段（含 Connection 指定的字段）。禁止向日志、通知、输出或 data 写入令牌、登录响应及其他敏感内容。
- 下载附件时传入 `encoding: 'download'`。宿主按原请求处理会话、地址与跳转，收到最终响应头就返回。2xx 响应的 `body` 是供当前插件使用的一次性标识，其他状态返回空字符串。插件操作返回标识与文件名，页面立即调用 `await props.downloadResponse(token)` 获取 Blob。宿主直接把文件流传给浏览器，文件不会经过 QuickJS、Base64 或插件存储。浏览器接收完整 Blob 后可另存，内存和磁盘空间仍需足够。
- 下载标识应在 60 秒内使用，领取后不限制总传输时长，网络连续空闲 60 秒会断开。等待领取和传输中的下载计入并发。插件停用、更新或卸载、权限或凭据变更、客户端中断及服务关闭都会释放相应连接。调用结束后未领取的下载会等到标识过期。不要保存或记录下载标识。
- redirect 默认 follow，最多跟随 5 次，每跳复核协议和禁用地址。跨源仅转到 HTTPS，清除自定义请求头且禁止转发请求体。manual 返回跳转响应，error 拒绝跳转。插件自行发起的新请求仍受相同授权限制。
- 每个插件运行实例最多 4 个并发请求，每分钟 60 次，重定向计入次数。timeoutMs 默认 12000，允许 100–20000。外发操作和普通联网任务总限时 60 秒，其余普通调用 10 秒。超过总限时会停止对应 Worker。独立任务使用自己的执行时限。停用、撤销权限和调用结束会取消未完成的请求（已交给浏览器领取的下载除外），已发生的外部副作用无法撤回。
- 捕获请求异常时检查 code。NETWORK_DENIED 表示地址或权限不符，NETWORK_INPUT 表示请求不合法，NETWORK_TIMEOUT 表示超时，NETWORK_CANCELLED 表示取消，NETWORK_LIMIT 表示请求并发或频率超限，NETWORK_REDIRECT 表示拒绝跳转，SECRET_MISSING 表示尚未配置，NETWORK_FAILED 表示其他失败。
- 联网任务抛错后，按连续失败次数加倍延长间隔，初始基数至少 5 秒，退避最多 1 小时且不会短于原周期。成功恢复原间隔。外发操作不会自动重放。通知页和 `node apps/cli/main.ts jobs` 可查看状态。

## 会话与凭据

请求设置 `session:'main'` 后启用 Cookie，名称限 1–48 个英文字母、数字、下划线或短横线。默认 `cookies:"origin"` 按插件、会话名和源分别保存，跨域登录需要各源独立建立会话。未设置时不保存或发送 Cookie。退出时调用 `await network.clearSession('main')` 清除本机对应会话。远端退出由插件按服务协议处理。

普通 HTTP 请求还可以逐次选择 Cookie 管理方式。

- `cookies:"session"` 需要 session。此模式按插件和会话名共用一份 Cookie 存储，按网站的 Domain、Path、Secure、到期时间等规则选择发送的 Cookie。仅限当前主机的 Cookie 不会共享给其他主机。这份存储与默认模式独立。清除同名会话时两种存储都会清除。
- `cookies:"manual"` 不传 session。插件能在 headers.Cookie 传入自己的请求值，响应 setCookies 数组逐条返回最终响应的 Set-Cookie，不合并带逗号的 Expires。宿主不读取或保存会话。需要处理各跳时搭配 redirect:"manual"，自动跳转到其他源时清除自定义请求头。不要把凭证写入普通数据、备份、事件或日志。
- 实时连接不接受 cookies 选项。未指定该选项的现有请求保持原行为。

在「凭据与会话」一次填写多项并点击「保存凭证」。留空保留原值，删除需单独操作。任一项无效时整批不保存。凭据最多 16 项，每项绑定一个已声明的 HTTPS 源。宿主注入凭据，插件没有读取原值的接口。宿主不再比对响应和凭据或 Cookie 的内容。远端服务在正文、可见响应头或实时消息中回传的凭据及会话信息可被插件读取。请只向可信插件和站点提供凭据。命令 `node apps/cli/main.ts network 插件ID` 只列凭据 ID、会话数和最近访问记录。

可以为 `network.secrets[]` 的每一项配置 `"sessions":["main","profile"]`，包含 1–32 个不同的合法会话名。设置、替换、删除凭据或完成 OAuth 授权时，会清除这些名称对应的所有源的 Cookie。批量修改取并集。任一被修改的字段未分组时沿用旧行为，清除整个插件的会话。请覆盖该凭据实际关联的全部会话，包括单点登录跳转涉及的会话。手动「清除会话」仍清除全部。

凭据与 Cookie 独立加密存储，每插件总计最多 512 KiB。Windows 使用当前用户的 [DPAPI](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata) 保护随机主密钥。其他系统须为服务进程提供 `PC_VAULT_KEY`，值为 32 个随机字节的 Base64 编码，跨重启保持一致，勿提交到仓库。缺少密钥时拒绝保存，不回退到明文。备份和自动恢复点不包含凭据或 Cookie。更新时可[选择保留](plugin-permission-review.md)兼容的凭据，只有 network 完全一致时才能同时保留会话。回滚和卸载清除该插件的凭据与会话，恢复整库清除全部。插件普通业务数据仍会进入未加密的备份。

默认前端与工作台同源，生产页面通过 connect-src 限制直接跨源请求。可开启[隔离视图](plugin-api.md#16-隔离视图与诊断)，本机管理接口没有身份认证，仍需信任插件代码和运行环境。

## 验收

`plugin test` 和 `plugin preview` 使用离线临时库。联网任务不启动，test 在 skipped 中列出。联网集成测试使用独立临时目录、本机模拟服务和虚构凭据，参见 [服务端测试](../tests/server.test.ts) 与 [浏览器测试](../tests/workspace.spec.ts)。使用 `pnpm verify` 验收。

## 实时连接

在 network 中增设 `"realtime":true`。仍需申请 network 权限，执行上下文必须为 external 操作或显式联网任务。WebSocket 用 ws 对应 http，wss 对应 https，按转换后的源匹配禁用地址和凭据。握手使用系统解析，三种接口均不跟随重定向，不使用 Cookie 会话。可在请求头中引用已绑定的凭据。

```ts
const response = await network.stream({url:'https://api.example.org/report'})
try {
  if (response.status !== 200) throw new Error('无法读取报告')
  for (;;) {
    const part = await response.read(10000)
    if (part === null) break
    consumeText(part)
  }
} finally {
  await response.close()
}
```

- stream 按需读取 UTF-8 文本，字符可跨网络分块。events 请求 text/event-stream，每次 read 返回一个含 event、data、id 的 SSE 事件，支持注释、多行 data 和延续 id。插件按需管理重新订阅和 Last-Event-ID。socket 接受 ws 或 wss 地址，支持 await send(文本) 和按消息 read。
- 同一连接一次只允许一个未完成的 read。正常结束返回 null。可传入 1–900000 的整数毫秒，读取超时会关闭连接并抛出 NETWORK_TIMEOUT，建议为调用结束留出余量。不要向插件输出、日志或存储写入敏感流内容。文本流按 UTF-8 解码后直接交付，SSE 和 WebSocket 同样不检查凭据回显。
- 建连受 timeoutMs 限制，建连后受本次操作或任务的总时限约束。一次调用最多 1024 次宿主交互，包含文件、数据、进度和网络。存活连接占用并发额度。每条连接最多 16 MiB，WebSocket 收发合计，每条文本消息最多 256 KiB，SSE 单事件上限 256 Ki 个 UTF-16 码元。暂不支持二进制帧。
- read 可能抛出 NETWORK_CLOSED、NETWORK_PROTOCOL、NETWORK_SIZE 等错误。使用 finally 关闭连接，调用结束或被取消时宿主也会释放连接。不会跨调用保活或自动重连。

## 独立任务

```json
{"id":"watch","title":"订阅更新","network":true,"intervalSeconds":60,"timeoutSeconds":180}
```

将此对象放在 contributes.jobs 数组中。timeoutSeconds 为 1–900 的整数，省略时保留原来的串行任务及模块状态。独立任务每轮重新加载后端，启用后立即运行，结束后再等待 intervalSeconds。全局最多同时运行四个独立任务，同一插件最多一个，满额时等待。适合有限时长的同步和计算。

```ts
import type { Backend } from '@pc/plugin-sdk'

export const jobs: Backend['jobs'] = {
  async watch(_, {network, progress, data}) {
    if (!network) throw new Error('没有联网权限')
    await progress?.(10)
    const feed = await network.events({url:'https://api.example.org/updates'})
    try {
      const item = await feed.read(120000)
      if (item) data.latestId = item.id
      await progress?.(90)
      return []
    } finally {
      await feed.close()
    }
  }
}
```

- 进度为 0–100 的整数。点通知页的「取消本次」只中断当前独立任务，后续仍按原计划执行。「立即运行」会重新计算下次执行时间。关闭工作台网页后，任务仍由本机服务执行。
- 独立任务不阻塞前台读写。data 使用启动时的副本，文件和数据库查询能看到已提交的最新内容以及本次暂存的写入。提交时复核当前插件及 revision，发生冲突则丢弃本次业务数据、文件和通知。取消和超时也丢弃这些更改，插件本身可继续工作。外部请求和已发生的 Cookie 变化无法回滚，写入远端时注意幂等。

## OAuth 授权登录

适用于支持授权码、PKCE S256 和动态端口回环回调的公共客户端。流程参考 [RFC 8252 第 7.3 节](https://www.rfc-editor.org/rfc/rfc8252.html#section-7.3) 和 [RFC 9700 第 2.1.1 节](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1)。使用服务方注册的公共 clientId，切勿打包客户端密钥。下例放在 network 中，同时声明 network、secrets 权限。

```json
{
  "origins":["https://login.example.org","https://api.example.org"],
  "secrets":[{
    "id":"account","title":"账户授权","origin":"https://api.example.org",
    "oauth":{
      "authorizeUrl":"https://login.example.org/authorize",
      "tokenUrl":"https://login.example.org/token",
      "clientId":"public-desktop-client",
      "scopes":["profile.read"]
    }
  }]
}
```

1. 两个端点须同源、使用已声明的 HTTPS 源且无查询参数或片段。服务方需允许 `http://127.0.0.1:{动态端口}/oauth/callback`。授权地址在浏览器打开，令牌请求由宿主代理发送。请核对服务来源、授权范围和令牌接收地址。
2. 在插件权限面板选择「授权登录」。本机回调仅监听 IPv4 回环地址，五分钟内有效，完成后关闭。每个插件只保留最近一次待授权请求。取消或拒绝登录不会覆盖现有凭据。
3. 服务端需返回 JSON 格式的 access_token、token_type 为 Bearer，另可提供整数秒 expires_in。插件继续用 `headers:{authorization:{secret:'account',prefix:'Bearer '}}` 发起请求。检测到过期时返回 SECRET_EXPIRED，用户需重新登录。仅保存访问令牌和已知过期时间，暂不自动刷新。旧凭据库无需迁移。
4. 「清除授权」删除本机令牌及关联的 Cookie，不会撤销远端授权。更新时未保留令牌、卸载或恢复备份后需要重新登录。仍要信任全部已安装前端。普通 CAS 表单、网页登录 Cookie 导入和需要客户端密钥的授权方式不适用此流程。
