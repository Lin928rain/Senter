# Senter

- 先阅读 [产品设计](docs/design.md) 和 [插件协议](docs/plugin-api.md)，区分已实现的第一阶段与后续规划。回复项目用户时默认使用中文。
- 操作 Senter 里的内容时使用 [项目 Skill](.agents/skills/personal-center/SKILL.md)。插件数据由服务管理，调试和测试使用独立的临时数据目录。
- 核心不写具体业务逻辑。新增业务放在独立插件里，不在首页写死卡片，不静态导入插件前端或后端。随手记是可选的独立包。
- 变更协议时同步检查 TypeScript 类型、JSON Schema、运行时校验、CLI、文档和测试。修改已安装插件的数据格式前设计兼容与迁移办法。
- 使用 Node.js 24 和 pnpm 工作区。运行 `pnpm verify` 检查类型、服务端行为、生产构建和浏览器端到端流程。仓库没有全局技能安装步骤。
