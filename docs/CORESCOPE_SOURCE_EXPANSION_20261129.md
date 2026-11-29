# 2026-11-29：5 个公开 RSS 接入与 X 常规抓新间隔

本次准备了 BBC Technology、9to5Mac、Techmeme、SiliconANGLE、Futurism 五个独立公开 RSS 入口。五站已使用正式 CoreScope 的 `guardedFetch` 和现有出口各读取一次，均为 HTTP 200、有效 RSS，频道链接与发布者域名相符。本记录先区分配置准备、免费入口验证和正式采集验收；HTTP 200 和解析成功不代表已经入库或公开。

## 配置与去重

对原持久配置的 735 项、补充包和正式库的 748 项安全身份快照，核查规范化 feed URL、发布者域名及名称别名，五个入口没有已有同频道配置。新增项全部为 T2、`editorial`，由原领域预筛、评分、写作、事件和发布规则处理；消费硬件或其他无关材料可以正常被排除。`site_fulltext`、`syndicate_fulltext` 均保持 `false`，读者只获得摘要和原文链接。

| 稳定 ID | 来源与入口 | 常规间隔 | 首轮上限 | 免费读取条目数 |
| --- | --- | ---: | ---: | ---: |
| `corescope-rss-bbc-technology` | [BBC Technology](https://feeds.bbci.co.uk/news/technology/rss.xml) | 60 分钟 | 10 | 21 |
| `corescope-rss-9to5mac` | [9to5Mac](https://9to5mac.com/feed/) | 60 分钟 | 10 | 100 |
| `corescope-rss-techmeme` | [Techmeme](https://www.techmeme.com/feed.xml) | 60 分钟 | 10 | 15 |
| `corescope-rss-siliconangle` | [SiliconANGLE](https://siliconangle.com/feed/) | 60 分钟 | 10 | 30 |
| `corescope-rss-futurism` | [Futurism](https://futurism.com/feed) | 60 分钟 | 10 | 80 |

原有 RSS 的首轮默认上限仍为 2；再生成器现在保留经过审核的 RSS 显式 `initialBackfillLimit`（1–10），拒绝越界或无效类型。五个新源首轮合计最多 50 条，并按真实原始发表时间排序。正常全局最近 48 小时、最新 2000 条处理范围保持，首轮上限不承诺补齐整个 feed 或历史。原来源的暂停、参与方式、发布权限和其他采集配置保持。

持久配置本次由 735 增为 **740 项（724 启用、16 停用）**。正式库在准备前已有 **748 项**，其中 13 项是已有的运行态差异；它们没有被本次准备操作覆盖或收回。正式新增应只通过正常来源创建与审计入口追加五项，预期为 753 项，不能用 740 项配置包覆盖整个正式库。

## 正文与聚合条目合同

Futurism 的 80 条响应均提供 `content:encoded`，按现有 RSS 清洗和正文合同复用；其余四站仅提供 description。description 不会因为有几百字符就被强制设为完整正文，未设置 `summaryIsBody=true`。普通 RSS 缺正文时仍按现有原站提取和正常处理规则工作。

BBC 的一条真实原页核查证明 RSS `pubDate=2026-11-28T16:01:09Z` 对应原页的 `dateModified=16:01:09.455Z`，实际 `datePublished` 和可见原始时间均为 `07:26:06.090Z`。仅新 BBC 源复用现有详情规则，每轮最多核验 10 页，以 `time[data-testid="timestamp"][datetime]` 为权威原始时间并要求其存在；先清除不可靠的列表日期，缺原始时间则不准入，不能退回更新时间或将旧文包装为新文。其他四个新源及既有来源日期合同不改。这些新源尚未正式创建，不需要修写已有文章时间。

BBC RSS 同时给文章链接附加 `at_medium/at_campaign`，原站文章身份不依赖这两个追踪键。本次只对 `bbc.co.uk`、`bbc.com` 的 `/news/articles/<id>` 路径剔除这两个明确的键，使同域带参数链接与无参数原文复用同一材料身份。其他主机、BBC 非文章路径及其他查询参数保持，不把 `.com` 与 `.co.uk` 当作同一版本。正式库只读检查中的 20 条既有 BBC 材料没有这两个参数，目标新文也不存在，因此没有历史身份重写、合并或迁移。

Techmeme 的永久链接仍返回多条新闻的整页。2026-11-29 对 [p8 条目](https://www.techmeme.com/261129/p8#a261129p8) 单次正式出口读取后，离线比较发现旧通用提取给出 1734 字符，却没有目标主标题。页面使用大写 `NAME/CLASS/ID` 属性，DOM 解析后需要按 HTML 的属性名大小写语义处理，不能拿小写夹具通过代替真实页面验收。

本次复用现有 `preserveUrlFragment=true` 保留材料锚点身份，仅对 `https://techmeme.com` 和 `https://www.techmeme.com` 的该路由限定读取：

- URL 必须为 `/YYMMDD/pN#aYYMMDDpN`，目标 `a[name]` 恰好一个，所属 `div.clus` 恰好一个事件锚点，条目 ID 与 URL 一致。
- 只读取目标主新闻的 `.ii` 区域，排除同组额外讨论、赞助链接和其他新闻。其链接所指媒体不会被再造为多个热度参与方，整个来源保持一个 `publisher:techmeme.com` 信号组。
- 不使用整页日期或封面，保留 RSS 已确认的原始发表时间。获取的是 Techmeme 自己的短讯条目，不能称为所链 FT 等媒体的完整原文。
- 目标缺失、多锚点、结构不符或正文不足原 200 字符阈值时保持 `unconfirmed`；禁止用整页 Jina 回答弥补。没有放宽正文、领域、评分或公开条件。

同一已保存页面的 19 个公开条目离线比较中，14 个可确认目标主新闻，目标主标题均保留、其他条目主标题混入为 0；另外 5 个保持未确认。指定 p8 从旧错误正文改为目标条目的 273 字符，目标主标题通过，其他条目混入为 0。此结果是同一页面内的解析验证，不是分别重新抓取 19 个页面，也不代表 19 条均已入库或公开。

## X 配置持久化

本次仅将全量来源包及 X 补充包中现有的 60 项 `x_search` 常规间隔从 1440 分钟改为 180 分钟；原有 114 项 180 分钟保持不变，非 X 间隔不改。这与同一 Bird 队列的串行推进配套，不新增 worker，不改凭据、供应商、额度开关、48 小时分页窗口或发布规则。运行态的正式审计更新与采集回执另行验收，不能以 JSON 修改代替执行成功。

## 持久化、检查与当前边界

- 新入口和验证元数据同时写入 [全量来源](../industry/sources.json)、[公开来源补充包](../industry/corescope-online-supplement.json)；X 间隔写入 [X 补充包](../industry/corescope-online-x-supplement.json)，避免下次只读再生成恢复旧的每日间隔。
- [V2 映射摘要](corescope-v2-sources.json)只追加本轮来源 ID 和更新计数，原映射行保持。[结构化记录](corescope-source-expansion-20261129.json)保留公开入口、真实日期、前两条原 URL 和当前验收阶段。
- 已完成 Python 来源再生成与去重测试 **29/29**，正文组件纯解析测试 **14/14**。包含聚合条目丢失、歧义、大小写、邻条排除和普通站点兼容；Reader 禁用回退的数据库集成测试已补入原文件，等待统一隔离回归。
- 正式库追加、正常 worker 抓取、材料复用去重、当前修订分析、API/HTML 展示与热度结算尚须在部署后记录真实结果。未达到条件的材料应分别记录等待、领域过滤或失败，不制造精选或热点。
- 本次准备未写正式来源库、未对新材料调用 Jina/Bird/LLM、未启停服务；V2、BirdClaw 及其他 checkout 未修改。

公开 feed 原始响应、Techmeme 页面与安全比较快照保存在本机忽略目录 `.data/qa/hot-gap-20261129/`，不提交原始正文、私有配置或数据库。
