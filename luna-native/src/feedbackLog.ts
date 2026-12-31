// 帮助与反馈：诊断日志环形缓冲（上限 2000 条、单条上限 2000 字符，
// CR-20261231 Lu 追加：高频重复合并计数、关键 error 不被刷屏冲掉）+ 防抖落盘
// （400ms 防抖、连续写入最长 2s 必落）+ 写入即脱敏。
// 开关口径：正式版默认关、__DEV__ 默认开；用户手动切换后以用户选择为准
// 并持久化（luna-feedback-enabled）。日志落盘键 luna-feedback-logs。
// 水合竞态：水合完成前的生产者写入与已落盘旧日志合并（不丢旧日志、
// 不丢已落盘的关选择）；水合前用户手动切换以用户选择为准；水合前
// 清空/恢复出厂不被旧落盘复活。落盘等水合完成后再写合并结果，
// 防早期防抖写覆盖未读的旧日志。
// 脱敏：password/token/key/auth/session/apikey/access_key 及复合键
// （access_token/refreshToken/client_secret/privateKey/signing_key/
// encryptionKey/masterKey 等，裸键值、JSON 引号形、URL 查询参数、
// URL userinfo、data 对象含嵌套/sessionId）落内存前即替换为 ***，
// 落盘与导出包无明文。编码代理 URL（proxy?url=<编码内层>，含双层
// 编码与编码键名）先迭代解码结构分隔符再脱敏，host 与无秘密参数保留。
// 头凭据（Authorization 的 Bearer/Basic 方案值含裸方案、x-api-key）、
// sign/signature/jwt 本体与复合/后缀形（app_sign/requestSignature/
// sign_value/tokenValue）、sig/authCode/access_code/session_id/pass/
// hash/salt/verification_code 及驼峰蛇形对应形（auth_code/accessCode/
// verificationCode）、URL 路径段标签值（/token/<值>/、/sig/<值>/ 等
// 八键及对应形）、URL fragment 首参（#sig=/#token= 等紧跟 # 的首个
// 参数）、JSON 数值形（{"password":123456} 等无引号数值）与裸
// JWT 三段式同样脱敏；designer/assigned/monkey/signal/passenger/
// hashtag/salted/status_code 等正常词不误伤（短键靠分隔符/后缀锚定）。

// AsyncStorage 可选加载：data.ts（纯逻辑层）引用本模块做网络生产者，
// 无原生模块的纯逻辑测试环境里静态 import 会整套件崩；加载失败时
// 降级内存存储（真机/正常测试走真实 AsyncStorage 或其 jest mock）
const AsyncStorage: any = (() => {
  try {
    const m = require("@react-native-async-storage/async-storage");
    return m.default ?? m;
  } catch {
    const mem = new Map<string, string>();
    return {
      multiGet: async (keys: string[]) => keys.map((k) => [k, mem.get(k) ?? null]),
      setItem: async (k: string, v: string) => void mem.set(k, v),
      removeItem: async (k: string) => void mem.delete(k),
      multiRemove: async (keys: string[]) => keys.forEach((k) => mem.delete(k)),
    };
  }
})();

export const FEEDBACK_LOG_LIMIT = 2000;
// 单条上限：message 与 data 序列化各封顶，防一条巨日志撑爆落盘/导出包
export const FEEDBACK_ENTRY_LIMIT = 2000;
export const K_FEEDBACK_LOGS = "luna-feedback-logs";
export const K_FEEDBACK_ENABLED = "luna-feedback-enabled";

export type FeedbackLogEntry = {
  ts: string;
  message: string;
  data?: unknown;
};

declare const __DEV__: boolean | undefined;

function isDevBuild(): boolean {
  try {
    return typeof __DEV__ !== "undefined" ? !!__DEV__ : !!(globalThis as any).__DEV__;
  } catch {
    return !!(globalThis as any).__DEV__;
  }
}

export function defaultFeedbackEnabled(): boolean {
  return isDevBuild();
}

// ---------------------------------------------------------------------------
// 脱敏
// ---------------------------------------------------------------------------
// 复合键在前：snake_case（access_token/client_secret/private_key）及
// 任意 *_token/*_secret/*_key 形；monkey/author/keyboard 等正常词靠
// 键前边界 + 键后须紧跟分隔符防误伤（author= 的 auth 后是 or、
// keyboard 的 key 后是 board，均不命中）
const SENSITIVE_KEYS =
  "(?:accessPasswordHash|accessPassword" +
  "|[A-Za-z][A-Za-z0-9]*[-_](?:token|secret|key|password|passwd|pwd|credential|session|signature|sign|jwt|sig|hash|salt|pass)" +
  // auth/access/verification 的 code 形与 session 的 id 形须整词锚定：
  // 只认这三个前缀，status_code/error_code/user_id 不误伤；[-_]? 覆盖
  // authCode/auth_code、access_code/accessCode、session_id/sessionId
  "|verification[-_]?code|auth[-_]?code|access[-_]?code|session[-_]?id" +
  "|x[-_]?api[-_]?key|api[-_]?key|access[-_]?key|session|password|passwd|pwd|token|secret|authorization|credential|cookie|signature|sign|jwt|auth|key" +
  // 短键 sig/pass/hash/salt 靠键后分隔符锚定（signal/passenger/
  // hashtag/salted 后跟字母不命中），长形在前防 signature/password 截断
  "|sig|pass|hash|salt|访问密码|密码)" +
  // 敏感键带后缀形（sign_value/token_value/secret_value 等）不得绕过
  "(?:[-_](?:value|val))?";
