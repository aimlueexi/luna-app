// 播放取址规划纯函数（五问题 P2）：预算/时序单点定义，App resolver
// 只做编排。D1：auto 当前源 600ms 对冲换源池；池预算 2026-12-23
// 主线①b 由 2 秒放宽到 8 秒（池内 search+detail 两段串行在手机代理
// 路径下物理进不了 2 秒，2 秒误杀全池；manual 单源同理一并 8 秒）；
// D2：retry 池先行、当前源延长到 8 秒。

export const RESOLVE_HEDGE_MS = 600;
export const RESOLVE_POOL_BUDGET_MS = 8000;
export const RESOLVE_RETRY_BUDGET_MS = 8000;
export const RESOLVE_KNOWN_SLOW_MS = 2000;

export type ResolveMode = "auto" | "retry" | "switch-fastest" | "manual-source" | "auto-switch";
export type ResolveOrigin = "browse" | "player" | "player-failed";
export type ResolveFailReason = "no-url" | "timeout" | "no-candidate" | "all-failed";

export type ResolvePlan = {
  // 当前源详情是否参与（switch-fastest/manual 已知条目除外）
  useCurrent: boolean;
  // 换源池启动延迟：0=立即，600=当前源先行对冲，Infinity=不启池
  poolDelayMs: number;
  // 池启动后预算（池不启动时为当前源预算）
  poolBudgetMs: number;
  // 当前源详情总预算
  currentBudgetMs: number;
  // 池无赢家时是否等当前源延长预算（retry 活路）
  extendCurrent: boolean;
};

export function planResolve(opts: {
  mode: ResolveMode;
  hasCurrent: boolean;
  currentKnownSlow: boolean;
  poolSize: number;
  // CR-20261231：retry 当前源在播放熔断内时不回头，当前源腿跳过只跑池
  currentPlayCircuitOpen?: boolean;
}): ResolvePlan {
  const { mode, hasCurrent, currentKnownSlow, poolSize } = opts;
  if (mode === "retry" && opts.currentPlayCircuitOpen) {
    return {
      useCurrent: false,
      poolDelayMs: poolSize > 0 ? 0 : Infinity,
      poolBudgetMs: RESOLVE_POOL_BUDGET_MS,
      currentBudgetMs: 0,
      extendCurrent: false,
    };
  }
  if (mode === "switch-fastest" || mode === "auto-switch") {
    return { useCurrent: false, poolDelayMs: 0, poolBudgetMs: RESOLVE_POOL_BUDGET_MS, currentBudgetMs: 0, extendCurrent: false };
  }
  if (mode === "manual-source") {
    return { useCurrent: hasCurrent, poolDelayMs: Infinity, poolBudgetMs: 0, currentBudgetMs: RESOLVE_POOL_BUDGET_MS, extendCurrent: false };
  }
  if (mode === "retry") {
    // 池先行（t0 立即）+ 当前源延长 8 秒；无池时当前源独跑延长预算
    return {
      useCurrent: hasCurrent,
      poolDelayMs: poolSize > 0 ? 0 : Infinity,
      poolBudgetMs: RESOLVE_POOL_BUDGET_MS,
      currentBudgetMs: RESOLVE_RETRY_BUDGET_MS,
      extendCurrent: hasCurrent,
    };
  }
  // auto：已知慢/无当前源时池立即启动；否则当前源先行 600ms 对冲。
  // 无池时当前源给满详情预算（唯一源慢仍能播，落失败前不误杀）
  if (!hasCurrent) {
    return { useCurrent: false, poolDelayMs: 0, poolBudgetMs: RESOLVE_POOL_BUDGET_MS, currentBudgetMs: 0, extendCurrent: false };
  }
  if (poolSize === 0) {
    return { useCurrent: true, poolDelayMs: Infinity, poolBudgetMs: 0, currentBudgetMs: RESOLVE_RETRY_BUDGET_MS, extendCurrent: false };
  }
  return {
    useCurrent: true,
    poolDelayMs: currentKnownSlow ? 0 : RESOLVE_HEDGE_MS,
    poolBudgetMs: RESOLVE_POOL_BUDGET_MS,
    currentBudgetMs: RESOLVE_RETRY_BUDGET_MS,
    extendCurrent: false,
  };
}

// 年份兼容：双方都已知且不同才排除（任一未知放行），防切到同名异年
export function yearCompatible(itemYear: any, vodYear: any): boolean {
  const a = String(itemYear ?? "").trim();
  const b = String(vodYear ?? "").trim();
  if (!a || !b || a === "0" || b === "0") return true;
  return a === b;
}

// ---- CR-20261231 第一批：播放账与搜索账分离（纯函数，ledger 不可变）----
// 根因：金鹰「能搜不能播」，搜索成功清 fails 把播放失败账一并清掉，
// 播放器 error 又不落账，坏源/坏 host 永不熔断被反复选为赢家。
// 播放账字段 playFails/playFailAt/playOkAt 与搜索账 fails 分开记：
// 搜索成功只清搜索账；播放实证失败（extractor/http/unplayable）
// 按源 api + 播放 host 双记；DNS/网络/超时/unknown 不落播放账
// （本机网络抖动不误杀好源）。熔断 >=2 次、冷却 2 分钟起指数
// 退避上限 30 分钟（Lu 拍板），到期半开、播放/验可播成功清账。
export type HealthEntry = {
  fails: number;
  // 第六批②：纯超时连击（慢不是死，不触发熔断；>=3 进观察档）
  timeoutStreak?: number;
  // 整改 H2：超时活动时刻锚（衰减/合并/准入以此判新鲜，
  // 无锚旧账 streak 不得永不衰减也不得被旧存档吞）
  lastTimeoutAt?: number;
  lastMs?: number;
  lastFailAt?: number;
  lastOkAt?: number;
  unsupportedSearch?: boolean;
  playFails?: number;
  playFailAt?: number;
  playOkAt?: number;
  // 同 attempt 双报去重标记（验可播 unplayable + Player error 同
  // attempt 只落账一次，整改 H6）；旧账无此字段兼容
  lastPlayAttemptId?: string;
  // 整改 M2：该 api 实证播放 host（api->host 映射随健康账持久化，
  // 重启后换壳同 host 仍可按 host 账硬排除；恢复出厂随账清空）
  playHost?: string;
};
// key = 源 api 原样，或 `host:<播放host>`（跨源同 host 换壳防线）
export type HealthLedger = Record<string, HealthEntry>;

export type PlayErrorKind = "extractor" | "http" | "unplayable" | "episode" | "dns" | "network" | "timeout" | "unknown";

const PLAY_LEDGER_KINDS: ReadonlySet<string> = new Set(["extractor", "http", "unplayable"]);

// Player error 分类收窄（整改 H6）：仅明确 extractor/no playable
// source 才 extractor 落账；404/410 是单集问题判 episode 不连带
// 整源/host；403/429/5xx/SSL/abort/DNS/超时/网络一律 unknown 类
// 不落账（临时/环境故障不误杀好源）。旧口径 4xx 全判 http、
// 有消息全判 extractor 会把临时故障记成坏源熔断。
export function classifyPlayErrorKind(message: unknown): PlayErrorKind {
  const msg = String(message ?? "");
  if (!msg.trim()) return "unknown";
  if (/\b(?:404|410)\b/.test(msg)) return "episode";
  if (/unknownhost|unable to resolve|enotfound|getaddrinfo/i.test(msg)) return "dns";
  if (/timed?\s?out|timeout/i.test(msg)) return "timeout";
  if (/extractor|no playable source/i.test(msg)) return "extractor";
  return "unknown";
}

// 播放 host 归一：小写 hostname（不带端口，CDN 换端口仍同 host 账）
export function playHostOf(playUrl: string | undefined | null): string {
  if (!playUrl) return "";
  try {
    return new URL(String(playUrl)).hostname.toLowerCase();
  } catch {
    return "";
  }
}
export const hostLedgerKey = (host: string): string => `host:${host.toLowerCase()}`;

