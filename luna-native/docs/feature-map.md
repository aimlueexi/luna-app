# Luna TV 功能地图（路线级，2026-12-24 建，基线 71cf6c4；2026-12-30 归类清零：105 个用例文件全归类；2026-12-31 第一批播放链路 CR-20261231 归类 playback-chain-batch1-20261231 + 整改轮 playback-chain-batch1-remediation-20261231 + 整改轮2 playback-chain-batch1-remediation2-20261231 见全局守卫附录；2026-12-31 第二批体验界面 CR-20261231-experience-batch2 归类 experience-batch2-20261231 + experience-batch2-coverage-20261231 见全局守卫附录）

用法：每批改动前查受影响路线，改完跑相关路线检查点+全量回归；交付附路线通过表（改善/退步/未验证按路线列）。
跑法：A=jest 用例（自动） B=浏览器预览截图（AI 真点） C=真机录屏（Lu 抽查）
归类规则：新增用例必须归类——单一路线主导的加到对应路线检查点证据栏，跨路线/全局守卫/整批整改的进文末「全局守卫附录」并写明理由；verify-luna maintain 未归类须为 0。
粒度：路线=用户目标，检查点 3-5/条；证据标注「子函数边界补充」=仅测纯函数异常/边界，不证明整条路线，路线结论以同行真行使证据为准；按钮级细节由现有 1009 条用例覆盖，地图不重复。

## R1 首页：打开就看到能播的内容
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 1.1 | 冷启首页渲染、底栏四页可达、骨架固定高不跳动 | A | app.test.tsx, bottom-nav-baseline.test.tsx, continue-skeleton-s6-20261226.test.tsx, skeleton-fixed-20261229.test.tsx |
| 1.2 | 最新上映最快源上屏、默认兜底 | A | lag-baseline-20261214.test.tsx, five-problems-app-20261221.test.tsx |
| 1.3 | 豆瓣热门横滚12带评分行高固定、关开关整区消失、失败可重试；首页跨区去重、最新增量合并、继续0%/30天过滤 | A | five-problems-remediation1-douban-20261221.test.tsx, five-problems-remediation2-douban-20261221.test.tsx, douban-four-20261225.test.tsx |
| 1.4 | 首页完整一屏外观与基线一致 | B | 预览截图 vs ui-baseline（图库待填） |
| 1.5 | 真机首页出内容速度 | C | Lu 录屏 |

## R2 分类：按类找到片
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 2.1 | 全部签多源兜底加载 | A | category.test.tsx, category-fallback-20261212.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 2.2 | 电影/电视剧父签聚合子签 | A | five-problems-app-20261221.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 2.3 | 具体签竞速、失败换源同步分类表 | A | category-race-guard-20261219.test.ts, category-source-chips.test.tsx |
| 2.4 | 分类页外观 | B | 预览截图 |
| 2.5 | 真机具体签打开速度 | C | Lu 录屏 |

## R3 搜索：搜得到、落得下
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 3.1 | 多源并发渐进显示、封顶落态不卡死、空态过半先出 | A | search.test.tsx, search-budget-20261222.test.tsx, search-relevance-20261212.test.tsx, search-empty-early-20261229.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 3.2 | 同词去重、不支持搜索源跳过 | A | search-budget-remediation1-20261222.test.tsx, search-budget-remediation2-20261222.test.tsx |
| 3.3 | 单行区头、海报标题刷新不丢 | A | search-head-20261223.test.tsx, dedupe-badge-poster-20261214.test.tsx, search-review-m1-low-20261223.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 3.4 | 收键盘不退搜索 | A | mainline-issues-app-20261223.test.tsx |
| 3.5 | 真机搜索落态时长 | C | Lu 录屏 |

## R4 详情：看清再播
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 4.1 | 详情渲染、选集、线路 | A | detail.test.tsx, low2-episode-index-20261223.test.ts, final-review-drawer-toast-20261223.test.tsx, final-review-newlow-20261223.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 4.2 | 豆瓣点卡匹配进详情、无命中落搜索、首败重试含 DNS 解析失败、DNS 抖动容错整池重试 | A | five-problems-remediation1-douban-20261221.test.tsx, five-problems-remediation2-douban-20261221.test.tsx, douban-tap-retry-20261229.test.tsx, dns-jitter-tolerance-20261230.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 4.3 | 空集/异常详情不崩 | A | final-review-empty-episode-20261223.test.tsx, exception.test.tsx |
| 4.4 | 详情页外观 | B | 预览截图 |