// camelCase/PascalCase 复合键（accessToken/privateKey/encryptionKey）：
// 后缀首字母大写须大小写敏感匹配，单独成正则（混入上面的 i 标志会
// 把 monkey 误判为 mon+key）；含 sign/signature/jwt 复合后缀
// （appSign/requestSignature/userJwt/userJWT）与敏感词+Value 后缀形
// （signValue/tokenValue）
const CAMEL_KEYS =
  // 复合后缀含 SessionId/AuthCode/AccessCode/VerificationCode（整词，
  // statusCode/errorCode 不命中）与 Sig/Hash/Salt/Pass（appSig/
  // passwordHash/userPass；signal/passenger/hashtag/salted 无大写后缀）
  "[A-Za-z][a-zA-Z0-9]*(?:SessionId|AuthCode|AccessCode|VerificationCode|Token|Secret|Key|Password|Credential|Session|Signature|Sign|Jwt|JWT|Sig|Hash|Salt|Pass)(?:Value|Val)?" +
  "|(?:[Tt]oken|[Ss]ecret|[Pp]assword|[Cc]redential|[Ss]ession|[Ss]ignature|[Ss]ign|[Jj]wt|JWT|[Aa]uth|[Kk]ey|[Ss]ig|[Pp]ass|[Hh]ash|[Ss]alt)(?:Value|Val)" +
  "|(?:[Aa]uth|[Aa]ccess|[Vv]erification)Code(?:Value|Val)";