const finiteNonNeg = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;

// 搜索成功只清搜索账 fails，绝不清 playFails（金鹰根因修复点）
export function recordSearchOkHealth(ledger: HealthLedger, api: string, ms: number, now: number): HealthLedger {
  if (!api) return ledger;
  const prev = ledger[api];
  return {
    ...ledger,
    [api]: {
      ...prev,
      fails: 0,
      timeoutStreak: 0,
      lastMs: finiteNonNeg(ms) > 0 ? ms : prev?.lastMs,
      lastOkAt: now,
      unsupportedSearch: false,
    },
  };
}

export function recordPlayFailureHealth(
  ledger: HealthLedger,
  opts: {
    api?: string; playUrl?: string; errorKind: PlayErrorKind | string; now: number;
    // 整改 H6：同 attempt 双报（验可播+error）只记一次
    attemptId?: string;
    // 整改 H3：单集问题（404）scope=episode 不连带整源/host 落账
    scope?: "episode" | "source";
  },
): HealthLedger {
  if (opts.scope === "episode" || String(opts.errorKind) === "episode") return ledger;
  if (!PLAY_LEDGER_KINDS.has(String(opts.errorKind))) return ledger;
  const keys: string[] = [];
  if (opts.api) keys.push(opts.api);
  const host = playHostOf(opts.playUrl);
  if (host) keys.push(hostLedgerKey(host));
  if (keys.length === 0) return ledger;
  const attemptId = typeof opts.attemptId === "string" && opts.attemptId ? opts.attemptId : "";
  if (attemptId && keys.some((k) => ledger[k]?.lastPlayAttemptId === attemptId)) return ledger;
  const next: HealthLedger = { ...ledger };
  for (const key of keys) {
    const prev = next[key];
    next[key] = {
      ...prev,
      fails: finiteNonNeg(prev?.fails),
      playFails: finiteNonNeg(prev?.playFails) + 1,
      playFailAt: opts.now,
      ...(attemptId ? { lastPlayAttemptId: attemptId } : {}),
      // M2：api 条目记实证播放 host 随账持久化（host: 条目不记）
      ...(key === opts.api && host ? { playHost: host } : {}),
    };
  }
  return next;
}

// 半开成功（验可播 playable / 真出首帧）清播放账，搜索账不动
export function recordPlayOkHealth(
  ledger: HealthLedger,
  opts: { api?: string; playUrl?: string; now: number },
): HealthLedger {
  const keys: string[] = [];
  if (opts.api) keys.push(opts.api);
  const host = playHostOf(opts.playUrl);
  if (host) keys.push(hostLedgerKey(host));
  if (keys.length === 0) return ledger;
  const next: HealthLedger = { ...ledger };
  for (const key of keys) {
    const prev = next[key];
    if (!prev) continue;
    // M2：成功实证同样学习 api->host 映射并随账持久化
    next[key] = {
      ...prev, fails: finiteNonNeg(prev?.fails), playFails: 0, playOkAt: opts.now,
      // 整改 L5：赢家实证清 timeoutStreak 回主档（host 账无 streak 不动）
      ...(key === opts.api ? { timeoutStreak: 0 } : {}),
      ...(key === opts.api && host ? { playHost: host } : {}),
    };
  }
  return next;
}

// M2：从健康账派生 api->播放host 映射（持久化载体，重启即恢复）
export function knownPlayHostsFromLedger(ledger: HealthLedger): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(ledger || {})) {
    if (key.startsWith("host:")) continue;
    const host = typeof entry?.playHost === "string" ? entry.playHost.trim().toLowerCase() : "";
    if (host) out[key] = host;
  }
  return out;
}

// 冷却：2 次=2min、3 次=4min、翻倍封顶 30min（Lu 拍板 2–30 分钟）
export function playCircuitCooldownMs(playFails: number): number {
  const n = finiteNonNeg(playFails);
  if (n < 2) return 0;
  return Math.min(30 * 60 * 1000, 2 * 60 * 1000 * Math.pow(2, n - 2));
}

function entryCircuitOpen(entry: HealthEntry | undefined, now: number): boolean {
  if (!entry) return false;
  const playFails = finiteNonNeg(entry.playFails);
  if (playFails < 2) return false;
  const at = typeof entry.playFailAt === "number" && Number.isFinite(entry.playFailAt) ? entry.playFailAt : 0;
  if (!at) return false;
  // 24h 衰减与搜索账同口径：久远失败不再熔断
  if (now - at > 24 * 3600 * 1000) return false;
  return now - at < playCircuitCooldownMs(playFails);
}

// 整改 M3 冷却口径统一唯一实现：2=熔断冷却内（指数退避
// 2–30min，entryCircuitOpen）、1=近期播放失败（playFails>=1 且
// 30min 内，含冷却已到期）、0=健康。orderInitialSources 与
// App sortByHealth 共用，禁一处固定 30min 另一处退避口径漂移。
export function playHealthTier(entry: HealthEntry | undefined, now: number): 0 | 1 | 2 {
  if (entryCircuitOpen(entry, now)) return 2;
  const pf = finiteNonNeg(entry?.playFails);
  const at = typeof entry?.playFailAt === "number" && Number.isFinite(entry.playFailAt) ? entry.playFailAt : 0;
  if (pf >= 1 && at > 0 && now - at >= 0 && now - at <= 30 * 60 * 1000) return 1;
  return 0;
}

// 整改轮3 M3：源播放健康档纳入 known playHost 账——换壳源 api
// 账干净但已知播放 host 熔断/近期失败时同档沉底（取 api/host
// 两账较高档），排序与 partitionPlayCandidates 硬排除同口径，
// 不再凭陈旧快 lastMs 排进首波。knownPlayHosts 缺省从账内
// playHost 派生，调用方内存新学映射显式传入优先。
export function playHealthTierForSource(
  ledger: HealthLedger,
  api: string,
  now: number,
  knownPlayHosts?: Record<string, string>,
): 0 | 1 | 2 {
  const apiTier = playHealthTier(ledger?.[api], now);
  const host = String(
    (knownPlayHosts && knownPlayHosts[api]) || ledger?.[api]?.playHost || "",
  ).trim().toLowerCase();
  if (!host) return apiTier;
  const hostTier = playHealthTier(ledger?.[hostLedgerKey(host)], now);
  return (Math.max(apiTier, hostTier) as 0 | 1 | 2);
}

// 任一账（源 api 或播放 host）熔断即开
export function isPlayCircuitOpen(
  ledger: HealthLedger,
  opts: { api?: string; playUrl?: string; now: number },
): boolean {
  if (opts.api && entryCircuitOpen(ledger[opts.api], opts.now)) return true;
  const host = playHostOf(opts.playUrl);
  if (host && entryCircuitOpen(ledger[hostLedgerKey(host)], opts.now)) return true;
  return false;
}

export type PlayCandidateSource = { id: string; api: string; isAdult?: boolean; [k: string]: unknown };

// 搜索熔断（与 App isCircuitOpen 同口径唯一公式）：连续失败
// >=2 且在冷却内（2min 起指数退避封顶 30min），24h 衰减清账。
export function isSearchCircuitOpen(ledger: HealthLedger, api: string, now: number): boolean {
  const entry = ledger?.[api];
  const fails = finiteNonNeg(entry?.fails);
  if (fails < 2) return false;
  const at = typeof entry?.lastFailAt === "number" && Number.isFinite(entry.lastFailAt) ? entry.lastFailAt : 0;
  if (!at || now - at > 24 * 3600 * 1000) return false;
  return now - at < playCircuitCooldownMs(fails);
}