## R5 播放：点开就播
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 5.1 | 取址选 .m3u8 组、双组源不取云播 | A | mainline-issues-unit-20261223.test.ts |
| 5.2 | 换源池 8s 封顶、只转圈、失败页纯深色双钮（重试+切换资源）下方删资源区留简介选集推荐；未出画面缓冲 8s 自动换源（中途 15s、上限 2 次、partial 门控不延期 slow 硬上限+2s）；赢家验可播 2.5s 三值、播放账与搜索账分离源+host 双记熔断 2-30min、retry 不回头、池候选路由双腿日志、list 腿地板 4000/对冲 1500 | A | failure-page-a-20261223.test.tsx, switch-progress-20261223.test.tsx, p0-autoswitch.test.tsx, buffer-timeout-switch-20261225.test.tsx, five-problems-remediation2-unit-20261221.test.tsx, five-problems-remediation3-unit-20261221.test.tsx, five-problems-remediation4-resolver-timers-20261221.test.tsx, low-pack-a-20261218.test.tsx, low-pack-a-unit-20261218.test.tsx, remediation-switch-log-m-20261223.test.tsx, remediation-ui-review-20261223.test.tsx, residual-fix-20261226.test.tsx, playback-chain-batch1-20261231.test.tsx |
| 5.3 | 播放器骨架 1s 内到界面、横屏 fit 纯黑对称/比例记住、seek 立即执行拖动松手落位、位置意图跨换源保留 | A | player-skeleton-20261218.test.tsx, player-landscape-20261218.test.tsx, player.test.tsx, batch-c-player-s12-s13-s17-20261226.test.tsx, bottom-slim-20261226.test.tsx, five-problems-remediation1-unit-20261221.test.tsx, low-pack-b-20261218.test.tsx, low-pack-b-unit-20261218.test.tsx, regression-eliminate-20261226.test.tsx, residual-remediation-20261226.test.tsx, small-regressions-20261226.test.tsx, small-regressions-m1-scrubbing-20261226.test.tsx, subtitle-bar-20261226.test.tsx, registered-regressions-20261228.test.tsx, playback-chain-batch1-20261231.test.tsx |
| 5.4 | 四入口播放（详情/继续看/记录/追剧）、播放进度回写不串条目（切条目/语言变后节流写与卸载回写走最新回调，喂继续看/记录）、同片不同源历史合并保留最大进度/最近条目 | A+C | mainline-issues-app-20261223.test.tsx, player-progress-closure-20261227.test.tsx, playback-chain-batch1-20261231.test.tsx + Lu 录屏 |
| 5.5 | 真机出画面、播放流畅 | C | Lu 录屏（无自动化） |

## R6 追剧：追得上、不丢
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 6.1 | 已追小标记（心形全删）、长按/详情切换追剧、取消可撤销、进页主动查集快照迁移 | A | interaction-baseline-20261212.test.tsx |
| 6.2 | 追剧列表、继续看入口播 | A | hub.test.tsx, mainline-issues-app-20261223.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 6.3 | 追剧页外观/空态 | B | 预览截图 |
| 6.4 | 覆盖升级追剧数据存活 | C | Lu 真机（G4 必验） |

## R7 我的：数据与反馈
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 7.1 | 我的页子页可达 | A | p1-subpages.test.tsx, hub.test.tsx |
| 7.2 | 帮助与反馈、诊断日志导出双通道（保存到下载默认 SAF+分享可选）、日志上限 1000 条高频重复合并 error 不被冲掉 | A | feedback-20261216.test.tsx, feedback-pages-20261216.test.tsx, low-pack-d-20261218.test.tsx, playback-chain-batch1-20261231.test.tsx |
| 7.3 | 网络诊断逐源直连/代理 | A | diagnose-20261216.test.tsx, low-pack-c-20261218.test.tsx |
| 7.4 | 我的页外观 | B | 预览截图 |

## R8 设置：改了生效、升级不丢
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 8.1 | 设置项渲染与切换、主题三语言 | A | settings.test.tsx, theme.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 8.2 | 代理持久化、覆盖升级存活 | A+C | proxy-persistence-20261212.test.tsx + Lu 真机, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 8.3 | 导入配置、http 源拒绝、导入不改默认/代理 | A | import.test.tsx, import-http-reject-20261219.test.ts, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 8.4 | 设置页外观 | B | 预览截图 |