// JSON/引号形：{"password":"…"}、{'token': '…'}、password: "…"
const QUOTED_PAIR = new RegExp(
  `(["']?(?:${SENSITIVE_KEYS})["']?\\s*[:=：]\\s*["'])([^"']*)(["'])`,
  "gi",
);
const QUOTED_CAMEL_PAIR = new RegExp(
  `(["']?(?:${CAMEL_KEYS})["']?\\s*[:=：]\\s*["'])([^"']*)(["'])`,
  "g",
);
// JSON 数值形：{"password":123456}、{'token': 123}、嵌套/数组内同形——
// 值无引号，引号形与裸键值（键前引号、键后引号挡住）都看不见，单独
// 补遮。键前须是边界字符且键须整词锚定（键后紧跟引号/冒号/等号），
// {"monkey":1}/{"author":1}/{"status_code":200}/{"user_id":1} 等
// 正常数值字段不误伤；数值后跟字母/小数点/指数一并遮（123abc/1.5/1e5
// 不留尾巴），逗号/右括号/空白处停，不吞后续正常字段
const NUMERIC_PAIR = new RegExp(
  `(^|[\\s?&,{\\[(;#])((?:["']?(?:${SENSITIVE_KEYS})["']?\\s*[:=：]\\s*))-?\\d[\\w.+-]*`,
  "gim",
);
const NUMERIC_CAMEL_PAIR = new RegExp(
  `(^|[\\s?&,{\\[(;#])((?:["']?(?:${CAMEL_KEYS})["']?\\s*[:=：]\\s*))-?\\d[\\w.+-]*`,
  "gm",
);
// 裸键值/查询参数/fragment 首参：password=…、访问密码：…、
// ?key=…&auth=…、session: …、#sig=…/#token=…（紧跟 # 的首个参数
// 与查询参数同口径，含编码 %23 形解码后）。键前须是边界字符，
// 防 monkey=/author=/#signal=/#passenger= 等正常词误伤
const BARE_PAIR = new RegExp(
  `(^|[\\s?&,{\\[(;#])(${SENSITIVE_KEYS})(\\s*[:=：]\\s*)(?!(?:Bearer|Basic)\\s+\\*\\*\\*)([^\\s&,;"'）)\\]}]+)`,
  "gim",
);
const BARE_CAMEL_PAIR = new RegExp(
  `(^|[\\s?&,{\\[(;#])(${CAMEL_KEYS})(\\s*[:=：]\\s*)([^\\s&,;"'）)\\]}]+)`,
  "gm",
);
// URL userinfo：https://user:…@host
const USERINFO = /([a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:)([^\s/@]+)(@)/gi;
// Authorization 方案值（含无 Authorization 前缀的裸方案、任意大小写、
// tab 分隔）：凭据字符集含点/下划线/连字符/波浪/base64 填充，只遮
// 方案名留凭据后缀不算脱敏，须整段替换。须在裸键值规则之前跑，
// 否则 Authorization: Bearer … 的裸键值先把 Bearer 遮掉、凭据残留
const AUTH_SCHEME = /\b(Bearer|Basic)(\s+)[A-Za-z0-9._\-+/=~%]+/gi;
// URL 路径段标签值：/token/<值>/、/auth/<值>、/access-token/<值>、
// /jwt|sign|signature/<值> 及八键 /sig|authCode|access_code|
// session_id|pass|hash|salt|verification_code/<值>（驼峰/蛇形/连字符
// 对应形 auth_code/accessCode/verificationCode/sessionId 等靠
// [-_]? + i 标志同口径，大小写形同理），只遮值段、后续正常段与
// 参数保留。长形在前（auth_code 先于 auth、session_id 先于 session、
// password 先于 pass、signature/sign 先于 sig）；标签须整段锚定
// （标签后紧跟 /），/signal//passenger//hashtag//salted/
// /status_code//error_code//user_id//verification_status/ 等
// 正常路径段不误伤
const PATH_LABEL =
  /(\/(?:access[-_]?token|access[-_]?code|verification[-_]?code|auth[-_]?code|session[-_]?id|token|auth|jwt|signature|sign|api[-_]?key|session|secret|password|sig|pass|hash|salt)\/)[^\s/?&#"']+/gi;
// 裸 JWT 三段式（eyJ 为 {" 的 base64 前缀，锚定防误伤版本号/文件名）
const BARE_JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

// 编码代理 URL：{代理}/proxy?url=https%3A%2F%2Fuser%3A秘密%40host
// %3Faccess_token%3D秘密——内层分隔符全被百分号编码，裸键值/userinfo
// 正则看不见。先迭代解码结构分隔符（:/?&= @_"'- 等，双层编码解两轮、
// 上限三轮防病态输入），内层地址还原为可读 URL 后走同一套脱敏；
// 只解分隔符不解 UTF-8 多字节，中文编码参数不乱码，无秘密参数保留。
// %25 为编码后的 % 本身：双层编码（%253A）须先剥一层成 %3A 再解
const ENCODED_SEPARATOR = /%(25|3a|2f|3f|26|3d|40|5f|22|27|7b|7d|5b|5d|2c|3b|20|23|2d|09)/gi;
// 包D-8 保真脱敏：百分号解码只用于检测秘密，每个解码字符记住其原文
// 片段；命中秘密只替换对应段为 ***，其余原文（含 a%20b、%2F 等正常
// 编码与代理 URL 未命中段的编码形态）原样保留，不再整段改写。
type RedactChar = { ch: string; orig: string };
function decodeForDetection(text: string): RedactChar[] {
  // 码元级切分：joined 与 chars 下标对齐，代理对 orig 拼接还原无损
  let chars: RedactChar[] = text.split("").map((ch) => ({ ch, orig: ch }));
  for (let round = 0; round < 3; round += 1) {
    const joined = chars.map((c) => c.ch).join("");
    ENCODED_SEPARATOR.lastIndex = 0;
    let m: RegExpExecArray | null;
    let changed = false;
    const out: RedactChar[] = [];
    let last = 0;
    while ((m = ENCODED_SEPARATOR.exec(joined)) !== null) {
      changed = true;
      for (let i = last; i < m.index; i += 1) out.push(chars[i]);
      out.push({
        ch: String.fromCharCode(parseInt(m[1], 16)),
        orig: chars.slice(m.index, m.index + m[0].length).map((c) => c.orig).join(""),
      });
      last = m.index + m[0].length;
    }
    if (!changed) break;
    for (let i = last; i < chars.length; i += 1) out.push(chars[i]);
    chars = out;
  }
  return chars;
}
// 按模板（$n 保留组 + 字面 ***) 应用一条脱敏规则：保留组取原字符
// （orig 保真），组间被跳过的秘密段只落 ***。组在匹配内按序定位。
function applyRedactRule(chars: RedactChar[], rule: RegExp, template: string): RedactChar[] {
  const text = chars.map((c) => c.ch).join("");
  rule.lastIndex = 0;
  const parts = template.split(/(\$\d)/).filter((x) => x !== "");
  const out: RedactChar[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = rule.exec(text)) !== null) {
    if (m[0].length === 0) { rule.lastIndex += 1; continue; }
    for (let i = last; i < m.index; i += 1) out.push(chars[i]);
    let cursor = m.index;
    const matchEnd = m.index + m[0].length;
    for (const part of parts) {
      if (/^\$\d$/.test(part)) {
        const g = m[Number(part[1])] ?? "";
        if (!g) continue;
        const idx = text.indexOf(g, cursor);
        if (idx < 0 || idx + g.length > matchEnd) {
          for (const ch of g) out.push({ ch, orig: ch });
          continue;
        }
        for (let i = idx; i < idx + g.length; i += 1) out.push(chars[i]);
        cursor = idx + g.length;
      } else {
        for (const ch of part) out.push({ ch, orig: ch });
      }
    }
    last = matchEnd;
  }
  for (let i = last; i < chars.length; i += 1) out.push(chars[i]);
  return out;
}

export function redactFeedbackText(text: string): string {
  let chars = decodeForDetection(String(text));
  chars = applyRedactRule(chars, USERINFO, "$1***$3");
  chars = applyRedactRule(chars, AUTH_SCHEME, "$1$2***");
  chars = applyRedactRule(chars, BARE_JWT, "***");
  chars = applyRedactRule(chars, PATH_LABEL, "$1***");
  chars = applyRedactRule(chars, QUOTED_PAIR, "$1***$3");
  chars = applyRedactRule(chars, QUOTED_CAMEL_PAIR, "$1***$3");
  chars = applyRedactRule(chars, NUMERIC_PAIR, "$1$2***");
  chars = applyRedactRule(chars, NUMERIC_CAMEL_PAIR, "$1$2***");
  chars = applyRedactRule(chars, BARE_PAIR, "$1$2$3***");
  chars = applyRedactRule(chars, BARE_CAMEL_PAIR, "$1$2$3***");
  return chars.map((c) => c.orig).join("");
}

function isSensitiveKey(key: string): boolean {
  const norm = key.toLowerCase().replace(/[-_]/g, "");
  // 本体精确锚定：sig/pass/hash/salt 与 code/id 复合形（authCode/
  // access_code/verification_code/session_id 归一后同形）只认整键，
  // signal/passenger/hashtag/salted/status_code/user_id 不误伤
  if (
    [
      "key", "auth", "session", "apikey", "xapikey", "accesskey",
      "sig", "pass", "hash", "salt",
      "authcode", "accesscode", "verificationcode", "sessionid",
    ].includes(norm)
  )
    return true;
  // sign/signature/jwt 本体与复合后缀（app_sign/requestSignature/
  // userJWT）：按原键名锚定，designer/assigned/design 不误伤
  if (/^(?:sign|signature|jwt)$/i.test(key)) return true;
  if (/(?:[-_](?:sign|signature|jwt)|(?:Sign|Signature|Jwt|JWT))$/.test(key)) return true;
  // sig/pass/hash/salt 与 code/id 形的复合后缀（app_sig/passwordHash/
  // user_pass/appAuthCode/userSessionId）：蛇形须 [-_] 分隔、驼峰须
  // 大写首字母，compass/bypass/hashtag/salted/signal 不误伤
  if (
    /(?:[-_](?:sig|pass|hash|salt|auth[-_]?code|access[-_]?code|verification[-_]?code|session[-_]?id)|(?:Sig|Pass|Hash|Salt|AuthCode|AccessCode|VerificationCode|SessionId))$/.test(
      key,
    )
  )
    return true;
  // 敏感键带 value 后缀（sign_value/tokenValue/secret_value 等）
  if (
    /(?:token|secret|password|passwd|pwd|credential|session|signature|sign|jwt|auth|key|sig|pass|hash|salt|authcode|accesscode|verificationcode|sessionid)value$/.test(
      norm,
    )
  )
    return true;
  // 复合键：privateKey/signingKey/encryption_key/masterKey 等以 key 结尾
  // 且前缀为敏感词；monkey（mon+key）/keyboard 不命中
  if (
    /(?:private|signing|encryption|master|access|api|secret|session|auth|client|public|hash|salt|sig|pass)key$/.test(
      norm,
    )
  )
    return true;
  // hash/salt 不再子串匹配（hashtag/salted 误伤），已由上方精确/复合
  // 后缀锚定覆盖（lockHash/password_hash 等）
  return /password|passwd|pwd|token|secret|credential|cookie|authorization|session/.test(norm);
}

const capText = (s: string, limit: number): string =>
  s.length > limit ? `${s.slice(0, limit)}…[已截断]` : s;

function sanitize(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return capText(redactFeedbackText(value), 1000);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) return capText(redactFeedbackText(value.message || String(value)), 1000);
  if (typeof value === "object") {
    if (depth >= 4) return "[已截断]";
    if (seen.has(value)) return "[循环引用]";
    seen.add(value);
    if (Array.isArray(value)) {
      const out = value.slice(0, 50).map((v) => sanitize(v, depth + 1, seen));
      seen.delete(value);
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 50)) {
      out[k] = isSensitiveKey(k) ? "***" : sanitize(v, depth + 1, seen);
    }
    seen.delete(value);
    return out;
  }
  return capText(redactFeedbackText(String(value)), 1000);
}