// 不支持搜索标定（24h 衰减与 App healthDecayed 同口径）：标定
// 只限搜索域，非搜索成功（首页/分类/详情）不得清除此标。
export function isUnsupportedSearch(ledger: HealthLedger, api: string, now: number): boolean {
  const entry = ledger?.[api];
  if (!entry?.unsupportedSearch) return false;
  const at = typeof entry.lastFailAt === "number" && Number.isFinite(entry.lastFailAt) ? entry.lastFailAt : 0;
  return !(at > 0 && now - at > 24 * 3600 * 1000);
}

// 候选分区：自动硬排除播放熔断（>=2，api/host 双账）、搜索
// 熔断（fails>=2 冷却内）、不支持搜索与成人源（excludeAdult
// 缺省 true，调用方按成人过滤开关显式传参）；有可用候选时
// 熔断源绝不进池。单次失败的会话集合不再整进程排除（整改
// H3），session 集合仅作同轮已试标记不得单独拦候选。manual
// 不拦（用户显式意图优先，失败继续记账）；全排除时半开恰
// 1 个且只放熔断类（失败最早者），不支持搜索/成人永不半开
// ——全为不支持/成人时 ordered 为空落无候选，不发注定失败
// 的搜索。保序，不重排健康序。
export type PlayCandidateSkipReason =
  | "play-circuit-api" | "play-circuit-host" | "search-circuit"
  | "unsupported-search" | "adult-source";
const HALF_OPEN_REASONS: ReadonlySet<PlayCandidateSkipReason> = new Set([
  "play-circuit-api", "play-circuit-host", "search-circuit",
]);
export function partitionPlayCandidates<T extends PlayCandidateSource>(
  sources: T[],
  ledger: HealthLedger,
  opts: {
    now: number;
    manual?: boolean;
    sessionFailedApis?: Iterable<string>;
    sessionFailedHosts?: Iterable<string>;
    // 第三批 B3-01：已知播放 host（api->host，历史实证学习）；
    // 换壳源 api 不同但播放 host 同坏 host 时按 host 账硬排除
    knownPlayHosts?: Record<string, string>;
    // 成人过滤开（adultFilter/hideAdultSource）时 true；用户关
    // 过滤显式传 false 才放成人源进池
    excludeAdult?: boolean;
  },
): { ordered: T[]; skipped: T[]; skippedReasons: Array<{ id: string; reason: PlayCandidateSkipReason }> } {
  if (opts.manual) return { ordered: [...sources], skipped: [], skippedReasons: [] };
  // 整改 H3：session 集合不单独排除（只认 >=2 熔断账）
  void opts.sessionFailedApis;
  void opts.sessionFailedHosts;
  // M2：调用方内存映射与账内持久化映射合并（内存新学优先）
  const knownHosts = { ...knownPlayHostsFromLedger(ledger), ...(opts.knownPlayHosts || {}) };
  const skipReason = (src: T): PlayCandidateSkipReason | null => {
    // 成人/不支持优先判定：同源兼熔断时也不得半开
    if (opts.excludeAdult !== false && src.isAdult) return "adult-source";
    if (isUnsupportedSearch(ledger, src.api, opts.now)) return "unsupported-search";
    if (entryCircuitOpen(ledger[src.api], opts.now)) return "play-circuit-api";
    const host = String(knownHosts[src.api] || "").toLowerCase();
    if (host && entryCircuitOpen(ledger[hostLedgerKey(host)], opts.now)) return "play-circuit-host";
    if (isSearchCircuitOpen(ledger, src.api, opts.now)) return "search-circuit";
    return null;
  };
  const ordered = sources.filter((s) => !skipReason(s));
  const skipped = sources.filter((s) => !!skipReason(s));
  const reasonsOf = (list: T[]) => list.map((s) => ({ id: s.id, reason: skipReason(s) as PlayCandidateSkipReason }));
  if (ordered.length === 0 && skipped.length > 0) {
    const eligible = skipped.filter((s) => HALF_OPEN_REASONS.has(skipReason(s) as PlayCandidateSkipReason));
    if (eligible.length > 0) {
      const failAt = (src: T): number => {
        const host = String(knownHosts[src.api] || "").toLowerCase();
        const ats = [
          ledger[src.api]?.playFailAt, ledger[src.api]?.lastFailAt,
          host ? ledger[hostLedgerKey(host)]?.playFailAt : undefined,
        ].filter((at): at is number => typeof at === "number" && Number.isFinite(at) && at > 0);
        return ats.length ? Math.min(...ats) : 0;
      };
      const halfOpen = [...eligible].sort((a, b) => failAt(a) - failAt(b))[0];
      const rest = skipped.filter((s) => s !== halfOpen);
      return { ordered: [halfOpen], skipped: rest, skippedReasons: reasonsOf(rest) };
    }
  }
  return { ordered, skipped, skippedReasons: reasonsOf(skipped) };
}

// ---- 第三批 B3-02 初始源健康排序：播放熔断沉底、近期播放失败
// (playFails>=1 且 30min 内)次沉底、其余 lastMs 升序；isDefault
// 只作同档同速 tiebreak，不得压过健康档（不再固定先选默认源）。
// 整改轮2：搜索熔断/不支持搜索同沉底档——陈旧 lastMs 快不得把
// 已熔断/不支持源排进首波竞速，胜出清账后又进换源/搜索池。
// 无 lastMs 视为未知慢（1500 口径同 sortByHealth）；全无账保原序。
export function orderInitialSources<T extends PlayCandidateSource & { isDefault?: boolean }>(
  sources: T[],
  ledger: HealthLedger,
  now: number,
  knownPlayHosts?: Record<string, string>,
): T[] {
  const list = Array.isArray(sources) ? sources : [];
  // 轮3 M3：播放档含 known playHost 熔断/近期失败（换壳同 host 沉底）
  const tier = (src: T): number =>
    isSearchCircuitOpen(ledger, src.api, now) || isUnsupportedSearch(ledger, src.api, now)
      ? 2
      : playHealthTierForSource(ledger, src.api, now, knownPlayHosts);
  const msOf = (src: T): number | null => {
    const ms = ledger?.[src.api]?.lastMs;
    return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : null;
  };
  return list
    .map((src, idx) => ({ src, idx }))
    .sort((a, b) => {
      const ta = tier(a.src); const tb = tier(b.src);
      if (ta !== tb) return ta - tb;
      const ma = msOf(a.src); const mb = msOf(b.src);
      if (ma !== null && mb !== null && ma !== mb) return ma - mb;
      if (ma !== null && mb === null) return -1;
      if (ma === null && mb !== null) return 1;
      if (ma !== null && mb !== null && ma === mb) {
        const da = a.src.isDefault ? 1 : 0; const db = b.src.isDefault ? 1 : 0;
        if (da !== db) return db - da;
      }
      return a.idx - b.idx;
    })
    .map(({ src }) => src);
}

// ---- 第三批 B3-03/04 自动换源判定（gate 判定行日志数据源）：
// 超时到点必 switch；无候选/attempts 达上限 fail 落失败页记原因；
// 直播/用户暂停/抽屉/锁屏 none 不误切；未到点 wait。error 原因
// 不等阈值（elapsed 不参与），其余守卫同口径。
export function autoSwitchDecision(opts: {
  reason: "first-frame-timeout" | "buffering" | "error";
  elapsedMs: number; thresholdMs: number;
  frameSeen: boolean; buffering: boolean; isLive: boolean;
  userPaused: boolean; sheetOpen: boolean; locked: boolean;
  error: boolean; attempts: number; maxAttempts: number;
  candidateCount: number;
}): { action: "switch" | "wait" | "fail" | "none"; logReason: string } {
  const base = `gate reason=${opts.reason} elapsed=${Math.round(opts.elapsedMs || 0)} threshold=${Math.round(opts.thresholdMs || 0)} attempts=${opts.attempts}/${opts.maxAttempts} candidates=${opts.candidateCount}`;
  if (opts.isLive) return { action: "none", logReason: `${base} decision=none live` };
  if (opts.userPaused) return { action: "none", logReason: `${base} decision=none user-paused` };
  if (opts.sheetOpen) return { action: "none", logReason: `${base} decision=none sheet-open` };
  if (opts.locked) return { action: "none", logReason: `${base} decision=none locked` };
  const due = opts.reason === "error" || opts.error
    || (typeof opts.elapsedMs === "number" && typeof opts.thresholdMs === "number"
      && opts.thresholdMs > 0 && opts.elapsedMs >= opts.thresholdMs);
  if (!due) return { action: "wait", logReason: `${base} decision=wait not-due` };
  if (!(opts.candidateCount > 0)) return { action: "fail", logReason: `${base} decision=fail no-candidate` };
  if (opts.attempts >= opts.maxAttempts) return { action: "fail", logReason: `${base} decision=fail attempts-exhausted` };
  return { action: "switch", logReason: `${base} decision=switch due` };
}

