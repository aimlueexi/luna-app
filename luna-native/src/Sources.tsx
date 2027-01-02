// 源管理（移植自 luna-prototype 批次 4）：视频源 / 直播源 / TVBox 订阅三页与各自弹窗。
// 导入三路：选文件自动导入 / URL / 粘贴；导出用系统分享 JSON 文本。

import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Share, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  canBeDefaultSource,
  ensureDefaultSource,
  extractTvboxSources,
  extractVideoSources,
  fetchLiveChannels,
  fetchWithTimeout,
  getGeneralProxyBase,
  isHttpsApi,
  isHttpApi,
  pickDiagnosticDefault,
  parseEpgXml,
  proxyFetchUrl,
  parseImportJson,
  parseM3u,
  normalizeUrlKey,
  restoreAt,
  withFetchSlot,
  type EpgProgram,
  type LiveSource,
  type VideoSource,
} from "./data";
import { pickTextFile } from "./files";
import { Sheet } from "./Sheet";
import { SettingSwitch } from "./Profile";
import type { AppCtx, TvboxSub } from "./ctx";
import type { ThemeTokens } from "./theme";
import { logFeedback } from "./feedbackLog";
import { APP_VERSION } from "./storage";


const newId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const shortSourceUrl = (u: string) => (u && u.length > 42 ? `${u.slice(0, 20)}…${u.slice(-14)}` : u || "");

// 网络诊断：结果仅驻留组件状态，不写回源对象、不落盘、不进路由记忆/熔断账
// 失败 detail 只存错误码枚举（包C-5）：上屏/报告经 i18n 渲染，原始
// message 只进诊断日志，不混排英文/硬编码中文
type DiagDetail =
  | { code: "queueTimeout" | "invalidUrl" | "network" | "invalidResponse" }
  | { code: "http"; status: number };
type DiagLeg = { status: "ok" | "fail" | "timeout"; ms: number; detail?: DiagDetail };
// enabled/isDefault 为诊断启动时快照（包C-7），事后启停/换默认不串账
type DiagEntry = { id: string; name: string; api: string; enabled: boolean; isDefault: boolean; direct: DiagLeg; proxy: DiagLeg | null };

// 探测URL以源api为基址：去尾斜杠+/?ac=list；已含"?"且未含ac=时用&ac=list；已含ac=时用api本身
const probeUrl = (api: string) => {
  let a = api.trim();
  if (/ac=/i.test(a)) return a;
  if (a.includes("?")) return a + "&ac=list";
  return a.replace(/\/+$/, "") + "/?ac=list";
};

// 合法 http(s) 地址才发探测：api 缺失/非字符串/非法 URL 直接判失败，
// 不把垃圾地址发给源站或代理（M4）
const isValidHttpUrl = (u: any): u is string => {
  if (typeof u !== "string" || !u.trim()) return false;
  try {
    const parsed = new URL(u.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

// H1：200 不等于成功，body 必须为 CMS 形状。有 code 字段以 code 为准
// （code=1 成功，code=0 等错误 JSON 即使带 list 也判失败）；无 code 时
// 含 list/class 数组（含空数组）为合法 CMS 形状。停放页/WAF HTML、
// 无关 JSON、空 body 均在此被判失败，UI 与导出报告同口径。
const isCmsShape = (v: any): boolean => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  if ("code" in v) return v.code === 1 || v.code === "1";
  return Array.isArray(v.list) || Array.isArray(v.class);
};

// 单飞守卫（M1）：模块级，跨组件实例有效。同 tick 双击第二击在重渲染
// 前到达、卸载重进新实例的 diagnosing 状态为假，都靠它挡住叠跑；
// 卸载时 abort 本轮（见组件 cleanup），落定后 finally 释放名额。
let diagFlight: { controller: AbortController } | null = null;

// 单腿探测：占一个全局请求槽（M3，background 优先级，不走竞速、
// 不污染路由记忆/熔断账）；8 秒预算覆盖 fetch + 读 body + 校验，
// 耗时含读体，排队等槽不计入。超时/整轮 abort 用 race 强制落定，
// body 挂死或不响应 abort 信号也不会卡死或漏槽（M4）。
async function testDiagLeg(url: string, roundSignal: AbortSignal): Promise<DiagLeg> {
  if (!isValidHttpUrl(url)) return { status: "fail", ms: 0, detail: { code: "invalidUrl" } };
  if (roundSignal.aborted) return { status: "fail", ms: 0 };
  // 排队起点：等槽超时时 ms 报实际排队时长，不得报 0 误判源站超时
  const queueStart = Date.now();
  try {
    return await withFetchSlot(roundSignal, "background", async () => {
      const start = Date.now();
      const ctrl = new AbortController();
      let timedOut = false;
      let timer: any = null;
      let rejectAborted: (e: any) => void = () => {};
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectAborted = reject;
      });
      const onRoundAbort = () => {
        ctrl.abort();
        rejectAborted(Object.assign(new Error("aborted"), { name: "AbortError" }));
      };
      if (roundSignal.aborted) onRoundAbort();
      else roundSignal.addEventListener?.("abort", onRoundAbort);
      const work = (async (): Promise<DiagLeg> => {
        if (typeof fetch !== "function") throw new Error("fetch 不可用");
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res || typeof res !== "object") return { status: "fail", ms: Date.now() - start, detail: { code: "invalidResponse" } };
        if (!res.ok) return { status: "fail", ms: Date.now() - start, detail: { code: "http", status: typeof res.status === "number" ? res.status : 0 } };
        const body =
          typeof res.text === "function"
            ? await res.text()
            : typeof res.json === "function"
              ? await res.json()
              : null;
        let parsed: any;
        try {
          parsed = typeof body === "string" ? JSON.parse(body.replace(/^\uFEFF/, "").trim()) : body;
        } catch (e: any) {
          logFeedback("网络诊断 响应解析失败", { error: String(e?.message ?? e ?? "") });
          return { status: "fail", ms: Date.now() - start, detail: { code: "invalidResponse" } };
        }
        return isCmsShape(parsed)
          ? { status: "ok", ms: Date.now() - start }
          : { status: "fail", ms: Date.now() - start, detail: { code: "invalidResponse" } };
      })();
      // race 落定后被抛弃的 work 后续拒绝不得变成未处理异常
      work.catch(() => {});
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          ctrl.abort();
          reject(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
        }, 8000);
      });
      try {
        return await Promise.race([work, timeout, aborted]);
      } catch (e: any) {
        if (timedOut || e?.name === "TimeoutError") return { status: "timeout", ms: Date.now() - start };
        if (roundSignal.aborted || e?.name === "AbortError") return { status: "fail", ms: Date.now() - start };
        logFeedback("网络诊断 请求失败", { error: String(e?.message ?? e ?? "") });
        return { status: "fail", ms: Date.now() - start, detail: { code: "network" } };
      } finally {
        if (timer) clearTimeout(timer);
        roundSignal.removeEventListener?.("abort", onRoundAbort);
      }
    });
  } catch (e: any) {
    // 等槽阶段落定：排队超时判超时并标注 detail、ms 为实际排队时长
    // （请求未发出，非源站超时），整轮 abort 判失败（结果会被丢弃）
    if (e?.name === "QueueTimeoutError")
      return { status: "timeout", ms: Date.now() - queueStart, detail: { code: "queueTimeout" } };
    if (e?.name !== "AbortError") logFeedback("网络诊断 请求失败", { error: String(e?.message ?? e ?? "") });
    return { status: "fail", ms: 0, detail: e?.name === "AbortError" ? undefined : { code: "network" } };
  }
}

async function shareJson(json: string, onFail: () => void) {
  try {
    await Share.share({ message: json });
  } catch {
    onFail();
  }
}

// ================= 视频源管理 =================

