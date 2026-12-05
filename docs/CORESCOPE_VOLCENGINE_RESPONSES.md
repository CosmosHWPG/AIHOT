# CoreScope 火山 Responses 模型接入

具名预设 `volcengine-deepseek-v4.1-flash` 由 CoreScope 独立 HTTPS 调用火山 API Gateway 的 OpenAI Responses 兼容接口。2026-12-05 已按用户授权复用 V2 私有密钥，并通过后台将本机全部 12 个文本处理步骤切换到此预设；向量模型不变。新部署仍保留原默认路由及逐步骤选择。领域预筛、双评分、发布门槛、预算开关和回执计数保持；不依赖 V2 数据库、Worker、评分合同或补跑机制，也不操作 BirdClaw。

## 配置与选择

只在 CoreScope 的后端私有 `.env` 配置三项：

```dotenv
VOLCENGINE_BASE_URL=https://st8tp3ajl0df3n8b8l8qu.apigateway-cn-beijing.volceapi.com/v1
VOLCENGINE_MODEL=volcengine/deepseek-v4.1-flash
VOLCENGINE_API_KEY=在本机填写，勿提交或粘贴到聊天
```

`BASE_URL` 不带末尾 `/responses`，调用层统一追加它。模型标识以网关当前接受的为准；预设默认标识可由 `VOLCENGINE_MODEL` 覆盖。传输超时为 300 秒，非流式 `stream:false`、`store:false`；此接入不支持 SSE，也没有自动备用切换。

已有 V2 私有配置可以只读导入，明确固定 `vendor_a`，不使用配置文件的 `active_provider`（它目前可以是 `official`）：

```powershell
python scripts/corescope-configure-volcengine.py --v2-root "D:\AINews_V2\pipeline-modularization-v2\tech-insight-loop-clean-20260608-093456" --dry-run
python scripts/corescope-configure-volcengine.py --v2-root "D:\AINews_V2\pipeline-modularization-v2\tech-insight-loop-clean-20260608-093456"
```

可用 `--destination` 指向另一份 CoreScope 独立 `.env`，用于正式部署或隔离演练。目标目录须有本项目的 `package.json`、`site/models.ts`、`scripts/corescope-runtime.ps1`，脚本拒绝写入 V2 目录；读取 `config/deepseek-providers.json` 的 `providers.vendor_a`，从该档案的 `api_key_env` 找密钥。读取顺序与 V2 加载器一致：进程环境优先，然后 `.env.local`、`config/openrouter.env`、`config/deepseek.env`；不导入或执行 V2 Python 模块。

脚本只新增或更新 `VOLCENGINE_BASE_URL`、`VOLCENGINE_MODEL`、`VOLCENGINE_API_KEY`，不打印密钥，不改其他 `.env` 字节、默认模型、安全阀、代理或预算。已有非空不同值时默认拒绝；确认变更内容后才用 `--replace`。相同配置再次运行不改文件。脚本自身不访问模型、数据库或启停服务。

配置和应用代码更新后，按照 [本机部署流程](CORESCOPE_LOCAL.md) 停止、更新、启动 CoreScope，使后端加载同一份私有配置。后台“模型与评测”会出现新预设；可对预筛、评分、理解、摘要、结构、归组、复核、综述或报告等步骤分别选择。后台的选择优先于相应的环境变量，默认步骤仍沿用现有模型。若需要用环境变量明确选择单步，例如：

```dotenv
PREFILTER_MODEL=volcengine-deepseek-v4.1-flash
```

这不会自动改变其他步骤、向量模型或来源参与方式。回到 `default` 即恢复当前默认路由；新模型不会自动重评已处理文章。

可使用原运维命令验证指定路由：

```powershell
node --env-file=.env scripts/corescope-operations.ts verify-models --model=volcengine-deepseek-v4.1-flash
```