// ---- 第三批 B3-06 播放阶段：首帧前只转圈不显正在播放控件；
// error 优先 failed；首帧后 buffering 显控件+转圈，playing 显控件
export function playbackPhase(opts: {
  frameSeen: boolean; error: boolean; buffering: boolean; playing: boolean;
}): { phase: "loading" | "playing" | "buffering" | "failed"; showPlayingControls: boolean; showSpinner: boolean } {
  if (opts.error) return { phase: "failed", showPlayingControls: false, showSpinner: false };
  if (!opts.frameSeen) return { phase: "loading", showPlayingControls: false, showSpinner: true };
  if (opts.buffering) return { phase: "buffering", showPlayingControls: true, showSpinner: true };
  return { phase: "playing", showPlayingControls: true, showSpinner: false };
}

// ---- 第三批 B3-08 源名转圈只绑切换状态，纯缓冲不转
export function sourceSpinnerVisible(opts: {
  switching: boolean; buffering: boolean;
  // 第六批④：phase 单一事实源——fetch（初始取址）不转、switch
  // 转（超 8 秒仍转，无定时器假停）、idle 不转；缓冲永不驱动。
  // 未传 phase 维持旧口径 switching 判定。
  phase?: "fetch" | "switch" | "idle";
  elapsedMs?: number;
}): boolean {
  void opts.buffering;
  void opts.elapsedMs;
  if (opts.phase !== undefined) return opts.phase === "switch" && !!opts.switching;
  return !!opts.switching;
}

// ---- 第三批 B3-12 系统打断前台恢复：打断前在播且非用户暂停/
// 非 error 时自动续播，按钮显暂停（与实际一致）；直播同口径续播
export function foregroundResumeDecision(opts: {
  wasPlaying: boolean; userPaused: boolean; error: boolean; isLive: boolean;
  // 整改 L7：回前台时已播完（ended）不得续播，按钮回播放态
  ended?: boolean;
}): { resume: boolean; showPause: boolean } {
  void opts.isLive;
  const resume = !!opts.wasPlaying && !opts.userPaused && !opts.error && !opts.ended;
  return { resume, showPause: resume };
}

// 赢家落定前复核：只认源/host >=2 熔断（跨源同 host 也拦）；
// 单次失败会话集不单独排除（整改 H3）；manual 不拦。
export function isWinnerPlayExcluded(
  ledger: HealthLedger,
  opts: {
    api?: string;
    playUrl?: string;
    now: number;
    manual?: boolean;
    sessionFailedApis?: Iterable<string>;
    sessionFailedHosts?: Iterable<string>;
  },
): boolean {
  if (opts.manual) return false;
  void opts.sessionFailedApis;
  void opts.sessionFailedHosts;
  return isPlayCircuitOpen(ledger, opts);
}

// ---- 门控（CR-20261231）：partial 不延期，slow 硬上限 +2s ----
// 证据迟到不拖用户：探活在途（partial）到点即切，池竞速本身收集
// 证据；已有 streamMs>=4000 实证全慢（slow-confirmed）短延期
// 2000ms 给当前源得救机会；fast/无证据立即切。
export function gateDecision(opts: { gateStreamMs: number | null; anyProbing: boolean }): {
  action: "switch" | "defer";
  maxDeferMs: number;
} {
  if (opts.anyProbing) return { action: "switch", maxDeferMs: 0 };
  if (opts.gateStreamMs !== null && opts.gateStreamMs >= 4000) {
    return { action: "defer", maxDeferMs: 2000 };
  }
  return { action: "switch", maxDeferMs: 0 };
}

// ---- seek 决策（Lu 拍板立即执行）：缓冲期立即落位并重置换源计时；
// 健康播放（非缓冲且已出首帧）seek 照常落位但不重置、不烧重置
// 额度（整改轮2 Low1）；拖动中只更新 scrub 显示、松手落位一次
// 记一条日志；直播/error 拒绝
export function seekDecision(opts: {
  buffering: boolean;
  hasFrame: boolean;
  isLive: boolean;
  error: boolean;
  scrubbing: boolean;
  // 整改 M6：seek 重置换源计时封顶——已重置 >=2 次或持续缓冲
  // >=30s 后 seek 照常落位但不再重置（防无限 seek 永不换源）
  autoSwitchResets?: number;
  bufferingElapsedMs?: number;
}): { action: "apply-now" | "apply-on-release" | "reject"; resetAutoSwitchTimer: boolean; logOnce: boolean } {
  if (opts.isLive || opts.error) return { action: "reject", resetAutoSwitchTimer: false, logOnce: false };
  const resets = finiteNonNeg(opts.autoSwitchResets);
  const elapsed = finiteNonNeg(opts.bufferingElapsedMs);
  // 仅缓冲中或未出首帧的 seek 才需要给换源计时续命；健康播放
  // seek 不烧额度，后续真缓冲 seek 仍有重置机会
  const needsReset = opts.buffering || !opts.hasFrame;
  const resetAutoSwitchTimer = needsReset && resets < 2 && elapsed < 30000;
  if (opts.scrubbing) return { action: "apply-on-release", resetAutoSwitchTimer, logOnce: true };
  return { action: "apply-now", resetAutoSwitchTimer, logOnce: true };
}

// ---- 位置意图（单一事实源）：首次打开 >5s 门槛保留（防片头误跳），
// 换源无条件保留（含 <=5s）；按 attempt 代次应用恰一次，同秒数新
// attempt 照常应用（去掉旧数值比较门槛）；钳 [0,duration]
export function positionToApply(opts: {
  origin: "first-open" | "switch";
  seconds: number;
  attemptKey: string;
  appliedAttemptKey: string;
  duration?: number;
}): number | null {
  if (typeof opts.seconds !== "number" || !Number.isFinite(opts.seconds) || opts.seconds < 0) return null;
  if (opts.attemptKey && opts.attemptKey === opts.appliedAttemptKey) return null;
  if (opts.origin === "first-open" && opts.seconds <= 5) return null;
  // switch 0 秒照常应用（整改 Low：显式回起点不跳过）
  const dur = opts.duration;
  if (typeof dur === "number" && Number.isFinite(dur) && dur > 0) {
    return Math.min(opts.seconds, dur);
  }
  return opts.seconds;
}

// error/换源前冻结位置意图：error 后 player.currentTime 可能被重置
// 为 0，不得污染已冻结意图；正常播放取各来源最大值
export function freezePositionIntent(opts: {
  intentSeconds: number;
  playerSeconds: number;
  stateSeconds: number;
  error: boolean;
  // 整改 H7：显式 seek 意图不取 max（后退 seek 不被旧位置覆盖）
  intentExplicit?: boolean;
}): number {
  const intent = finiteNonNeg(opts.intentSeconds);
  if (opts.error || opts.intentExplicit) return intent;
  return Math.max(intent, finiteNonNeg(opts.playerSeconds), finiteNonNeg(opts.stateSeconds));
}