export function sanitizeFeedbackData(value: unknown): unknown {
  const clean = sanitize(value, 0, new WeakSet());
  // 单条 data 总量封顶：序列化超限则降为截断文本，防巨对象撑爆一条
  try {
    const raw = JSON.stringify(clean);
    if (raw && raw.length > FEEDBACK_ENTRY_LIMIT) return capText(raw, FEEDBACK_ENTRY_LIMIT);
  } catch {
    return "[不可序列化]";
  }
  return clean;
}

// ---------------------------------------------------------------------------
// 状态与持久化（写入串行化 + 代次守卫，避免清空/恢复出厂后旧写复活）
// ---------------------------------------------------------------------------
let enabled: boolean = defaultFeedbackEnabled();
let logs: FeedbackLogEntry[] = [];
let hydrated = false;
let userSetEnabled = false; // 水合前用户手动切换：以用户选择为准
let discardStoredLogs = false; // 水合前清空/恢复出厂：旧落盘日志不复活
let discardStoredEnabled = false; // 水合前恢复出厂：开关回默认
let earlyLogs: FeedbackLogEntry[] = []; // 水合前生产者写入，水合时与旧日志合并
let generation = 0; // 恢复出厂递增，作废排队中的旧落盘写
let logsEpoch = 0; // 清空/恢复出厂递增：后补 handled 不复活已清条目
// 包D-11：未处理拒绝先落日志保真机可见性，登记条目引用；后补 catch
// 触发 onHandled 时撤销对应条目，不与真未处理异常混记
const pendingRejections = new Map<unknown, { entry: FeedbackLogEntry | null; epoch: number }>();
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let dirtySince = 0;
let writeChain: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* 监听者异常不阻断记录 */
    }
  });
}