带 `--model` 时仅检查该文本路由：固定的小型 JSON 与纯文本任务各一次，步骤请求 2048，实际发送时应用该预设的输出下限；继续走正式回执与当前预算开关，可能产生实际费用。相同命令复用已完成回答，包括加大输出余量前已经有效的回答，遇到未知结果停止，不额外调用向量模型，不更改任何步骤的模型选择，也不产生新闻或公开文章。不带该参数的原默认模型与向量检查保持原行为。

## 请求、回执与缓存

Responses 使用 `input` 的 system/user 消息和 `max_output_tokens`；JSON 任务发 `text.format.type=json_object`，文本任务保留原文本解析合同。只有 `status=completed`、终态一致、助手消息完成且存在有效 `output_text`，随后通过本站 JSON/业务字段校验，才算可用回答；HTTP 200 不能单独证明成功，不从 Chat Completions 的 `choices` 取答案。

本路由沿用该网关已经验证的参数集合，未携带原 Chat 请求的 `temperature` 或 OpenRouter `extra` 扩展；采样使用网关默认值。未启用工具调用、背景任务或流式处理。

各步骤保持原有输入和结果合同；该火山预设的实际总输出上限至少为 16384 token，步骤所需上限更高时保留更高值。原因是首次真实新闻切换中，512–1200 token 的短任务额度全部被模型推理消耗，响应 `incomplete/length`、没有最终正文；小型连接测试未暴露这一问题。该上限同时容纳推理与最终回答，不代表每次都消耗 16384 token，实际用量继续按供应商回执记账。此调整只用于火山预设，不改变旧 Chat 模型。V2 档案中的 131072 是其输出参数，不作为本站统一输出额度或已确认的输入/上下文上限。

扩大输出余量前，相同完整身份的有效旧回答继续直接复用；旧的 pending/unknown 仍阻止发送。已明确终止且无可用回答的旧失败保留原证据，后续正常任务可以使用独立记账的新输出额度生成，不清回执、不更改提示词版本或业务门槛。

`prompt_cache_key` 按本站业务、模型、用途、提示词版本和系统前缀稳定生成；不使用 `user_id`，也不把文章 ID 或不断变化的正文放进缓存分组键。相同前缀有机会利用供应商缓存，但缓存分组键不等同本站回执防重。缓存命中以原始 `usage.input_tokens_details.cached_tokens` 为准；缺失保留未知，不补记为 0，不承诺与 V2 跨系统共享缓存。

所有真实请求继续经过 CoreScope `llm` 服务的回执和现有预算开关，不创建或自动启用新的供应商次数额度。已收到的相同逻辑请求直接复用；同一待完成请求不并发重发。请求发送后的超时、非终态响应或缺少完成证据会保留 `unknown`。本路由的 `unknownRecovery:manual` 标记阻止既有定时恢复自动释放并重发；需先核实供应商结果、计费及重试风险，再由管理员使用原审计入口处理，不静默切换到另一模型重复购买回答。

TLS 校验和适用的模型出口配置保持，脚本不复制 V2 代理、不使用采集专用代理替代模型路由，也不关闭证书验证。密钥只在后端读取，网页和公开 API 不得到密钥。

## 首次接入验收记录（切流前）

2026-12-05 21:19（北京时间）受控真实网关检查已通过：JSON 和纯文本各一个固定任务，回执分别为 568146、568147，均为 `completed`、`attempts=1`、实际 live 尝试 1 次；原生响应 `status=completed` 且业务字段/文本合同通过。两次响应分别报告输入/输出 token 为 75/100、49/26，`cached_tokens` 都明确为 0，不将其泛化为其他请求或跨系统缓存结论。21:24 再运行同一命令均 `reused=true`，没有新增付费尝试。

该阶段 CoreScope 三项私有配置从指定 V2 `vendor_a` 导入，其他 `.env` 配置、全部预算和后台步骤选择与导入前相同。当时默认仍为 OpenRouter `deepseek/deepseek-v4.1-flash`，连接检查没有切换生产流量、调用向量或重评真实文章。