// ---- 整改轮1（2026-12-31 Reviewer H1/H2/H4/M3/Low）----

// H4 unknown fallback 宽限：验可播 unknown 的 fallback 不等满池
// 8s——宽限 1.5s 内等验过赢家，宽限到即落 fallback；无在途候选
// 立即落。健康源不被 unknown 拖满池预算。
export const FALLBACK_UNKNOWN_GRACE_MS = 1500;
export function fallbackSettleDecision(opts: {
  fallbackAt: number;
  now: number;
  pendingCount: number;
  // 第六批①C 自适应宽限：viablePendingCount=0 立即落定不等
  // 宽限（哪怕 pendingCount>0）；>0 等宽限封顶 1500；未传
  // 维持旧口径（pendingCount 判定）
  viablePendingCount?: number;
}): { action: "settle" | "wait"; waitMs: number } {
  if (opts.viablePendingCount !== undefined && !(opts.viablePendingCount > 0)) {
    return { action: "settle", waitMs: 0 };
  }
  if (!(opts.pendingCount > 0)) return { action: "settle", waitMs: 0 };
  const elapsed = opts.now - opts.fallbackAt;
  if (elapsed >= FALLBACK_UNKNOWN_GRACE_MS) return { action: "settle", waitMs: 0 };
  return { action: "wait", waitMs: Math.max(1, FALLBACK_UNKNOWN_GRACE_MS - Math.max(0, elapsed)) };
}

export type PlayableFallback<T = unknown> = {
  winner: T;
  via: string;
  api?: string;
  playUrl?: string;
};
// H1 fallback 落定复核：落定时逐个复核熔断（同 host 后来
// unplayable 落账 >=2 也拦），全排除返回 null 不得落坏源冒充
// 成功；manual 不拦。App 三处 fallback settle 全走此复核。
// 整改轮2 Low2：非 manual 时 playUrl 必须调用方显式传参（目标
// 集地址），未传/空不得猜 winner 首集/videoUrl 做 host 排除判定
// ——猜错集会把熔断 host 放行或误杀健康 host；无 playUrl 候选
// 不可落定跳过。Low3：半开旁路（全排除仍落唯一候选让播放器
// 实证）仅限 fallbacks 恰 1 个且 pendingCount 显式为 0（无在途
// 可等）；有在途/未传（在途未知）不旁路，2 个候选全排除即使
// 无在途也不落坏源。健康候选照常落定不受在途限制。半开旁路
// 另须 playUrl 在 winner 集表/videoUrl 内得到身份 corroborate
// （App 真实 fallback 的 playUrl 恒为目标集表项）；playUrl 与
// 集表不一致的熔断候选只排除不旁路（Low2 首集健康、目标集
// 熔断 host 仍排除，与 Low3 唯一候选半开调和）。
export function pickPlayableFallback<T>(
  fallbacks: Array<PlayableFallback<T>>,
  ledger: HealthLedger,
  opts: { now: number; manual?: boolean; pendingCount?: number },
): PlayableFallback<T> | null {
  const list = (fallbacks || []).filter(Boolean);
  if (opts.manual) return list[0] ?? null;
  const eligible = list.filter(
    (fb) => typeof fb.playUrl === "string" && fb.playUrl.trim().length > 0,
  );
  for (const fb of eligible) {
    const winner = fb.winner as { cmsSourceApi?: string } | undefined;
    const api = fb.api ?? winner?.cmsSourceApi;
    if (!isWinnerPlayExcluded(ledger, { api, playUrl: fb.playUrl, now: opts.now })) return fb;
  }
  if (list.length === 1 && eligible.length === 1 && opts.pendingCount === 0) {
    const fb = eligible[0];
    const winner = fb.winner as { episodeUrls?: string[]; videoUrl?: string } | undefined;
    const corroborated = (Array.isArray(winner?.episodeUrls) && winner.episodeUrls.includes(fb.playUrl as string))
      || winner?.videoUrl === fb.playUrl;
    if (corroborated) return fb;
  }
  return null;
}

// H2 直开规划：详情缓存集表/骨架选集等 CMS 直开一律 resolve
// （当前源腿验可播+熔断复核+池兜底），不绕过熔断/验可播；
// 仅 manual（手动选源）/live（直播）直开不拦。
export function planDirectOpen(opts: {
  api?: string;
  playUrl?: string;
  ledger: HealthLedger;
  now: number;
  manual?: boolean;
  isLive?: boolean;
}): { action: "open" | "resolve"; reason: string } {
  if (opts.manual) return { action: "open", reason: "manual" };
  if (opts.isLive) return { action: "open", reason: "live" };
  const circuit = isPlayCircuitOpen(opts.ledger || {}, opts);
  return { action: "resolve", reason: circuit ? "circuit-open-verify" : "verify-playable" };
}

const HEALTH_DECAY_MS = 24 * 3600 * 1000;
const HOST_LEDGER_CAP = 200;
const entryActivityAt = (e: HealthEntry | undefined): number => {
  if (!e) return 0;
  return Math.max(
    finiteNonNeg(e.lastFailAt), finiteNonNeg(e.lastOkAt),
    finiteNonNeg(e.playFailAt), finiteNonNeg(e.playOkAt),
    finiteNonNeg(e.lastTimeoutAt),
  );
};
// M3 健康账衰减/有界：24h 前搜索/播放旧账清零、空账条目删除、
// host 键封顶 200（按活动时间新近保留），源 api 账不误删。
export function pruneHealthLedger(ledger: HealthLedger, now: number): HealthLedger {
  const out: HealthLedger = {};
  for (const [key, entry] of Object.entries(ledger || {})) {
    if (!entry || typeof entry !== "object") continue;
    const next: HealthEntry = { ...entry, fails: finiteNonNeg(entry.fails) };
    if (next.lastFailAt && now - next.lastFailAt > HEALTH_DECAY_MS) {
      next.fails = 0;
      next.unsupportedSearch = false;
    }
    // 整改 H2：timeoutStreak 以 lastTimeoutAt 为锚衰减——锚
    // 24h 内保留（旧 lastOkAt 不误清致永不累积），锚过期或
    // 无锚旧账清 streak（不永不衰减占观察档）
    if (finiteNonNeg(next.timeoutStreak) > 0) {
      const anchor = finiteNonNeg(next.lastTimeoutAt);
      if (!anchor || now - anchor > HEALTH_DECAY_MS) next.timeoutStreak = 0;
    }
    if (next.playFailAt && now - next.playFailAt > HEALTH_DECAY_MS) {
      next.playFails = 0;
    }
    const recentOk = [next.lastOkAt, next.playOkAt].some(
      (t) => typeof t === "number" && Number.isFinite(t) && t > 0 && now - t <= HEALTH_DECAY_MS,
    );
    const empty = finiteNonNeg(next.fails) === 0
      && finiteNonNeg(next.timeoutStreak) === 0
      && finiteNonNeg(next.playFails) === 0
      && !next.playHost
      && !next.unsupportedSearch
      && !recentOk
      && !(typeof next.lastMs === "number" && Number.isFinite(next.lastMs) && next.lastMs > 0);
    if (empty) continue;
    out[key] = next;
  }
  const hostKeys = Object.keys(out).filter((k) => k.startsWith("host:"));
  if (hostKeys.length > HOST_LEDGER_CAP) {
    hostKeys
      .sort((a, b) => entryActivityAt(out[b]) - entryActivityAt(out[a]))
      .slice(HOST_LEDGER_CAP)
      .forEach((k) => { delete out[k]; });
  }
  return out;
}