export function VideoSourcePage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  // 诊断配色走 theme token（包C-3）：浅色深蓝字/浅蓝底、深绿/深红结果，
  // 深色紫底白字、主题绿/红；组件内不写硬编码色
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, videoSources, setVideoSources, showToast } = ctx;
  // 水合未完成（品牌门兜底放行）时源清单未知：显加载态，不下无源结论
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<VideoSource | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [api, setApi] = useState("");
  const [detailUrl, setDetailUrl] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [isAdult, setIsAdult] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [importUrl, setImportUrl] = useState("");
  const [diagnosing, setDiagnosing] = useState(false);
  const [diagResults, setDiagResults] = useState<DiagEntry[]>([]);
  // 本轮诊断总源数（进度 N/M 的 M，启动时快照）；N=diagResults.length，
  // 结果逐源两腿落定后才入列，故按源计、不按腿计
  const [diagTotal, setDiagTotal] = useState(0);
  // 诊断开始时的通用代理快照：报告按当时口径写，事后改代理不串账
  const [diagProxy, setDiagProxy] = useState("");
  // 在测源集合（包C-4）：worker 取源时加入、两腿落定移除；未入集合且
  // 未落定的行显「等待中」，与真实并发 4 对齐
  const [diagInFlight, setDiagInFlight] = useState<ReadonlySet<string>>(new Set());
  // 诊断启动时刻快照（包C-7 报告头），导出时不取当前时间串账
  const [diagStartedAt, setDiagStartedAt] = useState("");
  const exportReady = !diagnosing && diagResults.length > 0;
  // 兜底期（!hydrated）源清单未知：增删改/导入/诊断（可换默认）/导出
  // 全部禁用，防写动作在水合完成时被存量覆盖丢失（与诊断期同口径叠加）
  const writeDisabled = diagnosing || !hydrated;
  const diagDisabled = writeDisabled || videoSources.length === 0;
  // 诊断按钮可见文案与 accessibilityLabel 共用同一字符串：诊断中带
  // N/M 进度随逐源落定更新（读屏可听进度），未诊断/完成为「网络诊断」
  const diagLabel = diagnosing
    ? tf("diagProgress", { v0: diagResults.length, v1: diagTotal })
    : t("networkDiagnose");
  // M1 禁用点击禁止静默：Pressable/Switch 不设 disabled 吞点击，禁用
  // 态由 accessibilityState.disabled 表达，点按 toast+日志、状态不变
  const guardHydrated = (label: string) => {
    if (hydrated) return true;
    logFeedback(`操作 视频源 ${label} 禁用点击不可操作：数据加载失败或未完成（partial/unknown）暂不可操作`);
    showToast(t("loadFailedRetryLater"));
    return false;
  };
  const guardWrite = (label: string) => {
    if (diagnosing) {
      logFeedback(`操作 视频源 ${label} 禁用点击不可操作：网络诊断进行中暂不可操作`);
      showToast(diagLabel);
      return false;
    }
    return guardHydrated(label);
  };
  // 本实例正在跑的诊断轮次（卸载 abort 用）；已诊断列表签名（变更作废用）
  const diagCtrlRef = useRef<AbortController | null>(null);
  const diagSigRef = useRef<string | null>(null);
  // 最新源列表（诊断完成选默认时判用户是否已手动改默认/启停，防串账）
  const videoSourcesRef = useRef(videoSources);
  videoSourcesRef.current = videoSources;
  // 影响结果对应关系的签名：源 id/名/api。启停/设默认不改变签名，
  // 结果保留；增/删/改名/改地址/导入新增都会改变签名。
  const sourceSig = useMemo(
    () =>
      videoSources
        .map((s) => `${s.id}\0${typeof s.name === "string" ? s.name : ""}\0${typeof s.api === "string" ? s.api : ""}`)
        .join("\n"),
    [videoSources],
  );
  // M1：卸载 abort 本轮，旧轮不与重进后的新轮叠加突破并发
  useEffect(
    () => () => {
      diagCtrlRef.current?.abort();
    },
    [],
  );
  // M2 兜底：诊断期间入口已禁用（见下方按钮 disabled），但撤销 Toast
  // 等旁路仍可能改列表；签名一变即作废本轮结果并 abort 在跑轮次，
  // 诊断落定后增删改同样作废旧结果，导出重新置灰，绝不错位挂载。
  useEffect(() => {
    if (diagSigRef.current !== null && sourceSig !== diagSigRef.current) {
      diagSigRef.current = null;
      setDiagResults([]);
      setDiagProxy("");
      setDiagInFlight(new Set());
      setDiagStartedAt("");
      diagCtrlRef.current?.abort();
    }
  }, [sourceSig]);

  const expandableUrl = (id: string, label: string, url: string) =>
    url ? (
      <Pressable onPress={() => { logFeedback(`操作 视频源 展开地址点击: ${url}`); setExpandedId(expandedId === id ? null : id); }} accessibilityLabel={url}>
        <Text style={styles.srcUrl} numberOfLines={expandedId === id ? undefined : 1}>
          {label}
          {expandedId === id ? url : shortSourceUrl(url)}
        </Text>
      </Pressable>
    ) : null;

  const openAdd = (edit?: VideoSource) => {
    if (!guardWrite(edit ? t("editVideoSource") : t("addVideo"))) return;
    logFeedback(edit ? `操作 视频源 编辑修改 打开: ${edit.name}` : "操作 视频源 新增添加 打开");
    if (edit) {
      setEditingId(edit.id);
      setName(edit.name || "");
      setApi(edit.api || "");
      setDetailUrl(edit.detailUrl || "");
      setIsDefault(edit.isDefault === true);
      setIsAdult(edit.isAdult === true);
    } else {
      setEditingId(null);
      setName("");
      setApi("");
      setDetailUrl("");
      setIsDefault(false);
      setIsAdult(false);
    }
    setShowAdd(true);
  };

  const saveSource = () => {
    if (!guardWrite(t("save"))) return; // M2：诊断/兜底期间增删改禁用
    const n = name.trim();
    const a = api.trim();
    if (!n || !a) {
      showToast(t("enterNameAndApi"));
      return;
    }
    if (!/^https?:\/\//i.test(a)) {
      showToast(t("apiUrlScheme"));
      return;
    }
    // http 永不为默认（Android 明文拦截）：新增/编辑设 http 默认拦截不保存
    if (isDefault && !isHttpsApi(a)) {
      logFeedback(`操作 视频源 设默认拦截 http源: ${n} ${a}`);
      showToast(t("httpDefaultBlocked"), "error");
      return;
    }
    const du = detailUrl.trim();
    // L6：编辑源同样查重 api（排除自身），与新增口径一致
    if (videoSourcesRef.current.some((x) => x.id !== editingId && normalizeUrlKey(x.api) === normalizeUrlKey(a))) {
      showToast(t("apiAlreadyExists"));
      return;
    }
    if (editingId) {
      setVideoSources((prev) =>
        prev.map((s) => {
          if (s.id === editingId) return { ...s, name: n, api: a, detailUrl: du, isDefault, isAdult };
          return isDefault ? { ...s, isDefault: false } : s;
        }),
      );
      logFeedback(`操作 视频源 编辑修改 保存: ${videoSources.find((x) => x.id === editingId)?.name || ""} -> ${n} ${a}`);
      showToast(t("videoSourceUpdated"));
    } else {
      if (videoSourcesRef.current.some((s) => normalizeUrlKey(s.api) === normalizeUrlKey(a))) {
        showToast(t("apiAlreadyExists"));
        return;
      }
      setVideoSources((prev) => [
        ...prev.map((s) => (isDefault ? { ...s, isDefault: false } : s)),
        { id: newId("video"), name: n, api: a, detailUrl: du, enabled: true, isDefault, isAdult },
      ]);
      logFeedback(`操作 视频源 新增添加 保存: ${n} ${a}`);
      showToast(t("videoAdded"));
    }
    setShowAdd(false);
  };

  const importFromText = (rawText: string, via = "粘贴") => {
    if (!guardWrite(t("import"))) return; // M2：诊断/兜底期间导入禁用（选文件/URL 异步回来也挡）
    const raw = rawText.trim();
    if (!raw) {
      showToast(t("pasteJsonFirst"));
      return;
    }
    try {
      const parsed = parseImportJson(raw);
      const foundAll = extractVideoSources(parsed);
      // http 视频源导入拒绝（CR-20261219-import-http-reject）：逐源拒绝计数报错
      const found = foundAll.filter((it) => !isHttpApi(it.api));
      const rejectedHttp = foundAll.length - found.length;
      if (foundAll.length === 0) {
        showToast(t("noVideoRecognized"));
        return;
      }
      if (found.length === 0) {
        logFeedback(`操作 视频源 导入${via}: 全部为http源拒绝${rejectedHttp}个`);
        showToast(tf("httpImportRejected", { v0: rejectedHttp }), "error");
        return;
      }
      // 导入默认保护（CR-20261219 v2，同 DataConfig）：有有效现有默认不被
      // 导入 isDefault 覆盖；无有效默认才采纳导入 https 默认，否则补 https
      // 默认（跳停用/成人/测试/http）。条目克隆不原地改现有源对象。
      // M4：异步导入（URL/选文件）回来时用最新源列表合并，防旧快照
      // 覆盖等待期间的增删/启停/换默认
      const merged = videoSourcesRef.current.map((s) => ({ ...s }));
      const hadValidDefault = merged.some((s) => s.isDefault && canBeDefaultSource(s));
      let importedClaimedDefault = false;
      let adoptedImportedDefault = false;
      let added = 0;
      found.forEach((it) => {
        const existing = merged.find((s) => normalizeUrlKey(s.api) === normalizeUrlKey(it.api));
        if (existing) {
          if (it.isDefault) {
            importedClaimedDefault = true;
            if (!hadValidDefault && !adoptedImportedDefault && canBeDefaultSource(existing)) {
              merged.forEach((m) => (m.isDefault = false));
              existing.isDefault = true;
              adoptedImportedDefault = true;
            }
          }
          return;
        }
        const candidate: VideoSource = { id: newId("video"), name: it.name, api: it.api, enabled: it.enabled, isDefault: false, isAdult: it.isAdult, detailUrl: it.detailUrl };
        if (it.isDefault) {
          importedClaimedDefault = true;
          if (!hadValidDefault && !adoptedImportedDefault && canBeDefaultSource(candidate)) {
            merged.forEach((m) => (m.isDefault = false));
            candidate.isDefault = true;
            adoptedImportedDefault = true;
          }
        }
        merged.push(candidate);
        added += 1;
      });
      const normalizeInvalid = importedClaimedDefault || merged.some((s) => s.isDefault && !isHttpsApi(s.api));
      ensureDefaultSource(merged, normalizeInvalid);
      setVideoSources(merged);
      logFeedback(`操作 视频源 导入${via}: 新增${added}个 共${found.length}个 拒绝http源${rejectedHttp}个`);
      setImportText("");
      setShowImport(false);
      if (rejectedHttp > 0 && added === 0) showToast(tf("httpImportRejected", { v0: rejectedHttp }), "error");
      else if (rejectedHttp > 0) showToast(tf("importedWithHttpRejected", { v0: added, v1: rejectedHttp }), "error");
      else showToast(added > 0 ? tf("importedVideo", { v0: added }) : t("videoAllExist"));
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  const importFromUrl = async () => {
    if (!guardWrite(t("importFromUrl"))) return;
    const url = importUrl.trim();
    if (!url) {
      showToast(t("enterConfigUrl"));
      return;
    }
    try {
      const res = await fetchWithTimeout(url);
      if (!res.ok) {
        showToast(t("importUrlFail"));
        return;
      }
      importFromText(await res.text(), `URL链接 ${url}`);
      setImportUrl("");
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("cannotReadLink") }));
    }
  };

  const pickFile = async () => {
    if (!guardWrite(t("chooseFileImport"))) return;
    try {
      const txt = await pickTextFile();
      if (txt === null) return;
      setImportText(txt);
      importFromText(txt, "选文件");
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  const detailText = (d?: DiagDetail) => {
    if (!d) return "";
    if (d.code === "http") return tf("diagErrHttp", { v0: d.status });
    return t(d.code === "queueTimeout" ? "diagErrQueueTimeout" : d.code === "invalidUrl" ? "diagErrInvalidUrl" : d.code === "network" ? "diagErrNetwork" : "diagErrInvalidResponse");
  };
  const legText = (leg: DiagLeg | null) => {
    if (!leg) return t("diagProxyNotConfigured");
    const st = leg.status === "ok" ? t("diagSuccess") : leg.status === "timeout" ? t("diagTimeout") : t("diagFail");
    const detail = leg.detail ? ` (${detailText(leg.detail)})` : "";
    return `${st} ${leg.ms}ms${detail}`;
  };

  // 结果行：两腿分别着色加粗，色值走 diagSuccess/diagFail token
  // （两主题对卡面对比度均 ≥4.5），嵌套 Text
  const legSpan = (leg: DiagLeg, key: string) => (
    <Text
      key={key}
      style={{
        color: leg.status === "ok" ? C.diagSuccess : C.diagFail,
        fontWeight: "600",
      }}
    >
      {legText(leg)}
    </Text>
  );
  const diagResultNode = (e: DiagEntry) => (
    <Text style={styles.diagResult}>
      {`${t("diagDirect")} `}
      {legSpan(e.direct, "d")}
      {" · "}
      {e.proxy ? `${t("diagProxy")} ` : t("diagProxyNotConfigured")}
      {e.proxy ? legSpan(e.proxy, "p") : null}
    </Text>
  );

  const generalProxyOf = () => (ctx.networkProxy.general || "").trim() || getGeneralProxyBase();

  const runDiagnose = async (controller: AbortController, targets: VideoSource[], generalProxy: string) => {
    const proxyConfigured = Boolean(generalProxy);
    // 结果按源列表序占位、逐源落定即增量上屏（导出仍等全部落定才可用）
    const results: Array<DiagEntry | null> = targets.map(() => null);
    let idx = 0;
    try {
      // 4个worker池：一个源占槽直到直连与代理两腿都落定，才取下一个源
      await Promise.all(
        Array.from({ length: Math.min(4, targets.length) }, () =>
          (async () => {
            while (idx < targets.length) {
              if (controller.signal.aborted) return;
              const i = idx++;
              const s = targets[i];
              if (!controller.signal.aborted) setDiagInFlight((prev) => new Set(prev).add(s.id));
              const name = typeof s?.name === "string" ? s.name : String(s?.name ?? "");
              const api = typeof s?.api === "string" ? s.api : String(s?.api ?? "");
              let entry: DiagEntry;
              try {
                if (!isValidHttpUrl(s?.api)) {
                  // M4：api 缺失/非字符串/非法 URL，该源两腿直接判失败，
                  // 不抛错、不卡死，其他源照常
                  const failLeg: DiagLeg = { status: "fail", ms: 0, detail: { code: "invalidUrl" } };
                  entry = { id: s.id, name, api, enabled: s.enabled === true, isDefault: s.isDefault === true, direct: failLeg, proxy: proxyConfigured ? { ...failLeg } : null };
                } else {
                  const direct = await testDiagLeg(probeUrl(s.api), controller.signal);
                  if (controller.signal.aborted) return;
                  const proxy = proxyConfigured
                    ? await testDiagLeg(proxyFetchUrl(probeUrl(s.api), generalProxy), controller.signal)
                    : null;
                  if (controller.signal.aborted) return;
                  entry = { id: s.id, name, api: s.api, enabled: s.enabled === true, isDefault: s.isDefault === true, direct, proxy };
                }
              } catch (e: any) {
                logFeedback("网络诊断 请求失败", { error: String(e?.message ?? e ?? "") });
                const failLeg: DiagLeg = { status: "fail", ms: 0, detail: { code: "network" } };
                entry = { id: s.id, name, api, enabled: s.enabled === true, isDefault: s.isDefault === true, direct: failLeg, proxy: proxyConfigured ? { ...failLeg } : null };
              } finally {
                setDiagInFlight((prev) => { const next = new Set(prev); next.delete(s.id); return next; });
              }
              results[i] = entry;
              // 整轮已被 abort（卸载/列表变更作废）时不回写结果
              if (!controller.signal.aborted) {
                setDiagResults(results.filter((r): r is DiagEntry => r !== null));
              }
            }
          })(),
        ),
      );
      // 诊断整轮完成选默认（CR-20261219 v2）：未 abort 才选；迟滞内/无可用
      // 不换不打扰（只记日志）；切换 Toast 明示非静默。用户诊断期间手动
      // 改过默认、或胜出源已被停用/删除时不串账切换。
      if (!controller.signal.aborted) {
        const entries = results.filter((r): r is DiagEntry => r !== null);
        const pickId = entries.length === targets.length ? pickDiagnosticDefault(entries, targets) : null;
        if (pickId) {
          const latest = videoSourcesRef.current;
          const snapshotDefaultId = targets.find((s) => s.isDefault)?.id ?? null;
          const latestDefaultId = latest.find((s) => s.isDefault)?.id ?? null;
          const pick = latest.find((s) => s.id === pickId);
          if (pick && canBeDefaultSource(pick) && latestDefaultId === snapshotDefaultId) {
            setVideoSources((prev) => prev.map((x) => ({ ...x, isDefault: x.id === pickId })));
            logFeedback(`操作 视频源 网络诊断 切换默认源: ${pick.name}`);
            showToast(tf("diagDefaultSwitched", { v0: pick.name }), "success");
          } else {
            logFeedback(`操作 视频源 网络诊断 选默认跳过(列表已变): ${pickId}`);
          }
        } else {
          logFeedback("操作 视频源 网络诊断 选默认不换(迟滞内或无可用源)");
        }
      }
    } catch {
      // worker/testDiagLeg 已逐源兜底；此处只保证 finally 恢复状态
    } finally {
      // M4/M1：无论成败/异常/abort，按钮状态恢复、单飞名额释放
      logFeedback(controller.signal.aborted ? `操作 视频源 网络诊断 中止结束: ${results.filter(Boolean).length}/${targets.length}个源` : `操作 视频源 网络诊断 完成结束结果: ${results.filter(Boolean).length}/${targets.length}个源`);
      if (diagFlight?.controller === controller) diagFlight = null;
      if (diagCtrlRef.current === controller) diagCtrlRef.current = null;
      setDiagInFlight(new Set());
      setDiagnosing(false);
    }
  };

  const onDiagnose = () => {
    // M1 单飞：模块守卫同步占位，同 tick 第二击/卸载重进叠跑都被挡；
    // 空源与诊断中不启动（按钮同时 disabled）
    if (diagFlight || diagnosing) {
      logFeedback("操作 视频源 网络诊断 禁用点击不可操作：诊断进行中暂不可重复启动");
      showToast(diagLabel);
      return;
    }
    if (!guardHydrated(t("networkDiagnose"))) return;
    if (videoSources.length === 0) {
      logFeedback("操作 视频源 网络诊断 禁用点击不可操作：暂无视频源不可诊断");
      showToast(t("noVideoSources"));
      return;
    }
    const controller = new AbortController();
    diagFlight = { controller };
    diagCtrlRef.current = controller;
    diagSigRef.current = sourceSig;
    const generalProxy = generalProxyOf();
    setDiagProxy(generalProxy);
    setDiagResults([]);
    setDiagInFlight(new Set());
    setDiagStartedAt(new Date().toISOString());
    setDiagTotal(videoSources.length);
    setDiagnosing(true);
    logFeedback(`操作 视频源 网络诊断 开始启动点击: ${videoSources.length}个源`);
    void runDiagnose(controller, [...videoSources], generalProxy).catch(() => {});
  };

  const onExport = () => {
    if (!exportReady) {
      logFeedback(`操作 视频源 导出诊断报告 禁用点击不可操作：${diagnosing ? "诊断进行中" : "暂无诊断结果"}暂不可导出`);
      showToast(diagnosing ? diagLabel : t("networkDiagnose"));
      return;
    }
    logFeedback(`操作 视频源 网络诊断 导出诊断报告 点击: ${diagResults.length}条`);
    const generalProxy = diagProxy;
    const proxyConfigured = Boolean(generalProxy);
    const legs = diagResults.flatMap((r) => (r.proxy ? [r.direct, r.proxy] : [r.direct]));
    const lines: string[] = [];
    lines.push(t("diagReportTitle"));
    if (diagStartedAt) lines.push(`${t("diagReportTime")}: ${diagStartedAt}`);
    lines.push(`${t("version")}: Luna ${APP_VERSION}`);
    lines.push(tf("diagReportSummary", {
      v0: diagResults.length,
      v1: legs.filter((l) => l.status === "ok").length,
      v2: legs.filter((l) => l.status === "fail").length,
      v3: legs.filter((l) => l.status === "timeout").length,
    }));
    lines.push(`${t("diagProxy")}: ${proxyConfigured ? generalProxy : t("diagProxyNotConfigured")}`);
    lines.push("");
    for (const r of diagResults) {
      const marks = [r.isDefault ? t("isDefault") : "", r.enabled ? "" : t("disabled")].filter(Boolean);
      lines.push(marks.length ? `${r.name} (${marks.join(" · ")})` : r.name);
      lines.push(`API: ${r.api}`);
      lines.push(`${t("diagDirect")}: ${legText(r.direct)}`);
      lines.push(r.proxy ? `${t("diagProxy")}: ${legText(r.proxy)}` : t("diagProxyNotConfigured"));
      lines.push("");
    }
    // 诊断6：分享真失败（reject）须 Toast + 失败日志；用户取消走
    // resolve dismissedAction，不报失败
    void Share.share({ message: lines.join("\n") }).catch((e: any) => {
      showToast(t("exportFailed"));
      logFeedback("操作 视频源 网络诊断 导出诊断报告失败", { error: String(e?.message ?? e ?? "") });
    });
  };

  return (
    <View>
      <View style={styles.ops}>
        <Pressable
          style={[styles.opPrimary, writeDisabled ? styles.opDisabled : null]}
          accessibilityLabel={t("addVideo")}
         
          accessibilityState={{ disabled: writeDisabled }}
          onPress={() => openAdd()}
        >

          <Feather name="plus" size={14} color={writeDisabled ? C.disabledText : C.onPurple} /><Text style={[styles.opPrimaryText, writeDisabled ? styles.opDisabledText : null]}>{t("addVideo")}</Text>
        </Pressable>
        <Pressable
          style={[styles.opGhost, writeDisabled ? styles.opDisabled : null]}
          accessibilityLabel={t("import")}
         
          accessibilityState={{ disabled: writeDisabled }}
          onPress={() => { if (!guardWrite(t("import"))) return; logFeedback("操作 视频源 导入 打开点击"); setShowImport(true); }}
        >
          <Text style={[styles.opGhostText, writeDisabled ? styles.opDisabledText : null]}>{t("import")}</Text>
        </Pressable>
        <Pressable
          style={[styles.opGhost, !hydrated ? styles.opDisabled : null]}
          accessibilityLabel={t("export")}
         
          accessibilityState={{ disabled: !hydrated }}
          onPress={() => { if (!guardHydrated(t("export"))) return; logFeedback(`操作 视频源 导出点击: ${videoSources.length}个源`); void shareJson(JSON.stringify(videoSources, null, 2), () => showToast(t("exportFailed"))); }}
        >
          <Text style={[styles.opGhostText, !hydrated ? styles.opDisabledText : null]}>{t("export")}</Text>
        </Pressable>
      </View>
      <View style={styles.diagOps}>
        <Pressable
          // 禁用态成对 token（包C-1）：底/边/字一起换，不叠整钮 opacity，
          // 对比度两主题均 ≥4.5 且与可用态可分；可用态浅色浅蓝底深蓝字、
          // 深色品牌渐变（底色 token 同紫，渐变缺失时仍成立）
          style={[styles.diagBtn, diagDisabled ? styles.opDisabled : null]}
          accessibilityLabel={diagLabel}
         
          accessibilityState={{ disabled: diagDisabled }}
          onPress={onDiagnose}
        >

          <Text style={[styles.diagBtnText, diagDisabled ? styles.opDisabledText : null]}>
            {diagLabel}
          </Text>
        </Pressable>
        <Pressable
          style={[styles.opGhost, exportReady ? null : styles.opDisabled]}
          accessibilityLabel={t("exportDiagnoseReport")}
         
          accessibilityState={{ disabled: !exportReady }}
          onPress={onExport}
        >
          <Text style={[styles.opGhostText, exportReady ? null : styles.opDisabledText]}>{t("exportDiagnoseReport")}</Text>
        </Pressable>
      </View>
      {videoSources.length === 0 ? (
        hydrated ? (
          <View style={styles.empty}>
            <Feather name="film" size={38} color={C.muted} />
            <Text style={styles.emptyTitle}>{t("noVideoSources")}</Text>
            <Text style={styles.emptyDesc}>{t("noVideoHint")}</Text>
          </View>
        ) : (
          <View style={styles.empty}>
            <Text style={styles.emptyDesc}>{t("loadingText")}</Text>
          </View>
        )
      ) : (
        <View style={styles.card}>
          {videoSources.map((s) => {
            const diagEntry = diagResults.find((r) => r.id === s.id);
            return (
              <View key={s.id} style={styles.srcRow}>
              <View style={styles.srcMain}>
                <View style={styles.srcNameRow}>
                  <Text style={styles.srcName} numberOfLines={1}>
                    {s.name}
                  </Text>
                  {s.isDefault ? <Text style={[styles.badge, styles.badgeDefault]}>{t("isDefault")}</Text> : null}
                  {s.isAdult ? <Text style={[styles.badge, styles.badgeAdult]}>{t("isAdult")}</Text> : null}
                </View>
                {expandableUrl(s.id, "", s.api)}
                {expandableUrl(`${s.id}:detail`, t("detailPrefix"), s.detailUrl || "")}
              </View>
              <View style={styles.srcActions}>
                <Pressable
                  style={styles.iconBtn}
                  accessibilityLabel={t("setAsDefault")}
                 
                  accessibilityState={{ disabled: !hydrated }}
                  onPress={() => {
                    if (!guardHydrated(t("setAsDefault"))) return;
                    // http 永不为默认（Android 明文拦截），星标拦截明示
                    if (!isHttpsApi(s.api)) {
                      logFeedback(`操作 视频源 设默认拦截 http源: ${s.name}`);
                      showToast(t("httpDefaultBlocked"), "error");
                      return;
                    }
                    logFeedback(`操作 视频源 设为默认: ${s.name}`);
                    setVideoSources((prev) => prev.map((x) => ({ ...x, isDefault: x.id === s.id })));
                    showToast(t("defaultSet"));
                  }}
                >
                  <Feather name="star" size={17} color={s.isDefault ? C.amber : C.muted} />
                </Pressable>
                <Pressable
                  style={styles.iconBtn}
                  accessibilityLabel={t("editVideoSource")}
                 
                  accessibilityState={{ disabled: writeDisabled }}
                  onPress={() => openAdd(s)}
                >
                  <Feather name="edit-2" size={16} color={writeDisabled ? C.disabledIcon : C.text2} />
                </Pressable>
                <Switch
                  value={!!s.enabled}
                 
                  accessibilityState={{ disabled: !hydrated }}
                  onValueChange={() => {
                    if (!guardHydrated(tf("enableAria", { v0: s.name }))) return;
                    logFeedback(`操作 视频源 ${!s.enabled ? "启用" : "停用"}启停: ${s.name}=${!s.enabled ? "开" : "关"}`);
                    setVideoSources((prev) => {
                      const next = prev.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : { ...x }));
                      // 停用默认源后清 flag 并补 https 默认（跳停用/成人/测试/http）
                      if (s.enabled && s.isDefault) ensureDefaultSource(next, true);
                      return next;
                    });
                  }}
                  trackColor={{ false: C.switchOff, true: C.purple }}
                  thumbColor={C.onPurple}
                  accessibilityLabel={tf("enableAria", { v0: s.name })}
                />
                <Pressable
                  style={styles.iconBtn}
                  accessibilityLabel={t("deleteVideoSource")}
                 
                  accessibilityState={{ disabled: writeDisabled }}
                  onPress={() => { if (!guardWrite(t("deleteVideoSource"))) return; logFeedback(`操作 视频源 删除 点击待确认: ${s.name}`); setDeleteTarget(s); }}
                >
                  <Feather name="trash-2" size={17} color={writeDisabled ? C.disabledIcon : C.text2} />
                </Pressable>
              </View>
              {diagEntry ? diagResultNode(diagEntry) : diagnosing ? <Text style={styles.diagResult}>{diagInFlight.has(s.id) ? t("diagTesting") : t("diagWaiting")}</Text> : null}
            </View>
            );
          })}
        </View>
      )}

      <Sheet visible={showAdd} title={editingId ? t("editVideoSource") : t("addVideo")} closeLabel={t("close")} onClose={() => setShowAdd(false)}>
        <TextInput style={styles.textInputFull} value={name} onChangeText={setName} placeholder={t("sourceName")} placeholderTextColor={C.muted} accessibilityLabel={t("sourceName")} editable={hydrated} />
        <TextInput style={styles.textInputFull} value={api} onChangeText={setApi} placeholder={t("apiUrlExample")} placeholderTextColor={C.muted} accessibilityLabel={t("apiUrl")} autoCapitalize="none" autoCorrect={false} editable={hydrated} />
        <TextInput style={styles.textInputFull} value={detailUrl} onChangeText={setDetailUrl} placeholder={t("detailUrlOptional")} placeholderTextColor={C.muted} accessibilityLabel={t("detailUrlLabel")} autoCapitalize="none" autoCorrect={false} editable={hydrated} />
        <SettingSwitch label={t("setDefaultSource")} on={isDefault} onToggle={() => setIsDefault(!isDefault)} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("setDefaultSource"))} />
        <SettingSwitch label={t("adultSource")} on={isAdult} onToggle={() => setIsAdult(!isAdult)} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("adultSource"))} />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("save")} accessibilityState={{ disabled: !hydrated }} onPress={saveSource}>
          <Text style={styles.primaryBtnText}>{t("save")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={showImport} title={t("importVideo")} closeLabel={t("close")} onClose={() => setShowImport(false)}>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("chooseFileImport")} accessibilityState={{ disabled: !hydrated }} onPress={() => void pickFile()}>

          <Text style={styles.primaryBtnText}>{t("chooseFileImport")}</Text>
        </Pressable>
        <View style={styles.fieldRow}>
          <TextInput style={styles.textInput} value={importUrl} onChangeText={setImportUrl} placeholder={t("configUrl")} placeholderTextColor={C.muted} accessibilityLabel={t("configUrl")} autoCapitalize="none" autoCorrect={false} editable={hydrated} />
          <Pressable style={styles.fieldBtn} accessibilityLabel={t("importFromUrl")} accessibilityState={{ disabled: !hydrated }} onPress={() => void importFromUrl()}>
            <Text style={styles.fieldBtnText}>{t("importFromUrl")}</Text>
          </Pressable>
        </View>
        <TextInput
          style={[styles.textInputFull, styles.textArea]}
          value={importText}
          onChangeText={setImportText}
          placeholder={t("pasteJsonText")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("pasteJsonText")}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          editable={hydrated}
        />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("importJson")} accessibilityState={{ disabled: !hydrated }} onPress={() => importFromText(importText)}>

          <Text style={styles.primaryBtnText}>{t("importJson")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={deleteTarget !== null} title={t("deleteVideoSource")} closeLabel={t("close")} onClose={() => setDeleteTarget(null)}>
        <Text style={styles.confirmText}>{tf("deleteConfirmName", { v0: deleteTarget?.name || "" })}</Text>
        <Pressable
          style={styles.primaryBtn}
          accessibilityLabel={t("confirmDelete")}
         
          accessibilityState={{ disabled: !hydrated }}
          onPress={() => {
            if (!guardWrite(t("confirmDelete"))) return; // M2：诊断/兜底期间删除禁用
            if (deleteTarget) { const idx = videoSources.findIndex((s) => s.id === deleteTarget.id); const removed = deleteTarget; logFeedback(`操作 视频源 删除确认: ${removed.name}`); setVideoSources((prev) => { const next = prev.filter((s) => s.id !== removed.id).map((x) => ({ ...x })); if (removed.isDefault) ensureDefaultSource(next, true); return next; }); showToast(t("videoDeleted"), "info", { label: t("undoAction"), onPress: () => { logFeedback(`操作 视频源 撤销删除 undo: ${removed.name}`); setVideoSources((prev) => { const restored = restoreAt(prev, removed, idx, (x) => normalizeUrlKey(x.api)); return removed.isDefault ? restored.map((x) => ({ ...x, isDefault: x.id === removed.id })) : restored; }); } }); }
            setDeleteTarget(null);
          }}
        >
          <Text style={styles.primaryBtnText}>{t("confirmDelete")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("cancel")} onPress={() => { logFeedback(`操作 视频源 删除 取消: ${deleteTarget?.name || ""}`); setDeleteTarget(null); }}>
          <Text style={styles.ghostBtnText}>{t("cancel")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}

// ================= 直播源管理 =================

export function LiveSourcePage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, liveSources, setLiveSources, liveChannels, setLiveChannels, liveFavorites, setLiveFavorites, liveRecent, playLiveChannel, playLiveSource, showToast } = ctx;
  // 水合未完成时直播源清单未知：显加载态，不下无源结论
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LiveSource | null>(null);
  const [channelState, setChannelState] = useState<Record<string, "loading" | "ok" | "fail">>({});
  const [showAdd, setShowAdd] = useState(false);
  const [addName, setAddName] = useState("");
  const [addUrl, setAddUrl] = useState("");
  const [addEpg, setAddEpg] = useState("");
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [importUrl, setImportUrl] = useState("");
  const [epgModal, setEpgModal] = useState<{ source: LiveSource; programs: EpgProgram[] } | null>(null);
  const [epgLoading, setEpgLoading] = useState(false);
  const guardHydrated = (label: string) => {
    if (hydrated) return true;
    logFeedback(`操作 直播源 ${label} 禁用点击不可操作：数据加载失败或未完成（partial/unknown）暂不可操作`);
    showToast(t("loadFailedRetryLater"));
    return false;
  };

  const expandableUrl = (id: string, label: string, url: string) =>
    url ? (
      <Pressable onPress={() => { logFeedback(`操作 直播源 展开地址点击: ${url}`); setExpandedId(expandedId === id ? null : id); }} accessibilityLabel={url}>
        <Text style={styles.srcUrl} numberOfLines={expandedId === id ? undefined : 1}>
          {label}
          {expandedId === id ? url : shortSourceUrl(url)}
        </Text>
      </Pressable>
    ) : null;

  const toggleFavorite = (s: LiveSource) => {
    if (!guardHydrated(t("favorite"))) return;
    logFeedback(`操作 直播源 ${liveFavorites.some((f: any) => f.m3u === s.m3u) ? "取消收藏" : "收藏"}: ${s.name}`);
    if (liveFavorites.some((f: any) => f.m3u === s.m3u)) {
      setLiveFavorites(liveFavorites.filter((f: any) => f.m3u !== s.m3u));
      showToast(t("unfavDone"));
    } else {
      const chans = liveChannels[s.id];
      const first = chans && chans.length > 0 ? chans[0] : null;
      setLiveFavorites([{ name: s.name, m3u: s.m3u, logo: first ? first.logo : "", group: first ? first.group : "" }, ...liveFavorites].slice(0, 50));
      showToast(t("liveFavorited"));
    }
  };

  const checkSource = async (s: LiveSource) => {
    if (!guardHydrated(t("liveCheck"))) return; // 检测会写回 channelCount/state，兜底期禁用
    logFeedback(`操作 直播源 检测 开始: ${s.name}`);
    setChannelState((prev) => ({ ...prev, [s.id]: "loading" }));
    try {
      const chans = await fetchLiveChannels(s);
      setLiveChannels((prev) => ({ ...prev, [s.id]: chans }));
      setChannelState((prev) => ({ ...prev, [s.id]: "ok" }));
      setLiveSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, channelCount: chans.length, channelState: "ok" } : x)));
      logFeedback(`操作 直播源 检测 完成: ${s.name} ${chans.length}个频道`);
      showToast(tf("checkDoneChannels", { v0: chans.length }));
    } catch {
      setChannelState((prev) => ({ ...prev, [s.id]: "fail" }));
      setLiveSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, channelState: "fail" } : x)));
      logFeedback(`操作 直播源 检测 失败: ${s.name}`);
      showToast(t("checkFailedSub"));
    }
  };

  const openEpg = async (s: LiveSource) => {
    logFeedback(`操作 直播源 节目单EPG 打开: ${s.name}`);
    if (!s.epg) {
      showToast(t("sourceNoEpg"));
      return;
    }
    setEpgLoading(true);
    setEpgModal({ source: s, programs: [] });
    try {
      const res = await fetchWithTimeout(proxyFetchUrl(s.epg, getGeneralProxyBase()), undefined, 3000);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const programs = parseEpgXml(await res.text());
      setEpgModal({ source: s, programs });
      logFeedback(`操作 直播源 节目单EPG 加载完成: ${s.name} ${programs.length}条`);
      if (programs.length === 0) showToast(t("noEpgData"));
    } catch {
      setEpgModal(null);
      showToast(t("epgFail"));
    } finally {
      setEpgLoading(false);
    }
  };

  const saveLiveSource = () => {
    if (!guardHydrated(t("save"))) return;
    const n = addName.trim();
    const m3u = addUrl.trim();
    if (!n || !m3u) {
      showToast(t("enterNameAndSub"));
      return;
    }
    if (!/^https?:\/\//i.test(m3u)) {
      showToast(t("subUrlScheme"));
      return;
    }
    if (liveSources.some((s) => normalizeUrlKey(s.m3u) === normalizeUrlKey(m3u))) {
      showToast(t("subAlreadyExists"));
      return;
    }
    logFeedback(`操作 直播源 新增添加 保存: ${n} ${m3u}`);
    setLiveSources((prev) => [...prev, { id: newId("live"), name: n, m3u, epg: addEpg.trim(), enabled: true }]);
    setShowAdd(false);
    setAddName("");
    setAddUrl("");
    setAddEpg("");
    showToast(t("liveAdded"));
  };

  const importFromText = (rawText: string, via = "粘贴") => {
    if (!guardHydrated(t("import"))) return;
    const raw = rawText.trim();
    if (!raw) {
      showToast(t("pasteM3uJsonFirst"));
      return;
    }
    // JSON 形状：走 TVBox 提取的直播分支；M3U 文本：整份当作一个订阅源（频道直接解析）
    try {
      const parsed = parseImportJson(raw);
      const { live } = extractTvboxSources(parsed);
      if (live.length === 0) {
        showToast(t("noLiveRecognized"));
        return;
      }
      const known = new Set(liveSources.map((s) => s.m3u));
      const merged = [...liveSources];
      let added = 0;
      live.forEach((it) => {
        if (known.has(it.m3u)) return;
        known.add(it.m3u);
        merged.push({ id: newId("live"), name: it.name, m3u: it.m3u, epg: it.epg, enabled: it.enabled });
        added += 1;
      });
      setLiveSources(merged);
      logFeedback(`操作 直播源 导入${via}: 新增${added}个 共${live.length}个`);
      setImportText("");
      setShowImport(false);
      showToast(added > 0 ? tf("importedLive", { v0: added }) : t("liveAllExist"));
      return;
    } catch {
      /* 不是 JSON，按 M3U 文本处理 */
    }
    const chans = parseM3u(raw);
    if (chans.length === 0) {
      showToast(t("noLiveRecognized"));
      return;
    }
    const id = newId("live");
    logFeedback(`操作 直播源 导入${via}M3U: ${chans.length}个频道`);
    setLiveSources((prev) => [...prev, { id, name: t("pastedM3u"), m3u: chans[0].url, epg: "", enabled: true, channelCount: chans.length, channelState: "ok" }]);
    setLiveChannels((prev) => ({ ...prev, [id]: chans }));
    setImportText("");
    setShowImport(false);
    showToast(tf("importedOneLive", { v0: chans.length }));
  };

  const importFromUrl = () => {
    if (!guardHydrated(t("add"))) return;
    const url = importUrl.trim();
    if (!url) {
      showToast(t("enterSubLink"));
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      showToast(t("subLinkScheme"));
      return;
    }
    if (liveSources.some((s) => normalizeUrlKey(s.m3u) === normalizeUrlKey(url))) {
      showToast(t("subAlreadyExists"));
      return;
    }
    let host = url;
    try {
      host = new URL(url).host;
    } catch {
      /* 用原链接作名字 */
    }
    logFeedback(`操作 直播源 导入URL链接添加订阅: ${host} ${url}`);
    setLiveSources((prev) => [...prev, { id: newId("live"), name: host, m3u: url, epg: "", enabled: true }]);
    setImportUrl("");
    setShowImport(false);
    showToast(t("liveAdded"));
  };

  const pickFile = async () => {
    if (!guardHydrated(t("chooseFileImport"))) return;
    try {
      const txt = await pickTextFile(["application/json", "text/plain", "audio/x-mpegurl", "*/*"]);
      if (txt === null) return;
      setImportText(txt);
      importFromText(txt, "选文件");
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  return (
    <View>
      <View style={styles.ops}>
        <Pressable style={[styles.opPrimary, !hydrated ? styles.opDisabled : null]} accessibilityLabel={t("addLive")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("addLive"))) return; logFeedback("操作 直播源 新增添加 打开"); setShowAdd(true); }}>

          <Feather name="plus" size={14} color={hydrated ? C.onPurple : C.disabledText} /><Text style={[styles.opPrimaryText, !hydrated ? styles.opDisabledText : null]}>{t("addLive")}</Text>
        </Pressable>
        <Pressable style={[styles.opGhost, !hydrated ? styles.opDisabled : null]} accessibilityLabel={t("import")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("import"))) return; logFeedback("操作 直播源 导入 打开点击"); setShowImport(true); }}>
          <Text style={[styles.opGhostText, !hydrated ? styles.opDisabledText : null]}>{t("import")}</Text>
        </Pressable>
        <Pressable
          style={[styles.opGhost, !hydrated ? styles.opDisabled : null]}
          accessibilityLabel={t("export")}
         
          accessibilityState={{ disabled: !hydrated }}
          onPress={() => { if (!guardHydrated(t("export"))) return; logFeedback(`操作 直播源 导出点击: ${liveSources.length}个源`); void shareJson(JSON.stringify(liveSources, null, 2), () => showToast(t("exportFailed"))); }}
        >
          <Text style={[styles.opGhostText, !hydrated ? styles.opDisabledText : null]}>{t("export")}</Text>
        </Pressable>
      </View>
      {liveSources.length === 0 ? (
        hydrated ? (
          <View style={styles.empty}>
            <Feather name="radio" size={38} color={C.muted} />
            <Text style={styles.emptyTitle}>{t("noLiveSources")}</Text>
            <Text style={styles.emptyDesc}>{t("noLiveHint")}</Text>
          </View>
        ) : (
          <View style={styles.empty}>
            <Text style={styles.emptyDesc}>{t("loadingText")}</Text>
          </View>
        )
      ) : (
        <View style={styles.card}>
          {liveSources.map((s) => {
            const st = channelState[s.id] || s.channelState;
            const isFav = liveFavorites.some((f: any) => f.m3u === s.m3u);
            return (
              <View key={s.id} style={styles.srcRow}>
                <View style={styles.srcMain}>
                  <Text style={styles.srcName} numberOfLines={1}>
                    {s.name}
                  </Text>
                  {expandableUrl(s.id, "", s.m3u)}
                  {expandableUrl(`${s.id}:epg`, "EPG：", s.epg || "")}
                  <Text style={styles.srcMeta}>
                    {st === "loading" ? t("liveChecking") : st === "fail" ? t("cannotRead") : typeof s.channelCount === "number" ? tf("liveChannels", { v0: s.channelCount }) : t("notChecked")}
                  </Text>
                </View>
                <View style={styles.srcActions}>
                  <Pressable style={styles.iconBtn} accessibilityLabel={t("play")} onPress={() => { logFeedback(`操作 直播源 播放: ${s.name}`); playLiveSource(s); }}>
                    <Feather name="play" size={16} color={C.text2} />
                  </Pressable>
                  <Pressable style={styles.iconBtn} accessibilityLabel={t("liveCheck")} accessibilityState={{ disabled: !hydrated }} onPress={() => void checkSource(s)}>
                    <Feather name="refresh-cw" size={16} color={hydrated ? C.text2 : C.disabledIcon} />
                  </Pressable>
                  <Pressable style={styles.iconBtn} accessibilityLabel={isFav ? t("unfavorite") : t("favorite")} accessibilityState={{ disabled: !hydrated }} onPress={() => toggleFavorite(s)}>
                    <Feather name="heart" size={17} color={isFav ? C.red : hydrated ? C.text2 : C.disabledIcon} />
                  </Pressable>
                  <Pressable style={styles.iconBtn} accessibilityLabel={t("epg")} onPress={() => void openEpg(s)}>
                    <Feather name="list" size={17} color={C.text2} />
                  </Pressable>
                  <Switch
                    value={!!s.enabled}
                   
                    accessibilityState={{ disabled: !hydrated }} onValueChange={() => { if (!guardHydrated(tf("enableAria", { v0: s.name }))) return; logFeedback(`操作 直播源 ${!s.enabled ? "启用" : "停用"}启停: ${s.name}=${!s.enabled ? "开" : "关"}`); setLiveSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : x))); }}
                    trackColor={{ false: C.switchOff, true: C.purple }}
                    thumbColor={C.onPurple}
                    accessibilityLabel={tf("enableAria", { v0: s.name })}
                  />
                  <Pressable style={styles.iconBtn} accessibilityLabel={t("deleteLiveSource")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("deleteLiveSource"))) return; logFeedback(`操作 直播源 删除 点击待确认: ${s.name}`); setDeleteTarget(s); }}>
                    <Feather name="trash-2" size={17} color={hydrated ? C.text2 : C.disabledIcon} />
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      )}
      {liveFavorites.length > 0 ? (
        <>
          <Text style={styles.subpageSection}>{t("liveFavorites")}</Text>
          <View style={styles.card}>
            {liveFavorites.map((f: any, i: number) => (
              <Pressable key={`${f.m3u}-${i}`} style={styles.favRow} accessibilityLabel={f.name} onPress={() => { logFeedback(`操作 直播 收藏频道行播放: ${f.name}`); playLiveChannel({ name: f.name, url: f.m3u, logo: f.logo || "", group: f.group || "", tvgId: "" }); }}>
                <Feather name="heart" size={14} color={C.red} />
                <Text style={styles.favName} numberOfLines={1}>
                  {f.name}
                </Text>
                <Feather name="play" size={14} color={C.purpleBright} />
              </Pressable>
            ))}
          </View>
        </>
      ) : null}
      {liveRecent.length > 0 ? (
        <>
          <Text style={styles.subpageSection}>{t("liveRecent")}</Text>
          <View style={styles.card}>
            {liveRecent.map((r: any, i: number) => (
              <Pressable key={`${r.m3u}-${i}`} style={styles.favRow} accessibilityLabel={r.name} onPress={() => { logFeedback(`操作 直播 最近频道行播放: ${r.name}`); playLiveChannel({ name: r.name, url: r.m3u, logo: r.logo || "", group: r.group || "", tvgId: "" }); }}>
                <Feather name="clock" size={14} color={C.muted} />
                <Text style={styles.favName} numberOfLines={1}>
                  {r.name}
                </Text>
                <Feather name="play" size={14} color={C.purpleBright} />
              </Pressable>
            ))}
          </View>
        </>
      ) : null}

      <Sheet visible={showAdd} title={t("addLive")} closeLabel={t("close")} onClose={() => setShowAdd(false)}>
        <TextInput style={styles.textInputFull} value={addName} onChangeText={setAddName} placeholder={t("sourceName")} placeholderTextColor={C.muted} accessibilityLabel={t("sourceName")} editable={hydrated} />
        <TextInput style={styles.textInputFull} value={addUrl} onChangeText={setAddUrl} placeholder={t("m3uUrl")} placeholderTextColor={C.muted} accessibilityLabel={t("m3uUrl")} autoCapitalize="none" autoCorrect={false} editable={hydrated} />
        <TextInput style={styles.textInputFull} value={addEpg} onChangeText={setAddEpg} placeholder={t("epgUrlOptional")} placeholderTextColor={C.muted} accessibilityLabel={t("epgUrlLabel")} autoCapitalize="none" autoCorrect={false} editable={hydrated} />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("save")} accessibilityState={{ disabled: !hydrated }} onPress={saveLiveSource}>
          <Text style={styles.primaryBtnText}>{t("save")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={showImport} title={t("importLive")} closeLabel={t("close")} onClose={() => setShowImport(false)}>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("chooseFileImport")} accessibilityState={{ disabled: !hydrated }} onPress={() => void pickFile()}>

          <Text style={styles.primaryBtnText}>{t("chooseFileImport")}</Text>
        </Pressable>
        <View style={styles.fieldRow}>
          <TextInput style={styles.textInput} value={importUrl} onChangeText={setImportUrl} placeholder={t("m3uSubUrl")} placeholderTextColor={C.muted} accessibilityLabel={t("m3uSubUrl")} autoCapitalize="none" autoCorrect={false} editable={hydrated} />
          <Pressable style={styles.fieldBtn} accessibilityLabel={t("add")} accessibilityState={{ disabled: !hydrated }} onPress={importFromUrl}>
            <Text style={styles.fieldBtnText}>{t("add")}</Text>
          </Pressable>
        </View>
        <TextInput
          style={[styles.textInputFull, styles.textArea]}
          value={importText}
          onChangeText={setImportText}
          placeholder={t("pasteM3uJsonText")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("pasteM3uJsonText")}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          editable={hydrated}
        />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("import")} accessibilityState={{ disabled: !hydrated }} onPress={() => importFromText(importText)}>

          <Text style={styles.primaryBtnText}>{t("import")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={epgModal !== null} title={t("epg")} closeLabel={t("close")} onClose={() => setEpgModal(null)}>
        {epgLoading ? (
          <Text style={styles.confirmText}>{t("loadingText")}</Text>
        ) : !epgModal || epgModal.programs.length === 0 ? (
          <Text style={styles.confirmText}>{t("noEpgData")}</Text>
        ) : (
          epgModal.programs.map((p, i) => {
            const d = new Date(p.start);
            const hh = String(d.getHours()).padStart(2, "0");
            const mm = String(d.getMinutes()).padStart(2, "0");
            const now = Date.now();
            const isNow = p.start <= now && now < p.stop;
            return (
              <View key={i} style={[styles.epgRow, isNow ? styles.epgRowNow : null]}>
                <Text style={styles.epgTime}>
                  {hh}:{mm}
                </Text>
                <View style={styles.epgMain}>
                  <Text style={styles.epgTitle} numberOfLines={1}>
                    {p.title || "—"}
                  </Text>
                  <Text style={styles.epgChannel} numberOfLines={1}>
                    {p.channel}
                  </Text>
                </View>
                {isNow ? <Text style={styles.epgNow}>{t("nowPlaying")}</Text> : null}
              </View>
            );
          })
        )}
      </Sheet>

      <Sheet visible={deleteTarget !== null} title={t("deleteLiveSource")} closeLabel={t("close")} onClose={() => setDeleteTarget(null)}>
        <Text style={styles.confirmText}>{tf("deleteConfirmName", { v0: deleteTarget?.name || "" })}</Text>
        <Pressable
          style={styles.primaryBtn}
          accessibilityLabel={t("confirmDelete")}
         
          accessibilityState={{ disabled: !hydrated }}
          onPress={() => {
            if (!guardHydrated(t("confirmDelete"))) return;
            if (deleteTarget) { const idx = liveSources.findIndex((s) => s.id === deleteTarget.id); const removed = deleteTarget; logFeedback(`操作 直播源 删除确认: ${removed.name}`); setLiveSources((prev) => prev.filter((s) => s.id !== removed.id)); showToast(t("liveDeleted"), "info", { label: t("undoAction"), onPress: () => { logFeedback(`操作 直播源 撤销删除 undo: ${removed.name}`); setLiveSources((prev) => restoreAt(prev, removed, idx, (x) => normalizeUrlKey(x.m3u))); } }); }
            setDeleteTarget(null);
          }}
        >
          <Text style={styles.primaryBtnText}>{t("confirmDelete")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("cancel")} onPress={() => { logFeedback(`操作 直播源 删除 取消: ${deleteTarget?.name || ""}`); setDeleteTarget(null); }}>
          <Text style={styles.ghostBtnText}>{t("cancel")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}

// ================= TVBox 配置订阅 =================

export function TvboxPage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, videoSources, setVideoSources, liveSources, setLiveSources, tvboxSubs, setTvboxSubs, showToast } = ctx;
  // 水合未完成时订阅清单未知：显加载态，不下无订阅结论
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [paste, setPaste] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const guardHydrated = (label: string) => {
    if (hydrated) return true;
    logFeedback(`操作 TVBox ${label} 禁用点击不可操作：数据加载失败或未完成（partial/unknown）暂不可操作`);
    showToast(t("loadFailedRetryLater"));
    return false;
  };

  // 合并导入：按 api / m3u 去重，保留已有启停状态
  const mergeSources = (videoIn: Array<{ name: string; api: string; enabled: boolean }>, live: Array<{ name: string; m3u: string; epg: string; enabled: boolean }>) => {
    // http 视频源导入拒绝（CR-20261219-import-http-reject，导入/同步同口径）
    const seenV = new Set(videoSources.map((x) => normalizeUrlKey(x.api)));
    const video = videoIn.filter((s) => !isHttpApi(s.api));
    // 存量已有同址 http 不重复计拒绝（同步重复操作不反复报错，L3）
    const rejectedHttp = videoIn.filter((s) => isHttpApi(s.api) && !seenV.has(normalizeUrlKey(s.api))).length;
    const newVideo = video.filter((s) => { const k = normalizeUrlKey(s.api); if (seenV.has(k)) return false; seenV.add(k); return true; });
    const seenL = new Set(liveSources.map((x) => normalizeUrlKey(x.m3u)));
    const newLive = live.filter((s) => { const k = normalizeUrlKey(s.m3u); if (seenL.has(k)) return false; seenL.add(k); return true; });
    if (newVideo.length > 0) setVideoSources([...videoSources, ...newVideo.map((s) => ({ id: newId("video"), name: s.name, api: s.api, enabled: s.enabled }))]);
    if (newLive.length > 0) setLiveSources([...liveSources, ...newLive.map((s) => ({ id: newId("live"), name: s.name, m3u: s.m3u, epg: s.epg, enabled: s.enabled }))]);
    return { addedVideo: newVideo.length, addedLive: newLive.length, rejectedHttp };
  };

  const importFromText = (rawText: string, recordSub?: { url: string; name: string }, via = "粘贴") => {
    if (!guardHydrated(t("importTvbox"))) return;
    const raw = rawText.trim();
    if (!raw) {
      showToast(t("pasteJsonFirst"));
      return;
    }
    if (/^https?:\/\//i.test(raw)) {
      showToast(t("pasteIsLink"));
      return;
    }
    try {
      const parsed = parseImportJson(raw);
      const { video, live } = extractTvboxSources(parsed);
      if (video.length === 0 && live.length === 0) {
        showToast(t("noTvboxSources"));
        return;
      }
      const mergedCounts = mergeSources(video, live);
      logFeedback(`操作 TVBox 导入${via}: 视频源${video.length}个 直播源${live.length}个 新增视频${mergedCounts.addedVideo}个 新增直播${mergedCounts.addedLive}个 拒绝http源${mergedCounts.rejectedHttp}个`);
      if (recordSub) {
        setTvboxSubs((prev) => (prev.some((s) => normalizeUrlKey(s.url) === normalizeUrlKey(recordSub.url)) ? prev : [...prev, { id: `sub-${Date.now()}`, url: recordSub.url, name: recordSub.name, addedAt: new Date().toISOString() }]));
      }
      setPaste("");
      setImportOpen(false);
      if (mergedCounts.rejectedHttp > 0 && mergedCounts.addedVideo === 0) showToast(tf("httpImportRejected", { v0: mergedCounts.rejectedHttp }) + (mergedCounts.addedLive > 0 ? tf("liveSuffix", { v0: mergedCounts.addedLive }) : ""), "error");
      else if (mergedCounts.rejectedHttp > 0) showToast(tf("importedWithHttpRejected", { v0: mergedCounts.addedVideo, v1: mergedCounts.rejectedHttp }) + (mergedCounts.addedLive > 0 ? tf("liveSuffix", { v0: mergedCounts.addedLive }) : ""), "error");
      else showToast(tf("importedVideoLive", { v0: mergedCounts.addedVideo, v1: mergedCounts.addedLive > 0 ? tf("liveSuffix", { v0: mergedCounts.addedLive }) : "" }));
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  const importFromUrl = async () => {
    if (!guardHydrated(t("importFromUrl"))) return;
    const u = url.trim();
    if (!u) {
      showToast(t("enterConfigUrl"));
      return;
    }
    if (!/^https?:\/\//i.test(u)) {
      showToast(t("configLinkScheme"));
      return;
    }
    try {
      const res = await fetchWithTimeout(u);
      if (!res.ok) {
        showToast(t("importUrlFail"));
        return;
      }
      const text = await res.text();
      let host = u;
      try {
        host = new URL(u).host;
      } catch {
        /* 用原链接作名字 */
      }
      importFromText(text, { url: u, name: host }, `URL链接 ${u}`);
      setUrl("");
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("cannotReadLink") }));
    }
  };

  const pickFile = async () => {
    if (!guardHydrated(t("chooseTvboxFile"))) return;
    try {
      const txt = await pickTextFile();
      if (txt === null) return;
      setPaste(txt);
      importFromText(txt, undefined, "选文件");
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  const syncSub = async (sub: TvboxSub) => {
    if (!guardHydrated(t("syncSub"))) return;
    logFeedback(`操作 TVBox 同步订阅 开始: ${sub.name} ${sub.url}`);
    try {
      const res = await fetchWithTimeout(sub.url);
      if (!res.ok) {
        showToast(t("syncUrlFail"));
        return;
      }
      const parsed = parseImportJson(await res.text());
      const { video, live } = extractTvboxSources(parsed);
      const { addedVideo, addedLive, rejectedHttp } = mergeSources(video, live);
      logFeedback(`操作 TVBox 同步订阅 完成: ${sub.name} ${sub.url} 新增视频${addedVideo}个 新增直播${addedLive}个 拒绝http源${rejectedHttp}个`);
      if (rejectedHttp > 0 && addedVideo === 0) showToast(tf("httpImportRejected", { v0: rejectedHttp }) + (addedLive > 0 ? tf("liveSuffix", { v0: addedLive }) : ""), "error");
      else if (rejectedHttp > 0) showToast(tf("importedWithHttpRejected", { v0: addedVideo, v1: rejectedHttp }) + (addedLive > 0 ? tf("liveSuffix", { v0: addedLive }) : ""), "error");
      else showToast(addedVideo > 0 || addedLive > 0 ? tf("syncedVideoLive", { v0: addedVideo, v1: addedLive > 0 ? tf("liveSuffix", { v0: addedLive }) : "" }) : t("alreadyLatestNoNew"));
    } catch (e: any) {
      showToast(tf("syncFail", { v0: e.message || t("cannotReadLink") }));
    }
  };

  return (
    <View>
      <View style={[styles.card, styles.cardPad]}>
        <Text style={styles.settingRowLabel}>{t("menuTvbox")}</Text>
        <Text style={styles.settingRowDesc}>{t("tvboxIntroText")}</Text>
      </View>
      <Pressable style={styles.primaryBtn} accessibilityLabel={t("importTvbox")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("importTvbox"))) return; logFeedback("操作 TVBox 导入 打开点击"); setImportOpen(true); }}>

        <Text style={styles.primaryBtnText}>{t("importTvbox")}</Text>
      </Pressable>
      {tvboxSubs.length === 0 ? (
        hydrated ? (
          <View style={styles.empty}>
            <Feather name="folder" size={38} color={C.muted} />
            <Text style={styles.emptyTitle}>{t("noSubscriptions")}</Text>
            <Text style={styles.emptyDesc}>{t("noSubHint")}</Text>
          </View>
        ) : (
          <View style={styles.empty}>
            <Text style={styles.emptyDesc}>{t("loadingText")}</Text>
          </View>
        )
      ) : (
        <View style={styles.card}>
          {tvboxSubs.map((sub) => (
            <View key={sub.id} style={styles.srcRow}>
              <View style={styles.srcMain}>
                <Text style={styles.srcName} numberOfLines={1}>
                  {sub.name}
                </Text>
                <Pressable onPress={() => { logFeedback(`操作 TVBox 展开地址点击: ${sub.url}`); setExpandedId(expandedId === sub.id ? null : sub.id); }} accessibilityLabel={sub.url}>
                  <Text style={styles.srcUrl} numberOfLines={expandedId === sub.id ? undefined : 1}>
                    {expandedId === sub.id ? sub.url : shortSourceUrl(sub.url)}
                  </Text>
                </Pressable>
              </View>
              <View style={styles.srcActions}>
                <Pressable style={styles.iconBtn} accessibilityLabel={t("syncSub")} accessibilityState={{ disabled: !hydrated }} onPress={() => void syncSub(sub)}>
                  <Feather name="refresh-cw" size={16} color={hydrated ? C.text2 : C.disabledIcon} />
                </Pressable>
                <Pressable style={styles.iconBtn} accessibilityLabel={t("deleteSub")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("deleteSub"))) return; logFeedback(`操作 TVBox 删除订阅 点击待确认: ${sub.name} ${sub.url}`); setDeleteId(sub.id); }}>
                  <Feather name="trash-2" size={17} color={hydrated ? C.text2 : C.disabledIcon} />
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      )}

      <Sheet visible={importOpen} title={t("importTvbox")} closeLabel={t("close")} onClose={() => setImportOpen(false)}>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("chooseTvboxFile")} accessibilityState={{ disabled: !hydrated }} onPress={() => void pickFile()}>

          <Text style={styles.primaryBtnText}>{t("chooseTvboxFile")}</Text>
        </Pressable>
        <View style={styles.fieldRow}>
          <TextInput style={styles.textInput} value={url} onChangeText={setUrl} placeholder={t("configUrlOpt")} placeholderTextColor={C.muted} accessibilityLabel={t("configUrl")} autoCapitalize="none" autoCorrect={false} editable={hydrated} />
          <Pressable style={styles.fieldBtn} accessibilityLabel={t("importFromUrl")} accessibilityState={{ disabled: !hydrated }} onPress={() => void importFromUrl()}>
            <Text style={styles.fieldBtnText}>{t("importFromUrl")}</Text>
          </Pressable>
        </View>
        <TextInput
          style={[styles.textInputFull, styles.textArea]}
          value={paste}
          onChangeText={setPaste}
          placeholder={t("pasteJsonText")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("pasteJsonText")}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          editable={hydrated}
        />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("importJson")} accessibilityState={{ disabled: !hydrated }} onPress={() => importFromText(paste)}>

          <Text style={styles.primaryBtnText}>{t("importJson")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={deleteId !== null} title={t("deleteSub")} closeLabel={t("close")} onClose={() => setDeleteId(null)}>
        <Text style={styles.confirmText}>{t("subDeleteBody")}</Text>
        <Pressable
          style={styles.primaryBtn}
          accessibilityLabel={t("confirmDelete")}
         
          accessibilityState={{ disabled: !hydrated }}
          onPress={() => {
            if (!guardHydrated(t("confirmDelete"))) return;
            const idx = tvboxSubs.findIndex((s) => s.id === deleteId);
            const removed = tvboxSubs[idx];
            logFeedback(`操作 TVBox 删除订阅 确认: ${removed?.name || ""} ${removed?.url || ""}`);
            setTvboxSubs(tvboxSubs.filter((s) => s.id !== deleteId));
            setDeleteId(null);
            showToast(t("subDeletedKept"), "info", removed ? { label: t("undoAction"), onPress: () => { logFeedback(`操作 TVBox 撤销删除订阅 undo: ${removed.name}`); setTvboxSubs((prev) => restoreAt(prev, removed, idx, (x) => normalizeUrlKey(x.url))); } } : undefined);
          }}
        >
          <Text style={styles.primaryBtnText}>{t("confirmDelete")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("cancel")} onPress={() => { logFeedback("操作 TVBox 删除订阅 取消"); setDeleteId(null); }}>
          <Text style={styles.ghostBtnText}>{t("cancel")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
  ops: { flexDirection: "row", gap: 8, marginBottom: 12 },
  diagOps: { flexDirection: "row", gap: 8, marginBottom: 12 },
  opPrimary: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 14, paddingVertical: 9, minHeight: 44, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 5 },
  opPrimaryText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  opGhost: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9, minHeight: 44, justifyContent: "center" },
  opGhostText: { color: C.ghostText, fontSize: 13 },
  diagBtn: { flex: 1, backgroundColor: C.diagBtnBg, borderWidth: 1, borderColor: C.diagBtnBorder, borderRadius: 999, overflow: "hidden", paddingHorizontal: 14, paddingVertical: 9, minHeight: 44, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 5 },
  diagBtnText: { color: C.diagBtnText, fontSize: 13, fontWeight: "600" },
  opDisabled: { backgroundColor: C.disabledBg, borderWidth: 1, borderColor: C.disabledBorder },
  opDisabledText: { color: C.disabledText },
  card: { backgroundColor: C.surface, borderRadius: 14, overflow: "hidden" },
  cardPad: { padding: 14 },
  srcRow: { flexDirection: "column", alignItems: "stretch", paddingHorizontal: 14, paddingVertical: 10, gap: 2, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border },
  srcMain: { flex: 1 },
  srcNameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  srcName: { color: C.text, fontSize: 14, fontWeight: "600", flexShrink: 1 },
  badge: { fontSize: 11, borderRadius: 6, paddingHorizontal: 5, paddingVertical: 1, overflow: "hidden" },
  badgeDefault: { backgroundColor: C.purple, color: C.onPurple },
  badgeAdult: { backgroundColor: C.dangerBg, color: C.onPurple },
  srcUrl: { color: C.muted, fontSize: 13, marginTop: 3 },
  srcMeta: { color: C.muted, fontSize: 13, marginTop: 3 },
  diagResult: { color: C.muted, fontSize: 12, marginTop: 4, fontWeight: "600" },
  srcActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2 },
  iconBtn: { width: 38, height: 44, alignItems: "center", justifyContent: "center" },
  iconBtnText: { color: C.text2, fontSize: 15 },
  starOn: { color: C.amber },
  starOff: { color: C.muted },
  heartOn: { color: C.red },
  empty: { alignItems: "center", marginTop: 48, paddingHorizontal: 32 },
  emptyIcon: { fontSize: 36, marginBottom: 12 },
  emptyTitle: { color: C.text, fontSize: 15, fontWeight: "600", textAlign: "center" },
  emptyDesc: { color: C.muted, fontSize: 13, textAlign: "center", marginTop: 8 },
  primaryBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 20, paddingVertical: 12, marginTop: 12, minHeight: 44, justifyContent: "center", alignItems: "center" },
  primaryBtnText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  ghostBtn: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, marginTop: 10, minHeight: 44, justifyContent: "center", alignItems: "center" },
  ghostBtnText: { color: C.ghostText, fontSize: 14, fontWeight: "600" },
  textInput: { flex: 1, backgroundColor: C.surface2, borderRadius: 14, color: C.text, fontSize: 14, paddingHorizontal: 12, paddingVertical: 10, minHeight: 44 },
  textInputFull: { backgroundColor: C.surface2, borderRadius: 14, color: C.text, fontSize: 14, paddingHorizontal: 12, paddingVertical: 10, marginTop: 10, minHeight: 44 },
  textArea: { minHeight: 96, textAlignVertical: "top" },
  fieldRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  fieldBtn: { backgroundColor: C.purple, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 11, minHeight: 44, justifyContent: "center" },
  fieldBtnText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  confirmText: { color: C.text2, fontSize: 14, lineHeight: 20 },
  settingRowLabel: { color: C.text, fontSize: 15 },
  settingRowDesc: { color: C.muted, fontSize: 13, marginTop: 3, lineHeight: 17 },
  subpageSection: { color: C.muted, fontSize: 13, marginTop: 16, marginBottom: 8 },
  favRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, minHeight: 52, gap: 10 },
  favIcon: { color: C.red, fontSize: 15 },
  favName: { color: C.text, fontSize: 14, flex: 1 },
  favPlay: { color: C.purpleBright, fontSize: 14 },
  epgRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  epgRowNow: { backgroundColor: C.accentTint, borderRadius: 8, paddingHorizontal: 6 },
  epgTime: { color: C.text2, fontSize: 13, width: 46 },
  epgMain: { flex: 1 },
  epgTitle: { color: C.text, fontSize: 14 },
  epgChannel: { color: C.muted, fontSize: 13, marginTop: 2 },
  epgNow: { color: C.accentText, fontSize: 13 },
});