## 全局守卫附录（跨路线/全局守卫/整批整改，不属单路线）
| 文件 | 归全局理由 |
|---|---|
| experience-batch2-20261231.test.tsx | 第二批体验界面整批：首页/分类/搜索/详情/播放器/失败页/追剧跨 R1-R6 |
| experience-batch2-coverage-20261231.test.tsx | 第二批覆盖审计补齐：搜索调度/追剧排序角标/选集置灰与各区 testID 跨 R1-R6 |
| adb-fix-baseline-20261212.test.tsx | 整批基线：超时分级/竞速跨搜索 R3、详情 R4、首页 R1，另含返回导航与追剧 R6 |
| app-icon.test.ts | 全局守卫：桌面图标配置与资产，不属任何用户路线 |
| batch-a-fetch-s1-s5-20261226.test.tsx | 取源整批：探活/门控/重试跨播放 R5 与豆瓣点卡 R1/R4 |
| batch-b-geometry-skeleton-s7-s16-20261226.test.tsx | 几何/骨架整批：首页骨架 R1 与播放器 HUD/锁钮 R5 混合 |
| branch-gaps.test.tsx | 全局分支守卫：storage/data/导入/源表单/锁页异常分支跨 R7/R8 与数据层 |
| branch-sources.test.tsx | 子页整批：视频源/直播源/TVBox/数据页交互与导入跨 R7/R8 |
| data.test.ts | 数据层守卫：播放地址/直播/导入解析与探活，供 R4/R5/R8 共用 |
| delete-bottom-pause-20261226.test.tsx | 整批：播放器中心三钮/慢源切源 R5 与首页整页骨架 R1 混合 |
| five-problems-remediation1-app-20261221.test.tsx | 五问题整改整批：自动切源 R5、分类父签 R2、详情 resolver R4 混合 |
| five-problems-unit-20261221.test.tsx | 五问题整批：豆瓣竞速 R1、分类表 R2、失败页/骨架 R5 混合 |
| fix-345-baseline.test.tsx | 整批基线：播放触摸 R5、豆瓣点按 R1/R4、分类表 R2 混合 |
| home-search-baseline.test.tsx | 基线跨 R1 首页结构/继续观看与 R3 搜索入口/历史 |
| icons.test.ts | 全局守卫：图标统一，不属单路线 |
| lag-circuit-20261215.test.tsx | 卡顿整批：熔断/竞速参数跨搜索 R3、分类 R2、豆瓣 R1 |
| lag-fix2-20261215.test.tsx | 卡顿整批：队列/封顶/直连竞速/代理持久化跨取源各路线与 R8 |
| logic-baseline-20261212.test.tsx | 逻辑基线整批：状态互斥/导航/海报/追剧口径跨 R1/R3/R6 |
| low-fix-20261218.test.tsx | Low 整批：播放器横屏/失败页 R5 与诊断/反馈分享 R7 混合 |
| mainline-issues-review-20261223.test.tsx | 审查整改整批：换源池 R5、搜索计数/区头 R3、云播集 R4 混合 |
| p0-epg.test.ts | 直播 EPG 解析，直播无独立路线，属数据层守卫 |
| p1-guards.test.ts | 全局守卫：i18n 与品牌 token/色彩，跨全部路线 |
| p1-interaction.test.tsx | 整批：i18n 深层页 R8、播放器手势 R5、异常补充混合 |
| probe-negative-cost-20261226.test.tsx | 负耗时兜底跨详情测速摘要 R4 与换源候选 R5 |
| playback-chain-batch1-remediation-20261231.test.tsx | 第一批整改整批：验可播/熔断 H1-H7 跨播放 R5、历史合并 R5.4、日志/反馈 R7、横屏几何 R5 混合，不属单路线 |
| playback-chain-batch1-remediation2-20261231.test.tsx | 第一批整改轮2整批：健康账字段级合并/历史最近成对/seek额度/fallback传参半开跨播放 R5、日志关键判定 R7、验可播分片 R5 混合，不属单路线 |
| residual-fix-app-20261226.test.tsx | 残留整批：豆瓣 R1、水合未知期、共享失败行/骨架跨路线 |
| residual-fix-logic-20261226.test.tsx | 残留逻辑整批：探活/换源 R5、豆瓣双腿 R1、播放器几何混合 |
| residual-remediation2-20261226.test.tsx | 残留整改整批：播放器为主，另含数据页导入导出 R7 与追剧结论 R6 |
| review-fix-20261212.test.tsx | 审查整改整批：直播/锁屏/导入/追剧撤销/通知跨 R6/R7/R8 |
| review-fix2-20261212.test.tsx | 审查整改整批：首页竞速 R1、追剧查源 R6、Hub 交互混合 |
| review-remediation-20261226.test.tsx | 审查整改整批：双腿重试/探活门控/豆瓣迟到窗口跨 R1/R5 |
| review-remediation2-20261226.test.tsx | 审查整改整批：豆瓣落搜索 R1/R3、详情测速 R4、切源池 R5、首页骨架混合 |
| startup-player-controls-20261225.test.tsx | 整批：启动门/首页最新补齐 R1 与播放器控件 R5 混合 |
| ui-m1-low5-20261226.test.tsx | UI/Low 整批：播放器慢态 R5、详情测速 R4、豆瓣落态 R1 混合 |
| ui-tokens-margin-guard-20261223.test.ts | 全局视觉守卫：token 化与边距白名单，跨全部路线 |
| visual-guard.test.tsx | 全局视觉守卫：双主题 token 与各页结构/三语言，跨 R5/R6/R7 |

支撑文件（非用例）：ctx-fixture.ts, harness.tsx, mock-fetch.ts, __snapshots__/

## 缺口清单（无自动化覆盖，靠 B/C）
1. B 类基线图库为空：1.4/2.4/4.4/6.3/7.4/8.4 无基线图可比，待巡页录屏抽帧 Lu 确认入库
2. C 类真机项无自动化：1.5/2.5/3.5/5.5 速度与出画面、6.4/8.2 覆盖升级存活
3. 播放真实源冒烟不在 jest 内：取源类批次另跑真实源脚本