// M3 水合合并 + 整改轮2 M1 字段级合并：同键不得整条取新——
// 搜索账组与播放账组各按本组活动时刻（搜索=max(lastFailAt,
// lastOkAt)，播放=max(playFailAt,playOkAt)）取较新一侧；某组无
// 活动时刻（水合前新账只有另一组）不得覆盖另一侧该组。存档
// playFails=2 熔断 + 水合前搜索成功新账 => 熔断保留、搜索取新；
// 反向同理。异键并集不丢。
const SEARCH_HEALTH_FIELDS = ["fails", "timeoutStreak", "lastTimeoutAt", "lastMs", "lastFailAt", "lastOkAt", "unsupportedSearch"] as const;
const PLAY_HEALTH_FIELDS = ["playFails", "playFailAt", "playOkAt", "lastPlayAttemptId", "playHost"] as const;
type HealthField = (typeof SEARCH_HEALTH_FIELDS)[number] | (typeof PLAY_HEALTH_FIELDS)[number];

function mergeHealthEntry(stored: HealthEntry, inMemory: HealthEntry): HealthEntry {
  const out: HealthEntry = { ...stored, ...inMemory, fails: finiteNonNeg(inMemory.fails ?? stored.fails) };
  const groups: Array<{ fields: readonly HealthField[]; activity: (e: HealthEntry) => number }> = [
    {
      fields: SEARCH_HEALTH_FIELDS,
      activity: (e) => Math.max(
        finiteNonNeg(e.lastFailAt), finiteNonNeg(e.lastOkAt), finiteNonNeg(e.lastTimeoutAt),
      ),
    },
    {
      fields: PLAY_HEALTH_FIELDS,
      activity: (e) => Math.max(finiteNonNeg(e.playFailAt), finiteNonNeg(e.playOkAt)),
    },
  ];
  for (const { fields, activity } of groups) {
    const storedAt = activity(stored);
    const memoryAt = activity(inMemory);
    let winner: HealthEntry;
    if (storedAt > 0 || memoryAt > 0) {
      // 有活动时刻的一组胜出；同刻内存优先（水合前新账不被覆盖）
      winner = memoryAt >= storedAt ? inMemory : stored;
    } else {
      // 两组都无活动时刻：取带本组字段的一侧，都带则内存优先
      const storedHas = fields.some((f) => stored[f] !== undefined);
      winner = storedHas && !fields.some((f) => inMemory[f] !== undefined) ? stored : inMemory;
    }
    for (const f of fields) {
      if (winner[f] === undefined) delete out[f];
      else (out as Record<string, unknown>)[f] = winner[f];
    }
  }
  out.fails = finiteNonNeg(out.fails);
  return out;
}

export function mergeHealthLedgers(stored: HealthLedger, inMemory: HealthLedger): HealthLedger {
  const out: HealthLedger = { ...(stored || {}) };
  for (const [key, entry] of Object.entries(inMemory || {})) {
    const prev = out[key];
    out[key] = prev && typeof prev === "object" && entry && typeof entry === "object"
      ? mergeHealthEntry(prev, entry)
      : entry;
  }
  return out;
}

// Low 恢复出厂：清熔断账+会话集（App handleFactoryReset 接入并
// 落盘空账，旧熔断不跨恢复出厂残留）。
export function factoryResetHealthState(): {
  ledger: HealthLedger;
  sessionFailedApis: string[];
  sessionFailedHosts: string[];
} {
  return { ledger: {}, sessionFailedApis: [], sessionFailedHosts: [] };
}

// 前台状态分发注册表：App 唯一 AppState 监听分发，Player 注册
// 续播处理器（避免多监听互相覆盖/重复补锁）
type ForegroundStateHandler = (state: string) => void;
let foregroundStateHandler: ForegroundStateHandler | null = null;
export function registerForegroundStateHandler(handler: ForegroundStateHandler): () => void {
  foregroundStateHandler = handler;
  return () => { if (foregroundStateHandler === handler) foregroundStateHandler = null; };
}
export function dispatchForegroundState(state: string): void {
  try { foregroundStateHandler?.(state); } catch { /* 忽略 */ }
}

// ---- 第六批播放链路（2027-01-02，Lu 参数不动）----
// worker 8→4/下一波 1500/池代理对冲 2000/观察腿帽 2500/
// timeoutStreak>=3 观察档。switchPool.ts 不在允许清单，新常量
// 落此处，App 改从此处取。
export const POOL_WORKERS = 4;
export const POOL_NEXT_WAVE_MS = 1500;
export const POOL_PROXY_HEDGE_MS = 2000;
export const OBSERVE_LIST_CAP_MS = 2500;
export const TIMEOUT_STREAK_OBSERVE = 3;

// ①B 当前源腿并行化：有集表地址验可播与详情刷新并行，
// playable 先落定不等详情；无集表串行不回归。
export function planCurrentLeg(opts: { hasEpisodeUrl: boolean }): {
  mode: "parallel" | "serial"; verifyNow: boolean; waitDetail: boolean;
} {
  return opts.hasEpisodeUrl
    ? { mode: "parallel", verifyNow: true, waitDetail: false }
    : { mode: "serial", verifyNow: false, waitDetail: true };
}
export function parallelVerifyDecision(opts: {
  verdict: "playable" | "unknown" | "unplayable";
  addressChanged: boolean; generation: number; currentGeneration: number;
}): { action: "settle" | "discard-stale" | "fallback" | "wait-detail" } {
  if (opts.generation !== opts.currentGeneration || opts.addressChanged) {
    return { action: "discard-stale" };
  }
  if (opts.verdict === "playable") return { action: "settle" };
  if (opts.verdict === "unplayable") return { action: "fallback" };
  return { action: "wait-detail" };
}

// ①C viable 在途：lastOkAt 30 分钟内且非搜索/播放熔断、
// 非不支持搜索。恰 30 分钟算 viable。
export function hasViablePending(
  ledger: HealthLedger, apis: string[], now: number,
  opts?: { evidenceSettleApis?: string[] },
): boolean {
  // 整改 M3：探活证据赢家在途即 viable（落定不重验），
  // lastOkAt 陈旧也不得让 fallback 抢跑落定
  const evidenceApis = new Set(opts?.evidenceSettleApis || []);
  return (apis || []).some((api) => {
    if (evidenceApis.has(api)) return true;
    const e = ledger?.[api];
    if (!e || typeof e.lastOkAt !== "number" || !Number.isFinite(e.lastOkAt)) return false;
    if (now - e.lastOkAt < 0 || now - e.lastOkAt > 30 * 60 * 1000) return false;
    if (isSearchCircuitOpen(ledger, api, now)) return false;
    if (isUnsupportedSearch(ledger, api, now)) return false;
    if (entryCircuitOpen(e, now)) return false;
    return true;
  });
}

// ①D 池 list 超时回落 videolist：仅健康序前 4 名（0 基
// rank<4）、list 超时、池剩余>=2500；预算=max(1000,剩余-1500)
export function poolVideolistFallbackDecision(opts: {
  rank: number; poolRemainMs: number; listOutcome: string;
}): { fallback: boolean; budgetMs: number; reason: string } {
  if (opts.listOutcome !== "timeout") return { fallback: false, budgetMs: 0, reason: "not-timeout" };
  if (!(opts.rank >= 0 && opts.rank < 4)) return { fallback: false, budgetMs: 0, reason: "rank" };
  if (!(opts.poolRemainMs >= 2500)) return { fallback: false, budgetMs: 0, reason: "pool-remain" };
  return { fallback: true, budgetMs: Math.max(1000, opts.poolRemainMs - 1500), reason: "list-timeout" };
}