export function subscribeFeedback(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function enqueue(task: () => Promise<void>): Promise<void> {
  writeChain = writeChain.then(task, task);
  return writeChain;
}

function persistLogs(): Promise<void> {
  const gen = generation;
  return enqueue(async () => {
    // 等水合完成再写合并结果，防早期防抖写覆盖尚未读出的旧日志
    if (!hydrated && loadPromise) {
      try {
        await loadPromise;
      } catch {
        /* 水合失败按当前内存写 */
      }
    }
    if (gen !== generation) return;
    try {
      // 快照在执行时取：排队期间被清空则写空，不复活旧日志
      await AsyncStorage.setItem(K_FEEDBACK_LOGS, JSON.stringify(logs));
    } catch {
      /* 落盘失败静默：内存日志仍可导出 */
    }
  });
}

function persistEnabled(): Promise<void> {
  const gen = generation;
  const v = enabled;
  return enqueue(async () => {
    if (gen !== generation) return;
    try {
      await AsyncStorage.setItem(K_FEEDBACK_ENABLED, v ? "1" : "0");
    } catch {
      /* 同上 */
    }
  });
}

// 防抖 400ms + 最长等待 2s：连续写入不无限推迟落盘
function schedulePersist() {
  const now = Date.now();
  if (!dirtySince) dirtySince = now;
  const delay = Math.max(0, Math.min(400, 2000 - (now - dirtySince)));
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    dirtySince = 0;
    void persistLogs();
  }, delay);
}

function cancelDebounce() {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  dirtySince = 0;
}

// 启动水合：恢复用户开关选择与已落盘日志，与水合前写入合并
let loadPromise: Promise<void> | null = null;
export function loadFeedbackState(): Promise<void> {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    try {
      const [en, raw] = await AsyncStorage.multiGet([K_FEEDBACK_ENABLED, K_FEEDBACK_LOGS]);
      const storedEnabled = en[1] === "1" ? true : en[1] === "0" ? false : null;
      let storedLogs: FeedbackLogEntry[] = [];
      if (raw[1] && !discardStoredLogs) {
        const parsed = JSON.parse(raw[1]);
        if (Array.isArray(parsed)) {
          storedLogs = parsed
            .filter((e) => e && typeof e.message === "string")
            .slice(-FEEDBACK_LOG_LIMIT)
            .map((e) => ({
              ts: typeof e.ts === "string" ? e.ts : "",
              message: capText(redactFeedbackText(e.message), FEEDBACK_ENTRY_LIMIT),
              ...(e.data !== undefined ? { data: sanitizeFeedbackData(e.data) } : {}),
            }));
        }
      }
      if (!userSetEnabled && !discardStoredEnabled && storedEnabled !== null) {
        enabled = storedEnabled;
      }
      // 用户此前明确关掉诊断时，水合前按默认开误记的早期日志一并丢弃；
      // 用户水合前手动开/关则早期日志是其选择下产生的，保留合并
      const keepEarly = userSetEnabled || storedEnabled !== false || discardStoredEnabled;
      logs = [...storedLogs, ...(keepEarly ? earlyLogs : [])].slice(-FEEDBACK_LOG_LIMIT);
      earlyLogs = [];
      hydrated = true;
      notify();
      if (keepEarly && logs.length !== storedLogs.length) schedulePersist();
    } catch {
      hydrated = true;
      /* 水合失败保持当前内存状态 */
    }
  })();
  return loadPromise;
}
void loadFeedbackState();

