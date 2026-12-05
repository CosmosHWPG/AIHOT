# CoreScope · 核心网与 AI 洞察

面向移动核心网设备供应商及 AI 领域的技术、架构、标准、安全、商业和战略规划人员。基于 [AIHOT 开源框架](https://github.com/KKKKhazix/AIHOT)，保留其精选时间线、热点事件、主题目录、日报/周报/月报、模型榜和管理后台，采用独立品牌与适合两个领域的内容判断规则。

## 本机运行

Windows 11、Node.js 24.22.1+、Python 3.12+。第一次启动需要网络下载 PostgreSQL 17 官方便携版并安装 npm 依赖；之后数据库、日志和构建均保存在本项目内，无需安装系统数据库服务。

1. 配置私有 `.env`，见 [本机运行说明](docs/CORESCOPE_LOCAL.md)。若本人授权复用已有 V2 服务，可以运行：
   ```powershell
   python scripts/corescope-configure-v2.py --v2-root "你的 V2 checkout 绝对路径"
   ```
   此操作仅只读 V2 配置与密钥，生成独立数据库/后台密码，不输出密钥。
2. 确认模型配置后，在 `.env` 中将 `MODEL_CALLS_ENABLED` 和 `COLLECT_ENABLED` 设为 `true`。首次启动使用保守请求熔断，后台“设置”可以调整；请求次数限制不是金额上限。
3. 双击 **Start-CoreScope.cmd**，等待最后的 **[READY]**。浏览器打开 [http://127.0.0.1:8780](http://127.0.0.1:8780)。Windows 任务计划程序持续托管后台，关闭启动窗口或退出 Codex 后继续运行。双击 **Status-CoreScope.cmd** 检查运行状态；停止请双击 **Stop-CoreScope.cmd**，等待分析任务正常退出。

管理员入口 `/admin/login`，密码保存在本机 `.env` 的 `ADMIN_PASSWORD`。API 使用 8781，独立 PostgreSQL 使用 5448，均绑定本机。V2 和其他现有系统不需要停止。

```powershell
npm run corescope:status
npm run corescope:verify
# 两个真实模型连接检查，经过正式回执及请求熔断，可能产生费用：
node --env-file=.env scripts/corescope-operations.ts verify-models
```

## 信息链路

```mermaid
flowchart LR
  V[V2 SQLite 只读增量] --> B[保留来源身份与原始正文证据]
  R[公开 RSS 网页列表 JSON] --> I[去重入库]
  W[本机公众号缓存只读] --> I
  M[Dajiala 公众号原文] --> I
  X[Xquik 原始 X 账号] --> I
  XB[Bird 独立 X 账号采集] --> I
  B --> I
  I --> P[领域预筛与两次独立评分]
  P --> C[中文标题 摘要 标签 主体]
  C --> T[精选与主题列表]
  C --> E[事实与事件归组]
  E --> H[独立发布方热度与新闻时间线]
  T --> D[日报 周报 月报]
```

V2 的已有摘要与分数不是新站原始正文或新站精选结果。桥接保留原始标题、URL、发表时间、采集时间及正文证据，由新站规则重新分析。正文未经来源确认时明确标为 `unconfirmed`，不会因篇幅较长就宣称完整全文。

2026-11-01 接入DoublePulsar RSS完整字段、MIT科技评论和Speechhome匿名原站接口的[日常正文路由](docs/CORESCOPE_ROUTINE_BODY_ROUTES.md)。正常新材料需要正文时由原worker自动提取，三站禁止Jina；已有正常正文直接复用，历史已处理文章不自动重开。Speechhome仍由既有external信息流发现新链接，本次没有新增列表采集器。来源参与方式、全文许可和发布门槛保持。

2026-10-12 在原425个 canonical 来源上补齐191个入口，该批接入后为 **616个来源、600个启用**：480条原生、120条只读桥接、16条关闭路线。原生包括245 RSS、40网页列表、20 JSON、114 X、61公众号（52缓存、9 API）。所有原ID和暂停保留；原有5个可接入X账号改用Xquik，不再重复桥接。72个新增公开入口和10个新增公众号均完成正式库采集；X完成有预算的三账号批次验收，继续逐批采集。完整差异、重复清单、191个入口和证据见 [本次补齐验收](docs/CORESCOPE_ONLINE_EXPANSION.md)。桥接仍依赖V2产生新材料。

2026-10-13 将最新 AIHOT 公开观察中的20个已核查独立入口补入配置与正式库，该批后为 **636个来源、620个启用**，其中123个X运行路由为Bird。8个新增RSS/网页入口真实采集入库16条；3个公众号Dajiala实际列表请求成功，旧文章超出首轮7天范围未入库；9个新增X在当时受小时额度限制等待首轮成功。OpenAI Developers RSS作为独立学习资料，保留旧日期。原616个配置及V2只读边界保持；该批差异与当时验收见 [2026-10-13来源补充](docs/CORESCOPE_SOURCE_REFRESH_20261013.md)。

2026-10-15 再补齐44个已确认独立入口，该批后为 **680个来源、664个启用、16个停用**，含152个X、69个公众号。新增10个RSS/网页和29个X均已通过实际采集检查；其中27个来源已有材料、12个X成功但暂无可入库材料，累计关联280个去重文章ID。5个新增公众号已实际请求Dajiala，因余额不足（20001）等待充值后复验。METR的9份历史评测作为独立资料，保留原日期，不进入新闻池、精选或热点；原636项配置与V2只读边界保持。逐项清单、复用去重与验收限制见 [本次44项补齐验收](docs/CORESCOPE_SOURCE_EXPANSION_20261015.md)。

2026-10-20 补齐本轮确认的37个独立入口，当前 **717个来源、701个启用、16个停用**，含166个X、71个公众号。新增21个公开网站全部实际采集成功；14个X首轮全部请求成功，其中7个有可入库内容、7个暂无，部分X的窗口覆盖仍按分页继续补采。新增月之暗面、通义实验室公众号已实际请求Dajiala，均因余额不足（20001）等待复验。原680项运行配置、暂停和预算开关保持；V2只读再生成能重现全部717项配置。官网详情日期校验避免把未确认日期的文章按发现时间入库；采集成功与分析、发布分别验收。逐项入口、去重及回执结果见 [本次37项补齐验收](docs/CORESCOPE_SOURCE_EXPANSION_20261020.md)。

10 个非文章页独立处理：8 个监测明确的资源条目，2 个保留入口并说明接入限制；材料使用 `isolated` 模式，不进入新闻精选和热点。前端“更多 → 研究与开发资源”展示目录、关注范围和监测状态。缓存公众号依赖已授权缓存更新；新增9个公众号使用Dajiala官方url-selector，按公开biz核验账号身份，不管理共享采集程序。

来源配置和接入路线不代表每次抓取成功。逐源访问结果、日期证据及限制见 [接入审计](docs/corescope-source-admission-audit.json)，原 ID 映射及去重理由见 [来源映射](docs/corescope-v2-sources.json)。Qwen、AutoGPT、腾讯云等错配入口已改为各自公开入口；旧新智元中继缺少原文链接，暂时拒绝桥接新材料，其准确公众号来源另由缓存路线覆盖。

桥的事务游标是 `(updated_at,id)`，提交成功才前进；ledger 保证重复导入不重复建文章。默认从启动时水位开始持续同步，历史资料必须显式 `--bootstrap` 导入，防止一次重跑大量历史模型请求。

## 页面与内容规则

2026-10-13 接入独立 Bird provider：复用本机已有登录凭据和代理，五账号首批真实采集成功、新增14条，五篇按原规则在“全部动态”展示。该阶段114个X来源转Bird，后台按当时1 CLI/分钟、10/小时、120/滚动24小时逐个推进；全量逐源成功与历史完整覆盖仍需看运行状态。最新补充后共152个X；本次核对既有Bird数量预算开关已关闭，本次没有改变开关或额度。原来源ID、暂停、V2/BirdClaw和模型门槛保留。配置及阶段验收见 [Bird运行与验收](docs/CORESCOPE_BIRD_OPERATIONS.md)，当前新增项见上方44项验收。

- 精选保持当前上游的时间线与卡片布局，按领域、分类、来源与时间查看；单篇展示推荐理由、内容摘要和原文链接。
- 热点是事件排名。近 48 小时同一发布方只贡献一次热度，24 小时半衰期；至少两个独立参与方且包含有效报道才能入榜。稀疏资料不会硬造热点。
- 主题是配置目录与模型标签/主体过滤，允许一篇资料出现在多个主题；它不自动生成新主题，也不把公司提及当成事件主体。
- 核心网主题覆盖 5GC、6G/标准、云原生网络、网络安全和网络 AI；AI 主题覆盖 Agent、RAG/记忆、评测、安全、基础设施及产业商业。
- 保留上游五维评分、双评分结构和原有信源分级门槛，调整领域 KnowHow 与噪声案例。门槛尚须用你的标注样本进一步校准。
- 日报按北京时间每天 08:00 截止，周报/月报按日历周期。来源发布时间、入站时间和报告生成时间分别保留。

默认公开摘要与原文链接，不再发布未获授权的来源全文。页面读取不触发模型调用；付费分析集中在 worker，保留请求回执和熔断记录。密钥、数据库、日志、安装包均不提交 Git。

## 验证与文档

CoreScope 已按本机用户授权于 2026-12-05 将 12 个日常文本处理步骤切换到火山 API Gateway 的非流式 Responses 模型；向量模型保持原配置。具名预设本身不改变新部署的默认路由，本机选择由后台审计设置持久保存，继续沿用回执、预算开关和发布规则。V2 `vendor_a` 配置与私有密钥的安全复用、输出余量修复及验收说明见 [火山 Responses 接入](docs/CORESCOPE_VOLCENGINE_RESPONSES.md)。

2026-11-29 修正 Bird 抓新与历史分页的独立时钟及同一 worker 串行调度，补齐 AI 经营预筛边界，并接入五个公开 RSS；配置应用与真实验收见[本次修复记录](docs/CORESCOPE_FRESHNESS_REPAIR_20261129.md)。

2026-11-26 系统修复补齐结构化证据合同，纠正空日报与通知送达状态，恢复八个原站列表入口，并支持唯一 worker 的本机日常备份。部署验收、逐源结果和保留的上游限制见[本次修复记录](docs/CORESCOPE_SYSTEM_REPAIR_20261126.md)。

```powershell
npm run typecheck
python tests/corescope-v2-export.test.py
npm run corescope:test
npm run build -w @aihot/web
node --test apps/web/tests/*.test.ts
node scripts/smoke.ts --base http://127.0.0.1:8780
```

`corescope:test` 每次重建独立的临时 `corescope_test` 数据库，再迁移并移除真实模型密钥，只使用测试 HTTP stub。它拒绝重建仍有活动连接的测试库，不修改正式库。

[设计说明](docs/CORESCOPE_DESIGN.md) · [本机运行](docs/CORESCOPE_LOCAL.md) · [桥接说明](docs/CORESCOPE_V2_BRIDGE.md) · [信息源补齐验收](docs/CORESCOPE_ONLINE_EXPANSION.md) · [交付验收](docs/CORESCOPE_ACCEPTANCE.md) · [热点与主题机制](docs/CORESCOPE_MECHANISM.md) · [行业定制](docs/customize.md) · [部署](docs/deploy.md)

本版本首先交付本机完整系统。外网部署需要配置域名、访问策略及运维，不属于本机启动脚本。保留上游 MIT 许可证与版权声明，品牌和行业定制不代表上游作者认可。