// ② 超时账：纯超时只记 slow（lastMs 抬至预算）+timeoutStreak+1，
// fails/lastFailAt 不动、不触发熔断、不清不支持标定。
export function recordSearchTimeoutHealth(
  ledger: HealthLedger, api: string, ms: number, now: number,
): HealthLedger {
  if (!api) return ledger;
  const prev = ledger[api];
  const sample = finiteNonNeg(ms);
  // 整改 H2：写活动时刻锚；旧 streak 锚已过期（>24h）不跨
  // 衰减期累积，从 1 重新计
  const prevAnchor = finiteNonNeg(prev?.lastTimeoutAt);
  const prevStreak = prevAnchor && now - prevAnchor <= HEALTH_DECAY_MS
    ? finiteNonNeg(prev?.timeoutStreak) : 0;
  return {
    ...ledger,
    [api]: {
      ...prev,
      fails: finiteNonNeg(prev?.fails),
      timeoutStreak: prevStreak + 1,
      lastTimeoutAt: now,
      lastMs: sample > 0 ? Math.max(finiteNonNeg(prev?.lastMs), sample) : prev?.lastMs,
    },
  };
}
// 整改 H2：在途源未达自身预算不算超时（搜索/豆瓣封顶时刚
// 启动的源不得记 streak），达预算才记实测耗时
export function inFlightTimeoutSlowMs(startedAt: number, now: number, budgetMs: number): number {
  const elapsed = now - startedAt;
  if (!(elapsed >= budgetMs) || !(budgetMs > 0)) return 0;
  return elapsed;
}
// 整改 M1：有主档时首波只跑主档（观察档补满首波会挤占
// 连接陪跑，改下一波节拍启动）；无主档首波照常 POOL_WORKERS。
// 本函数只算首波 worker 数，候选边界见 poolFirstWaveIndexLimit
// （整改轮2 Medium-1：两数同用致主档>4 后排主档闲等下一波）
export function poolFirstWaveCount(opts: { mainCount: number; candidateCount: number }): number {
  const total = Math.max(0, Math.floor(opts.candidateCount) || 0);
  if (total === 0) return 0;
  const main = Math.max(0, Math.floor(opts.mainCount) || 0);
  if (main > 0) return Math.min(POOL_WORKERS, main, total);
  return Math.min(POOL_WORKERS, total);
}
// 整改轮2 Medium-1：首波 worker 的候选 indexLimit 与 worker
// 数分离——有主档时边界=主档末（worker 空闲立即补位后排
// 主档，观察档仍在边界外等下一波）；无主档边界=首波 worker
// 数（观察档后排仍下一波）。mainCount 超截断/脏值同口径钳制
export function poolFirstWaveIndexLimit(opts: { mainCount: number; candidateCount: number }): number {
  const total = Math.max(0, Math.floor(opts.candidateCount) || 0);
  if (total === 0) return 0;
  const main = Math.max(0, Math.floor(opts.mainCount) || 0);
  if (main > 0) return Math.min(main, total);
  return Math.min(POOL_WORKERS, total);
}
// 硬失败（HTTP 4xx/5xx 非代理、非 JSON、连接拒绝）fails+1
// 熔断口径不变；unsupported 标定同旧口径。
export function recordSearchHardFailHealth(
  ledger: HealthLedger, api: string, opts: { now: number; unsupported?: boolean },
): HealthLedger {
  if (!api) return ledger;
  const prev = ledger[api];
  return {
    ...ledger,
    [api]: {
      ...prev,
      fails: finiteNonNeg(prev?.fails) + 1,
      lastFailAt: opts.now,
      ...(opts.unsupported ? { unsupportedSearch: true } : {}),
    },
  };
}

// ② 准入分级：主档=非熔断/非不支持/非成人/streak<3；观察档=
// streak>=3 或搜索熔断中，只在主档<4 时补入 observe，主档>=4
// 进 deferred（reason=observe-tier）；播放熔断 api/host、
// 不支持、成人硬排除不被观察档绕过；全观察且全搜索熔断半开
// 恰 1；全排除半开恰 1 只放熔断类。reasons 覆盖
// excluded+deferred 全量带源名（不带 api）。
export type PoolAdmissionReason =
  | "search-circuit" | "unsupported-search" | "play-circuit-api"
  | "play-circuit-host" | "adult" | "observe-tier";
export function partitionPoolAdmission<T extends PlayCandidateSource & { name?: string }>(
  sources: T[],
  ledger: HealthLedger,
  opts: {
    now: number; excludeAdult?: boolean;
    knownPlayHosts?: Record<string, string>; manual?: boolean;
  },
): {
  main: T[]; observe: T[]; deferred: T[]; excluded: T[];
  halfOpen: T | null;
  reasons: Array<{ id: string; name: string; reason: PoolAdmissionReason }>;
} {
  const list = Array.isArray(sources) ? sources : [];
  if (opts.manual) {
    return { main: [...list], observe: [], deferred: [], excluded: [], halfOpen: null, reasons: [] };
  }
  const knownHosts = { ...knownPlayHostsFromLedger(ledger), ...(opts.knownPlayHosts || {}) };
  const hardReason = (src: T): PoolAdmissionReason | null => {
    if (opts.excludeAdult !== false && src.isAdult) return "adult";
    if (isUnsupportedSearch(ledger, src.api, opts.now)) return "unsupported-search";
    if (entryCircuitOpen(ledger[src.api], opts.now)) return "play-circuit-api";
    const host = String(knownHosts[src.api] || "").toLowerCase();
    if (host && entryCircuitOpen(ledger[hostLedgerKey(host)], opts.now)) return "play-circuit-host";
    return null;
  };
  // 观察档：streak>=3（锚新鲜）或搜索熔断冷却内——探活式
  // 准入 list 腿帽 2500，成功清账回主档；不硬排除保池深。
  // 整改 M1：冷却过期即回主档半开实证，不再 30 分钟观察
  // 致全池塌到半开 1；整改 H2：streak 锚过期/无锚不占观察
  const searchFailObserve = (src: T): boolean =>
    isSearchCircuitOpen(ledger, src.api, opts.now);
  const streakObserve = (src: T): boolean => {
    const e = ledger[src.api];
    if (finiteNonNeg(e?.timeoutStreak) < TIMEOUT_STREAK_OBSERVE) return false;
    const anchor = finiteNonNeg(e?.lastTimeoutAt);
    return anchor > 0 && opts.now - anchor <= HEALTH_DECAY_MS;
  };
  const isObserveTier = (src: T): boolean =>
    streakObserve(src) || searchFailObserve(src);
  const main: T[] = [];
  const observeCandidates: T[] = [];
  const excluded: T[] = [];
  const reasons: Array<{ id: string; name: string; reason: PoolAdmissionReason }> = [];
  const nameOf = (src: T) => String(src.name || src.id || "");
  for (const src of list) {
    const hard = hardReason(src);
    if (hard) {
      excluded.push(src);
      reasons.push({ id: src.id, name: nameOf(src), reason: hard });
    } else if (isObserveTier(src)) {
      observeCandidates.push(src);
    } else {
      main.push(src);
    }
  }
  let observe: T[] = [];
  let deferred: T[] = [];
  let halfOpen: T | null = null;
  if (main.length > 0) {
    if (main.length < POOL_WORKERS) {
      observe = observeCandidates;
    } else {
      deferred = observeCandidates;
      deferred.forEach((src) => reasons.push({ id: src.id, name: nameOf(src), reason: "observe-tier" }));
    }
  } else if (observeCandidates.length > 0) {
    // 全观察档：全为搜索熔断时半开恰 1（不全量放行陪跑）；
    // 含 streak 观察（非熔断）时补入观察档保纵深
    const allSearchCircuit = observeCandidates.every((src) => searchFailObserve(src));
    if (allSearchCircuit) {
      const failAt = (src: T) => finiteNonNeg(ledger[src.api]?.lastFailAt);
      halfOpen = [...observeCandidates].sort((a, b) => failAt(a) - failAt(b))[0];
      deferred = observeCandidates.filter((src) => src !== halfOpen);
      deferred.forEach((src) => reasons.push({ id: src.id, name: nameOf(src), reason: "search-circuit" }));
    } else {
      observe = observeCandidates;
    }
  } else if (excluded.length > 0) {
    // 全排除半开恰 1 只放熔断类（播放/搜索），不支持/成人永不
    const eligible = excluded.filter((src) => {
      const r = hardReason(src);
      return r === "play-circuit-api" || r === "play-circuit-host";
    });
    if (eligible.length > 0) {
      const failAt = (src: T) => {
        const host = String(knownHosts[src.api] || "").toLowerCase();
        const ats = [
          ledger[src.api]?.playFailAt, ledger[src.api]?.lastFailAt,
          host ? ledger[hostLedgerKey(host)]?.playFailAt : undefined,
        ].filter((at): at is number => typeof at === "number" && Number.isFinite(at) && at > 0);
        return ats.length ? Math.min(...ats) : 0;
      };
      halfOpen = [...eligible].sort((a, b) => failAt(a) - failAt(b))[0];
      const idx = excluded.indexOf(halfOpen);
      if (idx >= 0) excluded.splice(idx, 1);
      const rIdx = reasons.findIndex((r) => r.id === (halfOpen as T).id);
      if (rIdx >= 0) reasons.splice(rIdx, 1);
    }
  }
  return { main, observe, deferred, excluded, halfOpen, reasons };
}
export function formatPoolExclusionLog(
  reasons: Array<{ id: string; name: string; reason: string }>,
): string {
  return (reasons || []).map((r) => `${r.name || r.id}:${r.reason}`).join(",");
}

