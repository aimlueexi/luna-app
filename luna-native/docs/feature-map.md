# Luna TV 功能地图（路线级，2026-12-24 建，基线 71cf6c4）

用法：每批改动前查受影响路线，改完跑相关路线检查点+全量回归；交付附路线通过表（改善/退步/未验证按路线列）。
跑法：A=jest 用例（自动） B=浏览器预览截图（AI 真点） C=真机录屏（Lu 抽查）
粒度：路线=用户目标，检查点 3-5/条；证据标注「子函数边界补充」=仅测纯函数异常/边界，不证明整条路线，路线结论以同行真行使证据为准；按钮级细节由现有 1009 条用例覆盖，地图不重复。

## R1 首页：打开就看到能播的内容
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 1.1 | 冷启首页渲染、底栏四页可达 | A | app.test.tsx, bottom-nav-baseline.test.tsx |
| 1.2 | 最新上映最快源上屏、默认兜底 | A | lag-baseline-20261214.test.tsx, five-problems-app-20261221.test.tsx |
| 1.3 | 豆瓣热门区渲染、关开关整区消失、失败可重试 | A | five-problems-*-douban-20261221.test.tsx |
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
| 3.1 | 多源并发渐进显示、封顶落态不卡死 | A | search.test.tsx, search-budget-20261222.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 3.2 | 同词去重、不支持搜索源跳过 | A | search-budget-remediation*-20261222.test.tsx |
| 3.3 | 单行区头、海报标题刷新不丢 | A | search-head-20261223.test.tsx, dedupe-badge-poster-20261214.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 3.4 | 收键盘不退搜索 | A | mainline-issues-app-20261223.test.tsx |
| 3.5 | 真机搜索落态时长 | C | Lu 录屏 |

## R4 详情：看清再播
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 4.1 | 详情渲染、选集、线路 | A | detail.test.tsx, low2-episode-index-20261223.test.ts, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 4.2 | 豆瓣点卡匹配进详情、无命中落搜索 | A | five-problems-*-douban-20261221.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 4.3 | 空集/异常详情不崩 | A | final-review-empty-episode-20261223.test.tsx, exception.test.tsx |
| 4.4 | 详情页外观 | B | 预览截图 |

## R5 播放：点开就播
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 5.1 | 取址选 .m3u8 组、双组源不取云播 | A | mainline-issues-unit-20261223.test.ts |
| 5.2 | 换源池 8s 封顶、只转圈、失败页单重试钮；未出画面缓冲 8s 自动换源（中途 15s、上限 2 次） | A | failure-page-a-20261223.test.tsx, switch-progress-20261223.test.tsx, p0-autoswitch.test.tsx, buffer-timeout-switch-20261225.test.tsx |
| 5.3 | 播放器骨架 1s 内到界面、横屏切换 | A | player-skeleton-20261218.test.tsx, player-landscape-20261218.test.tsx, player.test.tsx |
| 5.4 | 四入口播放（详情/继续看/记录/追剧） | A+C | mainline-issues-app-20261223.test.tsx + Lu 录屏 |
| 5.5 | 真机出画面、播放流畅 | C | Lu 录屏（无自动化） |

## R6 追剧：追得上、不丢
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 6.1 | 心形切换追剧、取消可撤销 | A | interaction-baseline-20261212.test.tsx |
| 6.2 | 追剧列表、继续看入口播 | A | hub.test.tsx, mainline-issues-app-20261223.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 6.3 | 追剧页外观/空态 | B | 预览截图 |
| 6.4 | 覆盖升级追剧数据存活 | C | Lu 真机（G4 必验） |

## R7 我的：数据与反馈
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 7.1 | 我的页子页可达 | A | p1-subpages.test.tsx, hub.test.tsx |
| 7.2 | 帮助与反馈、诊断日志导出 | A | feedback-20261216.test.tsx, feedback-pages-20261216.test.tsx |
| 7.3 | 网络诊断逐源直连/代理 | A | diagnose-20261216.test.tsx |
| 7.4 | 我的页外观 | B | 预览截图 |

## R8 设置：改了生效、升级不丢
| # | 检查点 | 跑法 | 证据 |
|---|---|---|---|
| 8.1 | 设置项渲染与切换、主题三语言 | A | settings.test.tsx, theme.test.tsx, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 8.2 | 代理持久化、覆盖升级存活 | A+C | proxy-persistence-20261212.test.tsx + Lu 真机, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 8.3 | 导入配置、http 源拒绝、导入不改默认/代理 | A | import.test.tsx, import-http-reject-20261219.test.ts, feature-map-gaps-20261224.test.ts（子函数边界补充） |
| 8.4 | 设置页外观 | B | 预览截图 |

## 横切（不属单路线）
- 数据层/熔断/竞速：data.test.ts, lag-circuit-20261215.test.tsx, lag-fix2-20261215.test.tsx, branch-sources.test.tsx, branch-gaps.test.tsx
- 视觉守卫：visual-guard.test.tsx, ui-tokens-margin-guard-20261223.test.ts, icons.test.ts, app-icon.test.ts
- 基线回归：adb-fix-baseline-20261212, fix-345-baseline, home-search-baseline, logic-baseline-20261212, p1-guards, p1-interaction, search-relevance-20261212, review-fix*, low-pack-*, low-fix-20261218, final-review-*, remediation-*, five-problems-unit/remediation-unit, mainline-issues-review-20261223, search-review-m1-low-20261223, p0-epg.test.ts
- 支撑文件（非用例）：ctx-fixture.ts, harness.tsx, mock-fetch.ts, __snapshots__/

## 缺口清单（无自动化覆盖，靠 B/C）
1. B 类基线图库为空：1.4/2.4/4.4/6.3/7.4/8.4 无基线图可比，待巡页录屏抽帧 Lu 确认入库
2. C 类真机项无自动化：1.5/2.5/3.5/5.5 速度与出画面、6.4/8.2 覆盖升级存活
3. 播放真实源冒烟不在 jest 内：取源类批次另跑真实源脚本