export function isFeedbackEnabled(): boolean {
  return enabled;
}

export function setFeedbackEnabled(v: boolean): void {
  userSetEnabled = true;
  enabled = !!v;
  notify();
  void persistEnabled();
}

// 高频重复合并（CR-20261231，整改 M5）：同 message+data 在
// 10 秒窗内第三次起合并计数（message 后缀「重复合并 ×N」+
// data.repeatCount），合并保首条 ts 与原顺序（不移末尾不改时）；
// 搜索全环（>50 类交替刷屏仍合并，不只近 50 条）。环形满时
// 最新日志（含普通）必入环：优先淘汰最旧非关键条目（不含刚入
// 环者），全为关键 error 时淘汰最旧 error，error 不占满环把
// 最新普通日志挤出。单条上限 2000 保持（含合并后缀）。
const REPEAT_SUFFIX_RE = /（重复合并 ×(\d+)）$/;
const REPEAT_WINDOW_MS = 10000;
// 关键判定（整改轮2 Low4）：错误/异常/extractor/「error:」标签
// 仍关键；errorKind=... / error=0 等字段赋值是普通日志的字段，
// 不判关键（环满先淘汰它，不挤掉真关键日志）
const isCriticalLog = (message: string): boolean =>
  /错误|异常|extractor/i.test(message) || /\berror\b(?!\s*=)/i.test(message);
function appendLog(message: string, data?: unknown): FeedbackLogEntry | null {
  if (!enabled) return null;
  const cleanMessage = capText(redactFeedbackText(String(message)), FEEDBACK_ENTRY_LIMIT);
  const cleanData = data !== undefined ? sanitizeFeedbackData(data) : undefined;
  const dataKey = cleanData === undefined ? "" : JSON.stringify(cleanData);
  const nowMs = Date.now();
  // 前两次重复各记一条（低频重复是新事件证据），第三次起合并到
  // 最早一条并计数，位置/ts 不动。primitive data（string/number/
  // boolean，整改轮2 Low4）同 message+同值合并、不同值不误并；
  // 合并计数写 message 后缀，primitive data 原值保留不丢。
  const matches: Array<{ entry: FeedbackLogEntry; repeat: number; data: unknown }> = [];
  for (const prev of logs) {
    const suffix = REPEAT_SUFFIX_RE.exec(prev.message);
    const prevBase = suffix ? prev.message.slice(0, suffix.index) : prev.message;
    if (prevBase !== cleanMessage) continue;
    let prevData: unknown;
    let prevDataKey: string;
    let prevRepeat = 1;
    if (prev.data && typeof prev.data === "object" && !Array.isArray(prev.data)) {
      const obj: Record<string, unknown> = { ...(prev.data as Record<string, unknown>) };
      prevRepeat = typeof obj.repeatCount === "number" ? obj.repeatCount : 1;
      delete obj.repeatCount;
      prevData = obj;
      prevDataKey = Object.keys(obj).length === 0 ? "" : JSON.stringify(obj);
    } else if (prev.data === undefined) {
      prevData = {};
      prevDataKey = "";
    } else {
      // primitive/数组/null data：原值即匹配键（JSON 区分类型与值）
      prevData = prev.data;
      prevDataKey = JSON.stringify(prev.data) ?? "";
    }
    if (prevDataKey !== dataKey) continue;
    const prevTs = Date.parse(prev.ts);
    if (Number.isFinite(prevTs) && nowMs - prevTs > REPEAT_WINDOW_MS) continue;
    matches.push({ entry: prev, repeat: Math.max(prevRepeat, suffix ? Number(suffix[1]) : 1), data: prevData });
  }
  if (matches.length >= 2) {
    const target = matches[0];
    const count = target.repeat >= 2 ? target.repeat + 1 : matches.length + 1;
    const tail = `（重复合并 ×${count}）`;
    target.entry.message = capText(cleanMessage, FEEDBACK_ENTRY_LIMIT - tail.length) + tail;
    // 保首条 ts 与原顺序：不改 ts、不移动位置。对象/无 data 写
    // repeatCount；primitive/数组 data 无法加字段，原值保留、
    // 计数只写 message 后缀
    if (target.data && typeof target.data === "object" && !Array.isArray(target.data)) {
      target.entry.data = { ...(target.data as Record<string, unknown>), repeatCount: count };
    } else {
      target.entry.data = target.data;
    }
    notify();
    schedulePersist();
    return target.entry;
  }
  const entry: FeedbackLogEntry = {
    ts: new Date(nowMs).toISOString(),
    message: cleanMessage,
    ...(cleanData !== undefined ? { data: cleanData } : {}),
  };
  logs.push(entry);
  if (!hydrated) earlyLogs.push(entry);
  while (logs.length > FEEDBACK_LOG_LIMIT) {
    let evictIdx = logs.findIndex((e) => e !== entry && !isCriticalLog(e.message));
    if (evictIdx < 0) evictIdx = 0;
    const [evicted] = logs.splice(evictIdx, 1);
    const earlyIdx = earlyLogs.indexOf(evicted);
    if (earlyIdx >= 0) earlyLogs.splice(earlyIdx, 1);
  }
  notify();
  schedulePersist();
  return entry;
}