// ③ 缓冲日志状态机（Player 单一落点）：边沿成对、闪断
// <1000ms 合并（不重记开始、结束标注闪断=k次、时长含间隔）、
// 单 attempt 上限 20 行超限一条汇总；readyToPlay/playing
// 结束先挂起闪断窗，flushBufferLog 满 1000ms 落结束行；
// error/换源/seek/暂停立即落行。旧 attempt 迟到/无开始结束不记。
export type BufferLogState = {
  attemptId: string;
  open: { startedAt: number; stage: string; title: string; episode: number; flaps: number } | null;
  pendingEnd: { endedAt: number; recovery: string } | null;
  linesEmitted: number;
  summaryEmitted: boolean;
  suppressed: number;
};
export type BufferLogEvent = {
  type: "start" | "end"; attemptId: string; at: number;
  stage?: "first-frame" | "mid" | "live";
  positionSec?: number; bufferedSec?: number;
  recovery?: "readyToPlay" | "playing" | "error" | "switch" | "seek" | "pause";
  title: string; episode: number;
};
const BUFFER_LOG_MAX_LINES = 20;
const BUFFER_FLAP_MS = 1000;
export function createBufferLogState(attemptId: string): BufferLogState {
  return { attemptId, open: null, pendingEnd: null, linesEmitted: 0, summaryEmitted: false, suppressed: 0 };
}
function bufferStageLabel(stage?: string): string {
  return stage === "first-frame" ? "首帧前" : stage === "live" ? "直播" : "中途";
}
function bufferRecoveryLabel(recovery?: string): string {
  return recovery === "switch" ? "换源" : recovery === "pause" ? "暂停" : String(recovery || "");
}
function emitBufferLines(state: BufferLogState, raw: string[]): string[] {
  const out: string[] = [];
  for (const line of raw) {
    if (state.linesEmitted < BUFFER_LOG_MAX_LINES) {
      state.linesEmitted += 1;
      out.push(line);
    } else {
      state.suppressed += 1;
      if (!state.summaryEmitted) {
        state.summaryEmitted = true;
        out.push(`操作 播放器 缓冲日志汇总: 超上限${BUFFER_LOG_MAX_LINES}条 后续合并 attempt=${state.attemptId}`);
      }
    }
  }
  return out;
}
function closeBufferLine(state: BufferLogState, endedAt: number, recovery: string): string[] {
  if (!state.open) return [];
  const open = state.open;
  state.open = null;
  state.pendingEnd = null;
  const duration = Math.max(0, endedAt - open.startedAt);
  const flap = open.flaps > 0 ? ` 闪断=${open.flaps}次` : "";
  return emitBufferLines(state, [
    `操作 播放器 缓冲结束: ${open.title} 第${open.episode}集 时长=${duration}ms 恢复=${bufferRecoveryLabel(recovery)}${flap} attempt=${state.attemptId}`,
  ]);
}
export function flushBufferLog(
  state: BufferLogState, now: number,
): { state: BufferLogState; lines: string[] } {
  const next: BufferLogState = {
    ...state,
    open: state.open ? { ...state.open } : null,
    pendingEnd: state.pendingEnd ? { ...state.pendingEnd } : null,
  };
  if (next.open && next.pendingEnd && now - next.pendingEnd.endedAt >= BUFFER_FLAP_MS) {
    const lines = closeBufferLine(next, next.pendingEnd.endedAt, next.pendingEnd.recovery);
    return { state: next, lines };
  }
  return { state: next, lines: [] };
}
export function bufferLogTransition(
  state: BufferLogState, event: BufferLogEvent,
): { state: BufferLogState; lines: string[] } {
  const next: BufferLogState = {
    ...state,
    open: state.open ? { ...state.open } : null,
    pendingEnd: state.pendingEnd ? { ...state.pendingEnd } : null,
  };
  if (!event || event.attemptId !== next.attemptId) return { state: next, lines: [] };
  if (event.type === "start") {
    if (next.open && next.pendingEnd) {
      // 闪断窗内再缓冲：合并同一次，不重记开始
      if (event.at - next.pendingEnd.endedAt < BUFFER_FLAP_MS) {
        next.open.flaps += 1;
        next.pendingEnd = null;
        return { state: next, lines: [] };
      }
      // 恢复已满 1 秒：先落旧结束行，再记新开始
      const lines = closeBufferLine(next, next.pendingEnd.endedAt, next.pendingEnd.recovery);
      next.open = {
        startedAt: event.at, stage: bufferStageLabel(event.stage),
        title: event.title, episode: event.episode, flaps: 0,
      };
      lines.push(...emitBufferLines(next, [
        `操作 播放器 缓冲开始: ${event.title} 第${event.episode}集 阶段=${bufferStageLabel(event.stage)} 位置=${Math.round(event.positionSec || 0)}s 已缓冲=${Math.round(event.bufferedSec || 0)}s attempt=${next.attemptId}`,
      ]));
      return { state: next, lines };
    }
    if (next.open) return { state: next, lines: [] };
    next.open = {
      startedAt: event.at, stage: bufferStageLabel(event.stage),
      title: event.title, episode: event.episode, flaps: 0,
    };
    const lines = emitBufferLines(next, [
      `操作 播放器 缓冲开始: ${event.title} 第${event.episode}集 阶段=${bufferStageLabel(event.stage)} 位置=${Math.round(event.positionSec || 0)}s 已缓冲=${Math.round(event.bufferedSec || 0)}s attempt=${next.attemptId}`,
    ]);
    return { state: next, lines };
  }
  // end
  if (!next.open) return { state: next, lines: [] };
  const recovery = event.recovery || "readyToPlay";
  if (next.pendingEnd) {
    // 整改 L4：闪断窗挂起后 error/换源/seek/暂停结束归因
    // 不被 readyToPlay 吞——时长认挂起结束时刻、恢复认新归因；
    // 重复 readyToPlay/playing 结束仍合并挂起不重记
    if (recovery === "readyToPlay" || recovery === "playing") {
      return { state: next, lines: [] };
    }
    return { state: next, lines: closeBufferLine(next, next.pendingEnd.endedAt, recovery) };
  }
  if (recovery === "readyToPlay" || recovery === "playing") {
    next.pendingEnd = { endedAt: event.at, recovery };
    return { state: next, lines: [] };
  }
  return { state: next, lines: closeBufferLine(next, event.at, recovery) };
}