隔离假服务已覆盖旧 Chat 和新 Responses 各自的普通文章五步处理链路、JSON/文本及 endpoint 的独立回执、缓存分组、终态/字段错误、未知状态/超时禁止自动重发、预算与总开关。缓存估算测试保留新 Responses 缺失/非法命中计数的未知状态，旧 Chat 行为保持。配置导入的 15 个隔离用例及实际只读 dry-run 通过。

最终类型检查、后端全套 **1695/1695**、前端 **78/78** 和构建通过。首轮全套因测试 shell 未将便携 Node/PostgreSQL/OpenSSL 放进 PATH，导致备份工具缺失、旧 Node 提前拒绝及 TLS 夹具无法启动；另发现环境变量检查遗漏 `site/` 模型配置，已让检查覆盖真实站点配置，未添加变量豁免。修正测试入口后全套无失败或跳过，未为环境问题改动正式启停或备份逻辑。独立 5551 测试集群已正常停止，原有测试库与附件数据保留。

该阶段应用 `610d40f` 于 2026-12-05 **21:44:39（北京时间）** 在正式 CoreScope Windows System 托管下 ready，release 为 `corescope-volcengine-20261205-610d40f`。原有重启后的登录恢复修正随版本保留，未修改启动、备份或数据库结构。补齐了后台恢复状态：这条路由首次出现 unknown 时即标记需要人工核对，避免提示仍会在 30 分钟后自动重发。补充后再跑全套后端 **1695/1695**、类型检查通过；前端代码未变，已通过的 **78/78** 与构建结果继续有效。

正式站点 smoke **32/32** 通过。实际管理员 API 返回新模型选项，12 个处理能力全部仍为 `default`；验证会话已退出，公开及管理员载荷未输出部署密钥。两条真实检查回执再次核查仍 completed、attempts=1、live_attempts=1；部署后验证复用既有回答，没有再购买答案。

截至 **21:45:32** 的最终安全快照，753 个来源配置指纹、模型选择、全部预算、领域/发布/热度保护文件与接入前相同。私有 `.env` 只增加三个 VOLCENGINE 键及有意更新运行 release；当前默认 OpenRouter 模型和向量模型保持。V2 引用的四个配置/适配器文件哈希相同，8775 监听 PID 保持 24272。本任务没有改写或启停 V2/BirdClaw；另观察到 BirdClaw 的 3001 监听 PID 从 16892 变为 2976，原因/操作者未核对，按独立外部变更记录，未恢复或干预其状态。

该阶段安全快照和线上结果在正式项目 `.data/qa/volcengine-responses-20261205/`，隔离回归及只读接入前快照在工作树同名私有目录，不提交密钥、原始回答、正文或数据库。当时仅协议及固定小任务通过验收；后续切流和真实业务结果见下一节，连接测试不代表长期新闻质量校准。

## 本机日常切流与输出修复（2026-12-05）

用户另行授权日常流量切换和复用 V2 保存的火山密钥后，先只读核对指定 `vendor_a`，三项配置与 V2 一致，无需重复改写密钥。21:54:11 首次将 12 个文本步骤通过原管理员 API 切换并审计；真实文章的结构、归组及事件综述暴露了短输出额度被推理全部消耗的问题。首轮共 10 个逻辑回执遇到该截断，22:00 快照仍有 9 行失败，unknown 为 0；同时已有 4 篇自然公开和 3 篇原规则过滤，不能据此认定切流全部通过。

21:57:43 通过同一管理员入口临时恢复旧默认路由，避免继续重复购买小额度截断回答。修复为仅火山预设配置 `outputTokenFloor:16384`，保留较高步骤额度；旧有效回答按完整身份复用，旧 pending/unknown 阻止发送，明确失败才允许正常任务进入独立大额度回执。没有清历史计数或失败记录，没有放宽领域、评分和发布条件。

修复后类型检查、后端全套 **1700/1700**、前端 **78/78** 和构建通过。原 CoreScope Windows 托管正常排空和停止，应用 `703eb8b` 于 **22:10:58** 重新 ready，正式站点 smoke **32/32** 通过；没有新增依赖或数据库迁移。隔离 5551 测试集群已正常停止，数据保留。