export function logFeedback(message: string, data?: unknown): void {
  appendLog(message, data);
}

// 滚动等高频操作节流记录：同一 key 在 3s 时间窗内只落一条（首条即记，
// 连续滚动不逐条刷屏）；开关关时 logFeedback 自行拦截、不占节流窗，
// 重新开启后的首条滚动仍能落日志
const throttledLogAt = new Map<string, number>();
export function logFeedbackThrottled(key: string, message: string, intervalMs = 3000): void {
  if (!enabled) return;
  const now = Date.now();
  const last = throttledLogAt.get(key) ?? 0;
  if (now - last < intervalMs) return;
  throttledLogAt.set(key, now);
  // 多类限流表有界（整改 M5）：超 200 类清过期/最旧键，不无界增长
  if (throttledLogAt.size > 200) {
    for (const [k, at] of throttledLogAt) {
      if (now - at >= intervalMs) throttledLogAt.delete(k);
    }
    while (throttledLogAt.size > 200) {
      const oldest = throttledLogAt.keys().next().value as string;
      throttledLogAt.delete(oldest);
    }
  }
  logFeedback(message);
}

// 包D-5 问题描述草稿：模块级保留（离页不丢、不落盘防敏感面扩大），
// 导出后由页面清除、恢复出厂在此清除
let feedbackDraft = "";
export function getFeedbackDraft(): string {
  return feedbackDraft;
}
export function setFeedbackDraft(v: string): void {
  feedbackDraft = v;
}

export function getFeedbackLogs(): FeedbackLogEntry[] {
  return logs.slice(-FEEDBACK_LOG_LIMIT);
}

export function clearFeedbackLogs(): Promise<void> {
  logsEpoch += 1;
  pendingRejections.clear();
  throttledLogAt.clear();
  logs = [];
  earlyLogs = [];
  if (!hydrated) discardStoredLogs = true;
  cancelDebounce();
  notify();
  const gen = generation;
  return enqueue(async () => {
    if (gen !== generation) return;
    try {
      await AsyncStorage.removeItem(K_FEEDBACK_LOGS);
    } catch {
      /* 内存已清 */
    }
  });
}

// 恢复出厂：日志内存+落盘全清、开关回默认值，排队旧写全部作废，
// 之后 flush 只写当前（空/新）日志，不复活旧日志
export function resetFeedbackState(): Promise<void> {
  generation += 1;
  logsEpoch += 1;
  pendingRejections.clear();
  feedbackDraft = "";
  throttledLogAt.clear();
  logs = [];
  earlyLogs = [];
  enabled = defaultFeedbackEnabled();
  userSetEnabled = false;
  if (!hydrated) {
    discardStoredLogs = true;
    discardStoredEnabled = true;
  }
  cancelDebounce();
  notify();
  return enqueue(async () => {
    try {
      await AsyncStorage.multiRemove([K_FEEDBACK_LOGS, K_FEEDBACK_ENABLED]);
    } catch {
      /* 内存已清 */
    }
  });
}

export function flushFeedbackLogs(): Promise<void> {
  cancelDebounce();
  return persistLogs();
}

// ---------------------------------------------------------------------------
// 全局异常生产者
// ---------------------------------------------------------------------------
export function handleFeedbackGlobalError(error: unknown, isFatal?: boolean): void {
  const msg =
    error instanceof Error ? error.message || String(error) : String(error ?? "unknown");
  logFeedback(`异常 global error${isFatal ? " fatal" : ""}: ${msg}`);
}

let installedErrorUtils: unknown = null;
let installedWrapper: ((error: unknown, isFatal?: boolean) => void) | null = null;
let appStateHooked = false;
let rejectionHooked = false;

