# Bird 接入、验收与运行说明

2026-10-13。设计基线见 [Bird设计评估](CORESCOPE_BIRD_COLLECTION_DESIGN.md)。本文记录实际实现和持续全量扩展的边界。

## 真实试点

CoreScope 已新增 `provider=bird`，用自己的 Node24 调用项目内固定的 Bird0.8.0，独立调度、入库、分析和发布。Windows当前用户 AUTH_TOKEN/CT0 只在内存中读取并注入 Bird，代理复用本机127.0.0.1:7897。没有嵌入BirdClaw、修改或启停V2/BirdClaw，也没有覆盖全局Bird。

项目依赖与BirdClaw所用全局包的52个JavaScript文件逐个哈希一致。真实whoami核验与BirdClaw acct_primary身份一致，回执2516完成；该核验不永久保证Cookie有效性或未来限流状态。

首批正式采集在北京时间16:16–16:21完成：

| 账号 | 原来源ID | 结果 | 新材料 |
|---|---|---|---:|
| AnthropicAI | corescope-x-anthropicai | 成功 | 1 |
| rohanpaul_ai | corescope-x-rohanpaul-ai | 成功 | 7 |
| emollick | v2-source-186 | 成功 | 6 |
| OpenAI | v2-source-190 | 成功，本轮窗口无新材料 | 0 |
| karpathy | v2-source-3725 | 成功，本轮窗口无新材料 | 0 |

首批新增14条，来源ID和原平台水位保留。所有调用经过Bird回执、预算和profile互斥。后台继续运行后，17:30快照为15轮成功、累计新增61条；12个不同账号已有成功记录，102个仍待首次成功。该数量会继续变化。