**22:11:09** 再次通过原管理员 API 将预筛、评分、理解、摘要、用词修订、结构、归组、归组复核、事件综述、报告、翻译、反馈全部选为火山预设；12 项均由 API 核对为 `admin` 选择，会话已退出。模型选择缓存最长 60 秒，旧在途请求可以正常收尾；不强制重评旧文章，也不人为触发尚未到期的周报/月报或读者反馈。原两条连接检查回执 568146/568147 在新输出配置下仍 `reused=true`，没有重复付费。

截至 **22:15:21** 的正常 worker 快照，新火山回执 47 个，全部实际输出上限至少 16384；新失败和 unknown 均为 0，没有混入旧小额度请求。预筛、两次评分、结构、摘要、事件归组和综述已有 completed 回执。12 篇当前修订的新分析中，3 篇自然公开、9 篇按原领域规则 BLOCK；另有 1 篇正常待处理，不属于处理失败。本次没有手工入队、重评或修改精选/发布资格。

三个不同来源的公开样本，分析模型均为火山预设、当前文章修订与 publication 对齐、归组均 complete；详情及全部动态 API/HTML 的原文 URL、标题、分数均通过：

| 来源 | 本机公开样本 |
| --- | --- |
| Hacker News | [详情](http://127.0.0.1:8780/items/rnmc78fntkfnjhngg57hkez0j) |
| TechCrunch News | [详情](http://127.0.0.1:8780/items/prvxk5x1n9dftdvfrhp6gauf4) |
| Techmeme | [详情](http://127.0.0.1:8780/items/j93xridahrkg5g8kdgba55xae) |

**22:15:37** 再核对：切换后 60 秒缓存期结束起，12 个能力用途集合的新 live 文本请求全部为火山模型及 `responses` 协议，旧 Chat 新发为 0。初始 60 秒内 33 个旧 Chat 请求属于缓存过渡，另一个旧评分在切换前已启动；没有把这些算成新火山请求。首轮截断涉及的 8 个文章身份目前归组均 complete、无处理或归组错误；Decoder 文章修订2已于22:05由旧路由正常分析公开，两个事件综述也有有效 completed 回执。旧失败记录保留，未为清除历史失败而重复购买回答。

第三轮 **22:17:19** 快照收口：新火山回执 60 个（56 completed、3 received、1 pending），59 个供应商回答已原生 completed，失败和 unknown 仍为 0。15 篇当前修订分析中 5 篇自然公开、10 篇原领域过滤；5 篇公开样本全部归组 complete，来自不同来源，均通过详情与全部动态 API/HTML 验证。正常队列另有 1 篇进行中，不将此说成历史积压全部清空。22:17:57 路由补证中，缓存期后的 64 个新 live 文本尝试全部为火山 Responses，旧 Chat 新发为 0。只读观察没有额外发出模型请求，唯一正常 worker 持续运行；周/月报等未到期任务仅验证配置与隔离测试，不人为制造付费任务。安全完整结果为私有目录中的 `second-switch-summary.md/json`、逐篇及逐回执 CSV。

22:11:32 边界核查确认 753 个来源的配置/参与方式/全文许可、全部预算开关与数值、私有环境中其余配置、领域/发布/热度文件指纹均不变；嵌入继续使用 `qwen/qwen3-embedding-8b`。V2 四个引用文件哈希不变，V2 8775 PID24272、BirdClaw 3001 PID2976 保持当前基线；本次没有对这两个系统执行写入、启停或配置操作。Windows 宿主、数据库、API、网页、worker 和只读桥接均健康。

本轮安全切流、回退、真实业务和逐篇公开验证记录保存于正式项目 `.data/qa/volcengine-switch-20261205/`；仅含必要元数据，不提交密钥、原始回答、正文和数据库。

协议参考：[OpenAI Responses 创建接口](https://developers.openai.com/api/reference/resources/responses/methods/create)。网关实际支持范围以指定 V2 适配器和本次真实响应为准。