function handleUnhandledRejection(reason: unknown, id?: unknown): void {
  if (id !== undefined && pendingRejections.has(id)) return;
  let msg: string;
  if (reason instanceof Error) msg = reason.message || String(reason);
  else if (typeof reason === "string") msg = reason;
  else {
    try {
      msg = JSON.stringify(reason) ?? String(reason);
    } catch {
      msg = String(reason);
    }
  }
  const entry = appendLog(`异常 unhandled rejection 未处理拒绝: ${msg}`);
  if (id !== undefined) {
    pendingRejections.set(id, { entry, epoch: logsEpoch });
    // 上限防长会话无界增长：超限淘汰最旧登记（其条目按真未处理保留）
    while (pendingRejections.size > FEEDBACK_LOG_LIMIT) {
      const oldest = pendingRejections.keys().next().value;
      if (oldest === undefined) break;
      pendingRejections.delete(oldest);
    }
  }
  // RN 只在 __DEV__ 启用 rejection tracker 并经 ExceptionsManager 弹
  // LogBox；本模块接管 tracker 后 dev 下补 console.error 保可见性，
  // 正式版只记诊断日志不刷控制台
  if (isDevBuild()) console.error(`Uncaught (in promise): ${msg}`);
}

// 后补 catch：撤销先前误记的异常条目；条目已被环形上限挤出时补记
// 「后补已处理」留痕；已被清空/恢复出厂（epoch 变）则不复活
function handleHandledRejection(id: unknown): void {
  const rec = pendingRejections.get(id);
  if (!rec) return;
  pendingRejections.delete(id);
  if (!rec.entry || rec.epoch !== logsEpoch) return;
  const idx = logs.indexOf(rec.entry);
  if (idx >= 0) {
    logs.splice(idx, 1);
    const earlyIdx = earlyLogs.indexOf(rec.entry);
    if (earlyIdx >= 0) earlyLogs.splice(earlyIdx, 1);
    notify();
    schedulePersist();
  } else {
    logFeedback("异常 unhandled rejection 后补已处理 handled（原条目已被环形上限挤出）");
  }
}

// 未处理 Promise 拒绝生产者：只接一种机制防同一拒绝重复记——
// Hermes tracker（真机正式版 RN 未启用，由本模块启用）优先，其次
// unhandledrejection 事件，最后 promise rejection-tracking。幂等。
function installUnhandledRejectionHandler(): void {
  if (rejectionHooked) return;
  try {
    const hermes = (globalThis as any).HermesInternal;
    if (hermes && typeof hermes.enablePromiseRejectionTracker === "function") {
      hermes.enablePromiseRejectionTracker({
        allRejections: true,
        onUnhandled: (id: number, reason: unknown) => handleUnhandledRejection(reason, id),
        onHandled: (id: number) => handleHandledRejection(id),
      });
      rejectionHooked = true;
      return;
    }
  } catch {
    /* 落到下一机制 */
  }
  try {
    if (typeof (globalThis as any).addEventListener === "function") {
      (globalThis as any).addEventListener("unhandledrejection", (event: any) =>
        handleUnhandledRejection(event?.reason ?? event, event?.promise ?? event),
      );
      (globalThis as any).addEventListener("rejectionhandled", (event: any) =>
        handleHandledRejection(event?.promise ?? event),
      );
      rejectionHooked = true;
      return;
    }
  } catch {
    /* 落到下一机制 */
  }
  try {
    const tracking = require("promise/setimmediate/rejection-tracking");
    if (tracking && typeof tracking.enable === "function") {
      tracking.enable({
        allRejections: true,
        onUnhandled: (id: number, reason: unknown) => handleUnhandledRejection(reason, id),
        onHandled: (id: number) => handleHandledRejection(id),
      });
      rejectionHooked = true;
    }
  } catch {
    /* 无可用机制时静默，拒绝仍走原路径 */
  }
}

// App 启动调用：链式包装 ErrorUtils 全局 handler（先记日志再调原
// handler，不吞异常）+ 接未处理 Promise 拒绝；幂等，重复 install
// 不重复记录/不重复调原 handler。
// 顺带挂 AppState：切后台时 flush 防抖中的日志，防杀进程丢尾巴。
export function installFeedbackErrorHandlers(): void {
  installUnhandledRejectionHandler();
  try {
    const eu = (globalThis as any).ErrorUtils;
    if (eu && typeof eu.setGlobalHandler === "function") {
      const prev =
        typeof eu.getGlobalHandler === "function" ? eu.getGlobalHandler() : null;
      if (!(installedErrorUtils === eu && prev === installedWrapper)) {
        const wrapper = (error: unknown, isFatal?: boolean) => {
          handleFeedbackGlobalError(error, isFatal);
          if (typeof prev === "function" && prev !== wrapper) prev(error, isFatal);
        };
        installedErrorUtils = eu;
        installedWrapper = wrapper;
        eu.setGlobalHandler(wrapper);
      }
    }
  } catch {
    /* ErrorUtils 不可用时静默，异常仍走原路径 */
  }
  if (!appStateHooked) {
    appStateHooked = true;
    try {
      // 延迟 require 避免纯逻辑测试环境无 RN 时模块加载失败
      const { AppState } = require("react-native");
      AppState?.addEventListener?.("change", (state: string) => {
        if (state === "background" || state === "inactive") void flushFeedbackLogs();
      });
    } catch {
      /* 无 AppState 时靠防抖落盘 */
    }
  }
}