五篇来自Rohan Paul、AnthropicAI、emollick的材料按原模型与发布规则进入公开[全部动态](http://127.0.0.1:8780/all)，包括Natura-1、Claude蒸馏防御及端侧模型观点。没有手工提高分数、设置精选或修改行业门槛。原始帖链接、正文、来源和发布时间保留。浏览器实际看见中文标题、摘要、来源与评分，公开单篇HTTP200。入库和公开全部动态不等同于进入精选或热点。

真实回执重放：复用2517，`created=false/revised=false`，同一 `x:2109795898909950247`只有一条材料，新增Bird网络调用为0。

后台来源详情HTTP200，显示Bird选择、会话验证记录、当前供应商最近成功及覆盖缺口。实际API/HTML没有包含认证Cookie、管理员密码或模型密钥，验收用登录会话已退出。

## 全量扩展范围

试点后，本机来源路由按5→20→114扩展，114个启用X来源已配置为Bird；持久Windows托管worker逐个推进。**这不表示114个作者均已真实抓取成功。** 下方status的 `fleet.succeeded/awaiting_success` 与逐源详情反映实际进度。

2026-10-13初始政策为1 CLI/分钟、10/滚动小时、120/滚动24小时；当时全量目标间隔1440分钟，续读可提前检查，同样受总预算、公平调度和冷却限制。后续用户关闭次数预算，但旧1440分钟计划没有随之恢复。2026-11-29的修正及显式迁移命令见下方“抓新与历史独立调度”。一个CLI可能包含多个X请求，不能以CLI次数充当精确HTTP请求数，也不能据此保证两套系统合计流量。

一分钟定时器负责发现到期来源；正常Bird任务结束后串行接力下一项，不再把每分钟一个作者当成关闭预算后的隐含限额。最多保留一个待执行或正在调用的Bird任务，首页到期优先，历史续页利用其他时段。额度、已有排队任务、租约或冷却阻止排队时不虚增抓取失败；手工容量门控返回skipped/deferred并保留健康状态。RSS、网页、JSON、公众号及V2只读桥继续独立运行。

源包保留可选Xquik默认配置；本机Bird偏好保存在独立数据库并有审计，seed/route-upgrade保留人工配置。新的独立安装按plan/enable显式迁移，不依赖这台机器的数据库或私有.env。不自动回退到付费供应商。

## 配置与操作

CoreScope私有.env或后端collectors.env：

```dotenv
BIRD_ENABLED=true
BIRD_ACCOUNT_PROFILE=birdclaw-primary
BIRD_CREDENTIAL_MODE=user-env
BIRD_PROXY_URL=http://127.0.0.1:7897
# BIRD_EXPECTED_USER_ID=本人已核验的采集登录账号ID
# BIRD_EXPECTED_USERNAME=该登录账号句柄
```

user-env读取当前Windows用户已配置的AUTH_TOKEN/CT0，不依赖旧Codex/启动器环境。缺任一值时拒绝调用，避免自动读取浏览器另一账号。期望身份是采集登录账号，不是目标OpenAI等作者。Cookie禁止写来源JSON、CLI参数或Git；禁止运行会输出Cookie前缀的 `bird check`。

项目npm依赖固定Bird0.8.0；CLI优先使用项目node_modules。BIRD_CLI_PATH/BIRD_NODE_PATH用于明确的外部路径，BIRD_CLI_SHA256可绑定入口完整性。本机已固定核查过的入口哈希。无需Git Bash、BirdClaw Node26、3001服务器或SQLite原生npm包。

在项目根目录执行：

```powershell
.\Start-CoreScope.cmd
.\Status-CoreScope.cmd
.\Stop-CoreScope.cmd

# 状态检查不发X或模型请求。
node --env-file=.env scripts/corescope-bird.ts status

# 首次启用或更新Cookie后：经回执和预算核验真实登录身份。
node --env-file=.env scripts/corescope-bird.ts auth

# 默认五账号的可审阅迁移计划及应用。
node --env-file=.env scripts/corescope-bird.ts plan
node --env-file=.env scripts/corescope-bird.ts enable

# 手工真实验证最多五个来源，遵守同一预算。
node --env-file=.env scripts/corescope-bird.ts fetch --ids=corescope-x-anthropicai

# 首次将已审核的账号切换到Bird，默认抓新间隔180分钟。
node --env-file=.env scripts/corescope-bird.ts plan --all
node --env-file=.env scripts/corescope-bird.ts enable --all
```

operations只允许独立本机5448/corescope数据库，拒绝V2或其他数据库。来源修改使用正式管理员事务和审计；保留原ID、lastTweetId/initializedAt，旧供应商opaque cursor归档。Cookie变化、401或认证403时，更新用户配置后重新auth；更换登录账号必须核验期望身份，不绕过匹配检查。

看资讯：[全部动态](http://127.0.0.1:8780/all)。看状态：[后台来源管理](http://127.0.0.1:8780/admin/sources)。长期打开的公开页面需刷新/导航读取新数据。退出Codex或关闭启动窗口后，Windows托管服务继续运行；电脑重启/注销后仍需手动启动。

## 抓新与历史独立调度（2026-11-29修正）

同日只读核查发现正式174个Bird账号均仍使用旧容量规划的1440分钟间隔；24小时1346个成功页中1193页在续历史，来源“最近成功”不代表首页已刷新。续页结束再加完整1440分钟，还会把下次首页推迟到最后续页完成后的次日。该问题不通过提高分数、重开文章或清除历史游标解决。

本次实现将下一次抓新锚定为 `lastTopAt + interval_minutes`，历史有未读页时仍可5分钟后继续，两者取较早时刻。历史结束不重置抓新时钟。到期首页先排，其他时间按旧读取时间公平补历史；原游标、供应商切换/超窗缺口、身份、来源参与方式、全文许可和发布门槛保持。抓新仍只接收本账号原帖，回复和转帖规则不变。

正常定时任务在现有 `sources.fetch` 队列中携带Bird调度标记，完成后在相同worker中只续排一个后继；忽略的仅是本次刚完成、尚未由pg-boss结算的job ID。profile租约仍保证CLI互斥。被跳过的任务不立即自续，退出中的worker不自续；一分钟定时器负责后续恢复。失败任务仍按原失败时钟退避，共享冷却会挡住同profile，其他可用profile可以继续。未收到/unknown回执不清除、不换identity绕过、不额外重放。

取消次数预算后仍遵守真实上游冷却、认证验证和回执；`budgets.enabled=false`时保留的1/10/120数字不会阻断。该调度修正没有改变任何预算开关，也没有约束或调整BirdClaw的采集。

既有正式账号的旧1440分钟须显式调整，不运行会重写路由的 `enable`：先部署含本修正的worker，再生成本地可审阅计划。以下命令不直接发X或模型请求，只调整原正常队列后续的到期时间；后台恢复后正常任务会真实采集。

```powershell
node --env-file=.env scripts/corescope-bird.ts refresh-plan --all
# 查看私有 .data/bird/operations-refresh-plan.json：逐源版本、抓新到期、历史页数、下一次到期，不含opaque游标。
node --env-file=.env scripts/corescope-bird.ts refresh-apply --plan=.data/bird/operations-refresh-plan.json
```

计划只把启用Bird来源的1440改为180分钟；其他自定义间隔保持。每源通过正式 `updateSource` 的版本CAS，在同一事务写入间隔和下次到期并审计，配置/游标/缺口不改，不触发路由切换、文章重评或重新发布。当前正在运行的旧间隔任务若与调整竞争，会安全保留已收到回执而不提交旧时钟。并发版本变化返回conflict，由新计划单独复核剩余来源；不强制覆盖。重复应用已完成的同一计划为unchanged，不再改next_fetch_at或增加审计。既有受管升级账本读取该管理员审计后保护新间隔，旧1440源包也不能覆盖回去。

180分钟是抓新的目标节奏，不是完整历史覆盖承诺。应分别验收 `lastTopAt`、实际Bird回执、新帖身份入库、自然发布及热度结算；旧partial/unknown缺口在缺少真实补齐证据时继续保留。

## 完整性及故障边界

- 每次CLI一页，由CoreScope逐次保存回执和业务结果。CLI内部多页失败会丢前页，不能把单次max-pages改大。
- bottom cursor用于回溯，到期追新从顶部开始。空页丢cursor不证明完整覆盖；置顶、转发和引用不提前结束范围。
- 近期成功和完整覆盖分开。旧Xquik未读backlog与超48小时停机缺口持续保留，需独立补抓证据或人工确认，不能用新的一页擦掉。
- 所有X单源及分片提交锁定并核验来源快照；切换途中旧任务不覆盖新配置、游标、间隔或材料。Bird专用手工命令额外锁定期望供应商；等待期间来源改路由时，在创建抓取轮次或发送请求前跳过，不能转用付费接口。
- 历史provider按原证据固定，未知标unknown。Article元信息即使没有正文链接也触发待补；read只有正文证据才输出全文blocks，缺全文为unconfirmed，不隐式调用收费接口。
- 明确受保护作者拒绝公开采集；受保护引用正文从标准化和原始回执剔除。只暴露读取，无发帖、关注、点赞或私信。
- Node无shell、隐藏窗口、环境白名单、45秒总时限、8MiB JSON上限和独立query-ID缓存。取消只终止所持CLI，不按进程名结束其他Node。
- 429当前固定冷却15分钟，认证错误冷却30分钟并需重新auth。CLI没有可靠提供Retry-After，故不宣称精确上游时长。unknown网络结果遵守既有回执恢复策略，不循环重发。
- 单profile门控仅覆盖CoreScope API/worker/脚本，不约束BirdClaw合计流量。Bird npm已经停止维护，未文档化GraphQL可能变化；版本固定、隔离和回滚用于管理该限制。

## 验证与证据

类型检查、web生产构建通过；最终提交代码在独立空corescope_test后端全套702/702、0跳过；web32/32；生产HTTP/API/MCP smoke35/35。测试包含Bird回执/并发/分页/隐私、Article正文证据、手工命令路由变化、旧provider切换竞争、升级保护及Windows托管存活。

后端测试使用项目内私有官方Node24.20.0，生产仍为既有Node24.14.0，没有升级全局Node、V2或BirdClaw运行时。部署前独立PG备份 `.data/backups/corescope-before-bird-20261013.dump` 为145,651,599字节，pg_restore --list校验通过。

私有证据在 `.data/qa/`：bird-live-preflight.json、bird-pilot-processing.json、bird-http-acceptance.json、bird-replay-proof.json、bird-backend-final.log及边界快照；密钥、数据库和原始响应不提交Git。V2代码/配置、BirdClaw跟踪文件/config/全局CLI哈希和服务PID/创建时间用于边界复核。它们自己的服务正常更新数据库，不能要求运行中的数据库字节不变。17:30边界哈希复核全部一致，V2和BirdClaw服务仍为原PID及创建时间；重启后的CoreScope四角色ready，35项线上smoke通过。

关闭Bird总开关停止新调用而不删除材料；通过后台回退provider，供应商游标分别归档并保留缺口。付费供应商凭据与额度另行验证，回退不取消预算。

## 原102来源持续验收

2026-10-13用户随后授权关闭模型请求次数限制；CoreScope新增独立预算开关，本机只关闭 `llm`，Bird原1/分钟、10/滚动小时、120/滚动24小时额度仍启用。开关与分钟/小时/日用量一并显示在后台设置和CLI状态中。`enabled=false` 表示内部次数限制不拦截，仍保留回执、计数和费用；不能把“已用超过保留上限”当作当前额度等待。详见 [预算开关](CORESCOPE_LOCAL.md#按服务配置预算开关)。最近48小时最新2000条处理范围及所有逐源验收判据保持。

用户授权按既有Bird额度继续完成剩余102个来源，固定来源清单、逐源判据、当前失败与边界比较见 [全来源续验收](CORESCOPE_BIRD_FLEET_ACCEPTANCE.md)。此前修正失败供应商记录、历史失败统计与正文抓取预算等待时，后端全套706/706、web32/32、正式smoke35/35通过，保持当时额度。本次预算开关版本后端762/762、web40/40、正式smoke35/35通过。具体来源的真实采集和展示以持续验收快照为准，代码回归通过不能代替未抓取来源的在线验收。

2026-10-15用户另行批准固定115条既有X材料突破近期范围补处理，并修复3条模型输出终止失败、复核4个抓取失败。该授权不关闭全局48小时/2000条策略或Bird/embedding额度；使用固定清单许可、同一托管worker及原发布规则，见[固定材料补处理说明](CORESCOPE_PROCESSING_RECOVERY.md)。完成判断包含必要的事件/摘要及回执结算，实际结果以该批次私有清单和正式公开证明为准，不能将许可登记或任务入队当作处理完成。

随后用户澄清未希望agent自设试点额度限制本次工作。2026-10-15 11:30/11:33已分别正式审计关闭CoreScope的Bird/embedding内部次数预算，LLM仍关闭；这项最新配置覆盖此前试点1/10/120与30/240/1000的拦截状态，保留计数和数字供以后显式开启。不是X/Bird官方限额，也不更改BirdClaw。真实上游限制、身份互斥和未知回执防重发仍执行。解除后四源已有真实复核：claudeai、fal、GeneralistAI成功，其中fal新增3条；SpaceXAI仍返回安全分类target unavailable、无上报HTTP状态、CLI exit1，原因尚未确认，不把它认定永久失效。
