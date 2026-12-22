# 标准插件使用说明

[首页磁贴预览](images/standard-widgets.png) · [待办列表预览](images/todo.png) · [通知与后台任务预览](images/notifications.png)

两个插件分别打包。首次安装前在设置的插件管理页核对包名、版本、权限和后台任务。需要自行构建时在项目根目录运行 `pnpm build:standard`。服务读取 `dist/standard/` 里的 ZIP，预览只读，确认信任后才运行。每次添加磁贴时独立保存配置。

## 自动化事件

待办 1.0.2 在任务从未完成变为完成时发布 completed，标题是任务名称，正文为项目，ref 为任务 ID。提醒通知发布 reminder。系统监控 1.0.1 的 cpu-high 和 memory-high 复用高负载告警。随手记 1.0.2 的 created 提供首行前 160 个字符、正文前 512 个字符和记录 ID。待办 create 和随手记 capture 可作为目标快捷操作。可在设置中按需[建立规则](../README.md#跨插件自动化)。

## 待办

从 1.0.1 起，顶部全局搜索可按标题、备注或项目查找待办，选择结果会打开编辑器。输入 `>新建待办` 可直接填任务名称和项目。

在左侧打开「待办」，新建任务，或点任务名称编辑。勾选完成，在「已完成」里取消勾选即可恢复。高优先级和逾期任务有文字标记。列表可按项目、状态、关键字、优先级、截止时间组合筛选，默认每页 30 条。删除需要二次确认。

- 截止时间决定排序和逾期状态。未填截止时间的任务在按截止时间排序时靠后。今天和未来七天以服务所在时区的自然日计算，七天包含今天。已完成的任务不算逾期。
- 提醒时间独立设置。任务到点且尚未完成时，后台每 5 秒检查一次，写入站内通知。相同提醒只发一次，改变提醒时间才会重新安排。已完成、已删除、关闭提醒或停用插件时不生成新提醒。重新开启后补发仍应提醒的任务。已发记录独立保留。
- 站内通知通过左栏查看。服务关停时没有后台执行，网页关闭期间没有桌面弹窗。重新打开网页后可查看未读记录。
- 「待办清单」支持按状态、截止日期范围和项目筛选。可在首页勾选、编辑和新增。项目名筛选采用精确匹配。插件设置中的默认排序同时影响页面和磁贴。

### Agent 调用

在项目根目录执行。下例为 PowerShell，写操作仅在获得授权后使用。时间采用包含时区的 ISO 8601 字符串。创建后可从 result 取得 id 与 revision。修改前读取最新详情，传入 revision 防止覆盖别处的编辑。清空截止或提醒时间时传 null。

```powershell
node apps/cli/main.ts describe personal.todo
@{ title='还书'; project='阅读'; priority='high'; dueAt='2030-08-08T16:00:00+08:00'; remindAt='2030-08-08T10:00:00+08:00' } | ConvertTo-Json -Compress | node apps/cli/main.ts call personal.todo create -
@{ project='阅读'; status='open'; priority='high'; sort='due'; offset=0; limit=20 } | ConvertTo-Json -Compress | node apps/cli/main.ts read pc://personal.todo/tasks -
```

查询的 from 包含起点，to 排除终点。用 total、offset 和 limit 翻页。detail 读取任务，update 修改指定字段，complete 传 done 控制是否完成，remove 删除并要求 `--confirm destructive`。以 [清单](../plugins/todo/manifest.json) 的 Schema 为准。

## 系统监控

在左侧打开「系统监控」。CPU 利用率来自所有逻辑处理器相邻样本的非空闲时间占比，首帧缺少基准时为 null。内存为物理总量减空闲量，和操作系统任务管理器的统计口径可能不同。只读本机汇总信息，不采集进程列表、文件内容或网络流量。

- 每轮采样完成后等待 2 秒。曲线按真实时间绘制，时间间隔超过 6 秒会断开。选择最近 1、5、15 分钟。样本不足时横轴显示已有时段，起步时至少展示 10 秒范围。页面隐藏时暂停浏览器刷新，服务继续采集。
- 历史仅在内存保留最近 15 分钟，最多 451 点。停用、卸载或重启后重新采样。「系统负载」磁贴可单独选择时间范围。
- 处理器、内存告警分别配置，默认关闭。连续三次达到设定阈值会生成一条站内事件，持续高负载不重复提醒。读数降到阈值以下超过 5 个百分点后重新布防。修改阈值或重启会重置本轮告警状态。

```powershell
node apps/cli/main.ts read personal.monitor current
@{window='60'} | ConvertTo-Json -Compress | node apps/cli/main.ts read personal.monitor history -
node apps/cli/main.ts jobs
node apps/cli/main.ts events personal.monitor
node apps/cli/main.ts events personal.todo
```

查看 [监控清单](../plugins/monitor/manifest.json) 和 [任务与事件协议](plugin-api.md)。通知记录保留最新 500 条，标为已读不会完成待办。CLI 使用 `ack` 加事件编号。

## 验收

`pnpm verify` 在临时数据目录检查独立安装、查询分页、提醒补发与去重、停用与卸载、失败回滚、网页与 Agent 互通、实时图表和窄屏布局。[监控测试](../tests/monitor.test.ts) 用模拟时钟和读数加速执行一整天的采样，验证历史窗口和告警状态。
