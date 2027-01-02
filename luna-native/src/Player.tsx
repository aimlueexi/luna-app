// 播放器（全屏层，expo-video）：顶栏微标签、底部控制行、自定义进度条、四 sheet、
// 手势（单击/双击±10/长按2倍速/亮度遮罩/音量/横滑进度，PanResponder 实现）、
// 3 秒自动隐藏、锁屏两步解锁、缓冲/慢缓冲、错误层一键最快源、播完下一集、
// 直播模式、历史写入与续播、外挂字幕覆盖层（.srt 经 srtToVtt 转码后自渲染）。
// 移植自 luna-prototype 播放器（hls.js 部分由 expo-video 原生 HLS 对应）。

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, Animated, AppState, BackHandler, Dimensions, PanResponder, Pressable, ScrollView, StatusBar, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isPictureInPictureSupported, useVideoPlayer, VideoView } from "expo-video";
import * as ScreenOrientation from "expo-screen-orientation";
import * as Brightness from "expo-brightness";
import * as NavigationBar from "expo-navigation-bar";
import { isLandscapeOrientation, orientationController } from "./orientation";
import { classifyGesture, scrubDeltaSeconds, verticalGestureDelta } from "./playerGesture";
import {
  episodeRangeLabel,
  fetchWithTimeout,
  formatPlayerTime,
  formatSpeedLabel,
  getEpisodePage,
  getGeneralProxyBase,
  getHlsProxyBase,
  isM3u8Url,
  isTestSource,
  normalizeQuality,
  normalizeUrlKey,
  qualityTierHeight,
  proxyFetchUrl,
  resolveHlsUrl,
  isCurrentSource,
  sourcePickable,
  parseVttCues,
  srtToVtt,
  type SubtitleCue,
  type VideoItem,
  type VideoSource,
} from "./data";
import type { LangCode } from "./i18n";
import { BelowSection } from "./BelowSection";
import { candidateGateStreamMs, fastestOtherSource, type ProbeResult } from "./probe";
import { Sheet, backGuardOpen, pushBackGuard, pushLandscapeBackGuard } from "./Sheet";
import { logFeedback } from "./feedbackLog";
import { SourcesSheetBody } from "./SourcesSheet";
import { PlaybackFailureActions, belowSectionsForPhase, failedContentHeight, failureLayout, playerLayout, type PlaybackBusyAction } from "./PlaybackFailure";
import { useThemeTokens, type ThemeTokens } from "./theme";
import { bottomBarMetrics, landscapeVideoGeometry, playerGeometry } from "./landscapeLayout";
import { autoSwitchDecision, bufferLogTransition, classifyPlayErrorKind, createBufferLogState, flushBufferLog, foregroundResumeDecision, freezePositionIntent, isSearchCircuitOpen, isUnsupportedSearch, playHealthTierForSource, registerForegroundStateHandler, gateDecision, playbackPhase, positionToApply, seekDecision, sourceSpinnerVisible, type BufferLogState, type HealthLedger } from "./playbackResolve";
import { buildPlayerMeta } from "./playerMeta";


// 首次打开播放器的手势提示：每个 App 会话只弹一次（与原型一致）
let sessionHintShown = false;

// 状态栏口径按原型：控件态无状态栏，横屏恒隐；竖屏控件隐时恢复
export function statusBarHidden(opts: { landscape: boolean; controlsVisible: boolean }): boolean {
  return opts.landscape || opts.controlsVisible;
}
export function maskSubtitleUrl(raw: string): string {
  try {
    const u = new URL(String(raw || "").trim());
    return `${u.protocol}//${u.host}/…`;
  } catch { return raw ? "…" : ""; }
}
// 时长未知只显已播，不双 00:00
export function formatPlayerTimeRange(current: number, duration: number): string {
  const cur = formatPlayerTime(current);
  return typeof duration === "number" && Number.isFinite(duration) && duration > 0
    ? `${cur} / ${formatPlayerTime(duration)}` : cur;
}

// 自动切源双阶段等待毫秒数：未出画面起播阶段默认 8000，出画面后
// 中途持续缓冲阶段默认 15000；仅测试可注入改小
let firstFrameSwitchMs = 8000;
export const __setFirstFrameSwitchMsForTest = (ms: number) => {
  firstFrameSwitchMs = ms;
};
let bufferSwitchMs = 15000;
export const __setBufferSwitchMsForTest = (ms: number) => {
  bufferSwitchMs = ms;
};

// 慢缓冲提示等待毫秒数（默认 8000）；仅测试可注入改小，避免用例真实等待
let slowBufferMs = 8000;
export const __setSlowBufferMsForTest = (ms: number) => {
  slowBufferMs = ms;
};

export type PlayerPrefs = {
  autoPlay: boolean;
  loopSingle: boolean;
  quality: string;
  speed: number;
  subtitles: boolean;
  subtitleUrl: string;
  aspect?: "fit" | "fill";
};

export function PlayerPage({
  item,
  launchTick,
  resolveStartedAt,
  resolveAttemptId,
  selectedEpisode,
  setSelectedEpisode,
  lang,
  t,
  tf,
  prefs,
  setQuality,
  setSpeed,
  setAspect,
  videoSources,
  adultFilter,
  hideAdultSource,
  probes,
  probe,
  resumePosition,
  related,
  onClose,
  onSwitchSource,
  onSwitchFastest,
  onAutoSwitch,
  onPlaybackError,
  onPlaybackOk,
  switchFastestDisabled,
  switchFastestHidden,
  accessibilityHidden,
  onProgress,
  onEndedMark,
  onEpisodePlayed,
  onOpenRelated,
  onGestureHintShown,
  qosEnabled,
  onQosEvent,
  showToast,
  myWatchlist,
  onToggleWatchlist,
  getHealthLedger,
}: {
  item: VideoItem;
  // App 每次 launch 递增：同源同地址重试也强制 replace+清错误态
  launchTick?: number;
  // 第六批①E：取址开始时刻/attempt（resolver 落定传入），首帧行
  // 带 attempt 与取址到首帧总耗时，点卡到首帧可直接从日志算
  resolveStartedAt?: number;
  resolveAttemptId?: number;
  selectedEpisode: number;
  setSelectedEpisode: (n: number) => void;
  lang: LangCode;
  t: (key: string) => string;
  tf: (key: string, vars: Record<string, any>) => string;
  prefs: PlayerPrefs;
  setQuality: (q: string) => void;
  setSpeed: (s: number) => void;
  setAspect?: (a: "fit" | "fill") => void;
  videoSources: VideoSource[];
  adultFilter: boolean;
  hideAdultSource: boolean;
  probes: Record<string, ProbeResult>;
  probe: (title: string, force?: boolean) => void;
  resumePosition: number;
  related: VideoItem[];
  onClose: () => void;
  onSwitchSource: (src: VideoSource, resumeSeconds?: number, fromFailed?: boolean) => void;
  onSwitchFastest?: (resumeSeconds: number) => void;
  // M1：报错/缓冲自动切源走 App resolver 换源池（排除已试源），
  // 不再只靠探活选单个最快源；无此回调时回落探活单源旧路径
  onAutoSwitch?: (resumeSeconds: number, excludeApis: string[]) => void;
  // CR-20261231 播放失败落账：error 实证类报 App 健康账（源+host
  // 双记）；首帧成功报半开清账。直播不报（断流重连口径不变）
  onPlaybackError?: (info: {
    api?: string; playUrl: string; errorKind: string;
    attemptId?: string; scope?: "episode" | "source";
  }) => void;
  onPlaybackOk?: (info: { api?: string; playUrl: string }) => void;
  switchFastestDisabled?: boolean;
  switchFastestHidden?: boolean;
  accessibilityHidden?: boolean;
  onProgress: (pct: number, current: number, minutesLeft: number) => void;
  onEndedMark: () => void;
  onEpisodePlayed: (ep: number) => void;
  onOpenRelated: (item: VideoItem) => void;
  onGestureHintShown: () => void;
  qosEnabled?: boolean;
  onQosEvent?: (kind: "start" | "buffer" | "error", ms?: number) => void;
  showToast: (msg: string) => void;
  myWatchlist?: string[];
  onToggleWatchlist?: (id: string, item?: VideoItem) => void;
  // 轮3 L2：gate 候选计数读最新健康账（getter 防计时闭包旧账），
  // 排除播放/搜索熔断、不支持搜索与测试源，与换源池同口径
  getHealthLedger?: () => HealthLedger;
}) {
  void setQuality;
  void switchFastestDisabled; void switchFastestHidden; void onSwitchFastest;
  const C = useThemeTokens();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // 小屏紧凑档同骨架（整改3：英文 "Subtitles" 撑宽文字钮，
  // 360 合计 364.6>360、390 非紧凑档约 398.6 同溢出；紧凑档
  // 文字 min36+字号 12，长标签语言 430 宽内也走紧凑档，
  // 中文 390 基线不变，触摸高仍 44）
  const compactControls = windowWidth < 387 || (windowWidth < 430 && t("subtitleLabel").length > 4);
  // bottom paddingBottom=4+(横屏?ib:0)（与
  // bottomBarMetrics.bottomPad 同口径）。styles 在 orient 常量之前，
  // 方向以窗口宽高判定并入 deps，旋转即更新（防 TDZ/不更新）。
  const windowLandscape = windowWidth > windowHeight;
  // 布局横屏判定 layoutLandscape 在 orient/desiredLandscape 定义
  // 之后（复合判定须同时读窗口与意图，见下方）。
  const styles = useMemo(
    () => makeStyles(C, 6 + insets.top, 4 + (windowLandscape ? Math.max(0, insets.bottom || 0) : 0), insets.left, insets.right, compactControls),
    [C, insets.top, insets.bottom, insets.left, insets.right, compactControls, windowLandscape],
  );
  const player = useVideoPlayer(null, (p: any) => {
    p.timeUpdateEventInterval = 0.5;
  });
  const videoViewRef = useRef<any>(null);

  // 有分集表只认目标集地址（Low2 空位=该集不可播，不得回落
  // videoUrl 播错集）；无分集表单片才认 videoUrl
  const streamUrl = item.episodeUrls && item.episodeUrls.length > 0
    ? item.episodeUrls[selectedEpisode - 1] || ""
    : item.videoUrl || "";
  // H1：播放身份含源与流地址——同 vod_id（item.id/cmsId 不变）切源
  // 时错误/缓冲/播完态必须随新源重置，不得残留旧源错误层
  const playIdentity = `${item.id}|${item.cmsSourceApi || ""}|${streamUrl}`;
  const isLive = String(item.id || "").startsWith("live-") || item.category === "直播";
  const isDrama = !isLive && (item.episodes || 1) > 1;

  const [isPlaying, setIsPlaying] = useState(true);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [brightness, setBrightness] = useState(1);
  const [gestureHud, setGestureHud] = useState<any>(null);
  const [hasFrameKey, setHasFrameKey] = useState("");
  const [frameSeenKey, setFrameSeenKey] = useState("");
  const [scrubbing, setScrubbing] = useState(false);
  // M1：scrubbing 同步真值。Pressable 桥接下 onPressOut 是
  // deactivate（默认 minPressDuration 130ms 延迟、底栏卸载时被
  // Pressability.reset 吞掉），不能只靠它清状态；move 守卫与
  // 各清路径都以此 ref 为准，与 state 同步写。
  const scrubbingRef = useRef(false);
  const clearScrubbing = () => {
    scrubbingRef.current = false;
    setScrubbing(false);
  };
  const [scrubTime, setScrubTime] = useState(0);
  const [seekIndicator, setSeekIndicator] = useState<any>(null);
  const [fastForward, setFastForward] = useState(false);
  const [orient, setOrient] = useState(() => orientationController.getSnapshot());
  const orientPending = orient.pending;
  // S13：pending 同步真值直读控制器（state 落定前同 tick 直达
  // handler 也须被守卫拦下，不只靠 disabled 属性）
  const orientPendingNow = () => orientationController.getSnapshot().pending;
  const landscape = orient.landscape;
  const desiredLandscape = orient.desired;
  // CR-20270101 第五批几何根治+整改轮2 M1：布局横屏 = 窗口横屏
  // 且意图横屏（复合判定）。窗口横屏是必要条件——退横锁先确认、
  // 窗口未落定时不提前翻竖屏布局进横屏画布的反面（进横窗口未
  // 落定不套横屏布局）；意图横屏也是必要条件——分屏/折叠宽窗
  // （desired 竖、窗口宽>高）不得隐藏下方区/套横屏 videoZone/
  // 套 screen 几何。退横过渡期 desired 已竖、窗口仍横，布局先
  // 翻竖（横躺帧）由下方 armed 遮罩覆盖到窗口落定，不裸露。
  const layoutLandscape = windowLandscape && desiredLandscape;
  // 过渡遮罩保持到窗口落定：pending 期盖旋转过程；锁已确认但
  // 窗口方向与目标不一致时继续盖（armed 记本轮过渡在途），
  // 窗口与目标一致即撤。armed 只由 pending 置位——分屏/折叠屏
  // 宽窗与 desired 天然不一致时不误盖；窗口迟迟不落定（锁成功
  // 但系统未旋转）3 秒安全阀撤罩，布局随窗口本就同向不横躺，
  // 不让遮罩永久盖住画面。
  const [transitionMaskArmed, setTransitionMaskArmed] = useState(false);
  useEffect(() => {
    if (orient.pending) { setTransitionMaskArmed(true); return; }
    if (windowLandscape === desiredLandscape) { setTransitionMaskArmed(false); return; }
    if (!transitionMaskArmed) return;
    const timer = setTimeout(() => setTransitionMaskArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [orient.pending, windowLandscape, desiredLandscape, transitionMaskArmed]);
  const showTransitionMask = orient.pending || (transitionMaskArmed && windowLandscape !== desiredLandscape);
  const { fontScale } = useWindowDimensions();
  const [bottomBarHeight, setBottomBarHeight] = useState(0);
  const [zoneHeight, setZoneHeight] = useState(0);
  const belowScrollRef = useRef<any>(null);
  const belowOffsetRef = useRef(0);
  const [descExpanded, setDescExpanded] = useState(false);
  const [sheet, setSheet] = useState<null | "more" | "speed" | "episodes" | "sources" | "subtitles">(null);
  const [episodeDrawerNotice, setEpisodeDrawerNotice] = useState(false);
  const [subtitlesOn, setSubtitlesOn] = useState(prefs.subtitles);
  const errorIdentityRef = useRef("");
  const errorLaunchTickRef = useRef(-1);
  const [failureBusy, setFailureBusy] = useState<PlaybackBusyAction>(null);
  // 换源中源名旁小转圈（无 toast）：自动/手动换源置真，新源出画面清
  const [switchingSource, setSwitchingSource] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const attemptBaseKey = `${playIdentity}|${selectedEpisode}|${launchTick ?? 0}|${retryTick}`;
  const attemptSeqRef = useRef<{ base: string; seq: number }>({ base: "", seq: 0 });
  if (attemptSeqRef.current.base !== attemptBaseKey) {
    attemptSeqRef.current = { base: attemptBaseKey, seq: attemptSeqRef.current.seq + 1 };
  }
  const attemptKey = `${attemptBaseKey}|${attemptSeqRef.current.seq}`;
  // 整改 H1：日志 attempt 脱敏——resolveAttemptId+attempt 序号，
  // 禁 attemptKey/playIdentity（含完整 streamUrl+api）进反馈日志
  const bufferAttemptId = `${resolveAttemptId ?? 0}-${attemptSeqRef.current.seq}`;
  // 首次 attempt 判定（位置应用 origin）：同片首个 attempt 为
  // first-open，后续换源/重试 attempt 为 switch；换片标题变重置
  const firstTitleRef = useRef("");
  const firstAttemptKeyRef = useRef("");
  if (firstTitleRef.current !== item.title) {
    firstTitleRef.current = item.title;
    firstAttemptKeyRef.current = attemptKey;
  }
  const attemptKeyRef = useRef(attemptKey);
  attemptKeyRef.current = attemptKey;
  const frameSeen = frameSeenKey === attemptKey;
  const hasFrame = hasFrameKey === attemptKey;
  const frameSeenKeyRef = useRef("");
  const attemptStartRef = useRef<{ key: string; ts: number }>({ key: "", ts: 0 });
  if (attemptStartRef.current.key !== attemptKey) {
    attemptStartRef.current = { key: attemptKey, ts: Date.now() };
  }
  // B1 keyed 派生：暂停/缓冲/播完/慢态/错误归属 attempt，首帧不继承旧态
  type AttemptState = { key: string; userPaused: boolean; buffering: boolean; ended: boolean; slowBuffer: boolean; error: boolean };
  const [attemptState, setAttemptState] = useState<AttemptState>({ key: "", userPaused: false, buffering: false, ended: false, slowBuffer: false, error: false });
  const pendingPausedRef = useRef<{ fromKey: string; appliedKey: string } | null>(null);
  let carryPaused = false;
  if (pendingPausedRef.current && pendingPausedRef.current.fromKey !== attemptKey) {
    if (!pendingPausedRef.current.appliedKey) pendingPausedRef.current.appliedKey = attemptKey;
    carryPaused = pendingPausedRef.current.appliedKey === attemptKey;
  }
  const curAttempt = attemptState.key === attemptKey ? attemptState : null;
  const userPaused = curAttempt ? curAttempt.userPaused : carryPaused;
  const buffering = curAttempt ? curAttempt.buffering : false;
  const ended = curAttempt ? curAttempt.ended : false;
  const slowBuffer = curAttempt ? curAttempt.slowBuffer : false;
  const error = curAttempt ? curAttempt.error : false;
  const patchAttempt = (patch: Partial<Omit<AttemptState, "key">>, key: string = attemptKeyRef.current) => {
    setAttemptState((prev) => {
      if (prev.key === key) return { ...prev, ...patch };
      // H新1 新 attempt 首次落态（如 loading 事件 patch buffering）：
      // 手动切集/切源携带的暂停意图（pendingPaused 已应用到本
      // attempt）是 userPaused 默认值，不得被 false 清掉——否则
      // 暂停中切集/切源一遇 loading 就变播放意图并触发自动切源。
      // patch 显式带 userPaused 时以 patch 为准（用户新操作）。
      const carried = pendingPausedRef.current?.appliedKey === key;
      return { key, userPaused: carried, buffering: false, ended: false, slowBuffer: false, error: false, ...patch };
    });
  };
  const setBuffering = (v: boolean) => patchAttempt({ buffering: v });
  const setEnded = (v: boolean) => patchAttempt({ ended: v });
  const setSlowBuffer = (v: boolean) => patchAttempt({ slowBuffer: v });
  const setError = (v: boolean) => patchAttempt({ error: v });
  // B1 锁屏会话级：切集/切源不解锁，换片/重 launch 解锁
  const sessionKey = `${item.id}|${launchTick ?? 0}`;
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  const [lockedKV, setLockedKV] = useState<{ session: string; value: boolean }>({ session: "", value: false });
  const locked = lockedKV.session === sessionKey ? lockedKV.value : false;
  const setLocked = (v: boolean) => setLockedKV({ session: sessionKeyRef.current, value: v });
  // B2 同步意图 + B6 播报
  const intentRef = useRef<{ key: string; playing: boolean | null }>({ key: "", playing: null });
  const [announceText, setAnnounceText] = useState("");
  const announceRef = useRef<{ text: string; ts: number }>({ text: "", ts: 0 });
  const announce = (text: string) => {
    if (!text) return;
    const now = Date.now();
    if (announceRef.current.text === text && now - announceRef.current.ts < 3000) return;
    announceRef.current = { text, ts: now };
    setAnnounceText(text);
  };
  useEffect(() => { if (!error) setFailureBusy(null); }, [error]);
  useEffect(() => { setFailureBusy(null); }, [playIdentity, selectedEpisode]);
  useEffect(() => { if (!accessibilityHidden) setFailureBusy(null); }, [accessibilityHidden]);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPos, setBufferedPos] = useState(0);
  const [trackHeights, setTrackHeights] = useState<number[]>([]);
  const [episodePage, setEpisodePage] = useState(0);
  const [episodeDesc, setEpisodeDesc] = useState(false);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [zoneWidth, setZoneWidth] = useState(0);
  const [trackWidth, setTrackWidth] = useState(0);

  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<any>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);
  const seekClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockTapRef = useRef(0);
  const gestureStartRef = useRef<any>(null);
  const scrubTargetRef = useRef<number | null>(null);
  const slowBufferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gestureEngagedRef = useRef(false);
  const gestureKindRef = useRef<"seek" | "brightness" | "volume" | null>(null);
  // CR-20261231 位置意图单一事实源：timeUpdate/seek/续播应用更新，
  // error/换源前冻结（player.currentTime 被重置 0 不污染）；按
  // attempt 代次应用恰一次（同秒数新 attempt 照常应用）
  const positionIntentRef = useRef(0);
  // 整改 H7：显式 seek 意图标记——旧 timeUpdate 不覆盖后退 seek
  const positionIntentExplicitRef = useRef(false);
  const manualRetryIntentRef = useRef<{ fromKey: string; target: number } | null>(null);
  const errorReportedAttemptRef = useRef("");
  const seekResetCountRef = useRef<{ key: string; count: number }>({ key: "", count: 0 });
  const bufferingSinceRef = useRef<{ key: string; since: number }>({ key: "", since: 0 });
  // 第六批③缓冲日志单一落点：边沿事件走 bufferLogTransition
  // 状态机（闪断合并/上限 20），行直接进反馈日志；attempt 变化
  // 重建状态，旧 attempt 迟到事件由状态机 attemptId 守卫丢弃。
  const bufferLogRef = useRef<BufferLogState>(createBufferLogState(""));
  const bufferFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const emitBufferLog = (event: Parameters<typeof bufferLogTransition>[1]) => {
    if (bufferLogRef.current.attemptId !== event.attemptId) {
      bufferLogRef.current = createBufferLogState(event.attemptId);
    }
    const out = bufferLogTransition(bufferLogRef.current, event);
    bufferLogRef.current = out.state;
    out.lines.forEach((line) => logFeedback(line));
    if (out.state.pendingEnd) {
      if (bufferFlushTimerRef.current) clearTimeout(bufferFlushTimerRef.current);
      const attemptId = event.attemptId;
      bufferFlushTimerRef.current = setTimeout(() => {
        bufferFlushTimerRef.current = null;
        if (bufferLogRef.current.attemptId !== attemptId) return;
        const flushed = flushBufferLog(bufferLogRef.current, Date.now());
        bufferLogRef.current = flushed.state;
        flushed.lines.forEach((line) => logFeedback(line));
      }, 1000);
    }
  };
  const emitBufferLogRef = useRef(emitBufferLog);
  emitBufferLogRef.current = emitBufferLog;
  // 第六批④源名转圈转换记日志（显示/隐藏+原因+phase），与
  // 录屏帧时刻对账；清零事件驱动删 8 秒定时器假停。
  const switchingSourceRef = useRef(false);
  const setSwitchingSourceLogged = (next: boolean, reason: string) => {
    if (switchingSourceRef.current !== next) {
      switchingSourceRef.current = next;
      logFeedback(`操作 源名转圈: ${next ? "显示" : "隐藏"} 原因=${reason} phase=${next ? "switch" : "idle"}`);
    }
    setSwitchingSource(next);
  };
  const setSwitchingSourceLoggedRef = useRef(setSwitchingSourceLogged);
  setSwitchingSourceLoggedRef.current = setSwitchingSourceLogged;
  const bufferAccRef = useRef<{ key: string; accumulatedMs: number; since: number; lastEndAt: number; seekTick: number }>(
    { key: "", accumulatedMs: 0, since: 0, lastEndAt: 0, seekTick: 0 },
  );
  const resumeAppliedAttemptRef = useRef("");
  const pendingResumeRef = useRef<{ attemptKey: string; target: number } | null>(null);
  const lastSeekRef = useRef<{ attemptKey: string; target: number; at: number } | null>(null);
  const [seekResetTick, setSeekResetTick] = useState(0);
  const historyWriteRef = useRef<{ ts: number; pct: number }>({ ts: 0, pct: -1 });
  // QoS 计时：换源/换集时记启动时刻，sourceLoad 记一次起播耗时，loading→playing 记缓冲
  const qosLaunchTsRef = useRef(0);
  const qosStartRecordedRef = useRef(false);
  const qosWaitingSinceRef = useRef(0);
  // CR-20261231 seek 立即执行（Lu 拍板，推翻 S12 排队）：缓冲期
  // 拖动/±10 立即落位并重置自动换源计时；位置意图跨换源保留，
  // 不再绑 attempt 作废。进度条拖动中只更新 scrub 显示、松手落位
  const trackScrubTargetRef = useRef<number | null>(null);
  // S17 直播断流重连：绑 attemptKey 计数（手动重试新 attempt 重新
  // 计预算），连续上限 3 次、退避 1/2/4 秒，readyToPlay 清零
  const liveReconnectRef = useRef<{ key: string; count: number; timer: ReturnType<typeof setTimeout> | null }>({ key: "", count: 0, timer: null });
  const liveEdgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 事件回调里要读的最新值（避免闭包过期）
  const stateRef = useRef<any>({});
  stateRef.current = {
    isLive,
    isDrama,
    autoPlay: prefs.autoPlay,
    loopSingle: prefs.loopSingle,
    selectedEpisode,
    total: item.episodes || 1,
    duration,
    currentTime,
    controlsVisible,
    locked,
    error,
    isPlaying,
    sheet,
    landscape,
    scrubbing,
    qosEnabled,
    onQosEvent,
    resumePosition,
    playIdentity,
    attemptKey,
    bufferAttemptId,
    frameSeen,
    buffering,
    hasFrame,
    ended,
    userPaused,
    slowBuffer,
    accessibilityHidden: !!accessibilityHidden,
    launchTick: launchTick ?? 0,
    streamUrl,
    bufferedPos,
    resolveStartedAt: resolveStartedAt ?? 0,
    resolveAttemptId: resolveAttemptId ?? 0,
    title: item.title,
    cmsSourceApi: item.cmsSourceApi,
    onPlaybackError,
    onPlaybackOk,
  };

  // onProgress 身份随条目/语言变化（App useCallback 依赖条目 id 与
  // tf），相关推荐切条目不重挂载：每提交后用 useLayoutEffect（无
  // deps）更新 ref，不在渲染期赋值——被丢弃的渲染不会跑 layout
  // effect，不会把未提交的回调污染进 ref；卸载回写与 timeUpdate
  // 节流写都读最后提交的回调（layout effect 无 cleanup，卸载时
  // ref 仍是最后提交值），避免闭包捕获挂载时回调把最终进度写到
  // 首个条目（或语言切换后仍用旧语言写 timeLeft）
  const onProgressRef = useRef(onProgress);
  useLayoutEffect(() => {
    onProgressRef.current = onProgress;
  });

  // 关闭播放器时强制回写一次进度，避免节流窗口内退出导致进度没落盘；全屏中关闭时恢复竖屏
  useEffect(() => {
    return () => {
      // L3：卸载清全部 UI timer，不拖 jest/进程退出
      [hideTimerRef, tapTimerRef, longPressTimerRef, seekClearRef, slowBufferTimerRef, liveEdgeTimerRef, bufferFlushTimerRef].forEach((r) => {
        if (r.current) clearTimeout(r.current);
      });
      if (liveReconnectRef.current.timer) clearTimeout(liveReconnectRef.current.timer);
      // 方向锁恢复由控制器 releaseOwner 处理（L07：仅横屏/在途才锁竖，旧 owner 失效）
      const s = stateRef.current;
      if (s.isLive || !(s.duration > 0)) return;
      const pct = Math.min(100, Math.round((s.currentTime / s.duration) * 100));
      onProgressRef.current(pct, s.currentTime, Math.round((s.duration - s.currentTime) / 60));
    };
    // cleanup 只应在卸载时清 timer 并回写最终进度，故 deps=[] 只卸载触发；onProgress 身份随条目/语言变化，补入会让 cleanup 在播放中途触发、清掉 UI timer 并提前回写，改读 onProgressRef 最后提交回调（useLayoutEffect 每提交后更新、无 cleanup，卸载时仍为最后提交值）；进度值读 stateRef 最新快照
  }, []);

  const pipSupported = (() => {
    try {
      return isPictureInPictureSupported();
    } catch {
      return false;
    }
  })();

  // 锁屏时安卓返回键不关播放器（对齐参考版：锁屏状态 Esc 不退出）
  useEffect(() => {
    if (!locked) return;
    const release = pushBackGuard();
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => { release(); sub.remove(); };
  }, [locked]);

  // 包B 方向控制器接入：claim owner + 订阅快照 + 物理方向事件对账（L05）；
  // 卸载 releaseOwner（L07）。失败 Toast 按 failureSeq 分进/退文案（L04）。
  useEffect(() => {
    const owner = orientationController.claimOwner();
    setOrient(orientationController.getSnapshot());
    const unsub = orientationController.subscribe(setOrient);
    let sub: any = null;
    try {
      sub = ScreenOrientation.addOrientationChangeListener((e: any) => {
        const v = isLandscapeOrientation(e?.orientationInfo?.orientation);
        if (v !== null) orientationController.reconcile(v);
      });
    } catch { /* 监听不支持时靠 lock 成功翻转 */ }
    return () => {
      unsub();
      try { sub?.remove?.(); } catch { /* 忽略 */ }
      orientationController.releaseOwner(owner);
    };
  }, []);
  const failureSeenRef = useRef(orientationController.getSnapshot().failureSeq);
  useEffect(() => {
    if (orient.failureSeq === 0 || orient.failureSeq === failureSeenRef.current) return;
    failureSeenRef.current = orient.failureSeq;
    showToast(t(orient.failureTarget ? "landscapeEnterFailed" : "landscapeExitFailed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 以 orient.failureSeq 事件计数为唯一触发键、failureSeenRef 防同序号重复 Toast；orient.failureTarget 是该次失败的进/退方向载荷快照，showToast/t 补入只会因语言等无关变化重跑（被序号守卫挡下），文案取失败时刻语言
  }, [orient.failureSeq]);
  // L10 沉浸导航栏：横屏隐藏 Android 导航/手势条，退横/卸载恢复；iOS 不支持静默
  useEffect(() => {
    try {
      void NavigationBar.setVisibilityAsync(landscape ? "hidden" : "visible").catch(() => {});
    } catch { /* 忽略 */ }
    if (!landscape) return;
    return () => {
      try { void NavigationBar.setVisibilityAsync("visible").catch(() => {}); } catch { /* 忽略 */ }
    };
  }, [landscape]);
  // 几何日志单记一处：合并在下方 screen/geo effect
  // （整改轮2 L3，旧两 effect 各记一条双记）。
  // L11 退横恢复下方滚动位置（下方区横屏卸载省内存，偏移存 ref）。
  // CR-20270101：等窗口落定竖屏（下方区随布局方向重挂）再恢复，
  // 锁确认但窗口未转时下方区尚未挂载，恢复只会落空/错位。
  useEffect(() => {
    if (layoutLandscape || belowOffsetRef.current <= 0) return;
    const y = belowOffsetRef.current;
    const timer = setTimeout(() => {
      try { belowScrollRef.current?.scrollTo({ y, animated: false }); } catch { /* 忽略 */ }
    }, 0);
    return () => clearTimeout(timer);
  }, [layoutLandscape]);
  const setLandscapeMode = (next: boolean) => {
    orientationController.request(next, { source: "player-toggle" });
    setControlsVisible(true);
    resetHideTimer();
  };
  const toggleLandscape = () => setLandscapeMode(!orientationController.getSnapshot().desired);
  // 返回（顶栏钮/错误层）：横屏/意图横屏先退横屏，再返回才关播放器；
  // 退横失败 escape 置位时二次返回直接关闭逃生（L03）
  const handleBackPress = () => {
    if (orientPendingNow()) return; // S13 pending 期返回禁用（全屏 toggle 除外）
    const snap = orientationController.getSnapshot();
    if (snap.escape && snap.desired) onClose();
    else if (snap.desired || snap.landscape) setLandscapeMode(false);
    else { setSwitchingSourceLogged(false, "返回"); onClose(); }
  };
  // 横屏中硬件返回先退横屏：desired 或 confirmed 任一横屏即注册（pending 也算，
  // 连点改意图后 desired 竖但物理仍横时返回仍先退横）；抽屉/锁屏守卫让行
  const backGuardActive = landscape || desiredLandscape;
  useEffect(() => {
    if (!backGuardActive) return;
    const release = pushLandscapeBackGuard();
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (backGuardOpen()) return false;
      const snap = orientationController.getSnapshot();
      if (snap.escape && snap.desired) onClose();
      else setLandscapeMode(false);
      return true;
    });
    return () => { release(); sub.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随 backGuardActive 开关注册/注销横屏返回键监听；setLandscapeMode 是组件内普通函数每渲染新引用，补入会每渲染注销重注册 BackHandler；onClose 只在按键时调用，闭包随守卫开关刷新
  }, [backGuardActive]);

  const resetHideTimer = () => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    const s = stateRef.current;
    if (!s.isPlaying || s.sheet || s.locked || s.scrubbing) return;
    hideTimerRef.current = setTimeout(() => setControlsVisible(false), 3000);
  };

  const clearSlowTimer = () => {
    if (slowBufferTimerRef.current) { clearTimeout(slowBufferTimerRef.current); slowBufferTimerRef.current = null; }
  };
  const startSlowTimer = (key: string) => {
    clearSlowTimer();
    slowBufferTimerRef.current = setTimeout(() => {
      const s = stateRef.current;
      if (s.attemptKey !== key || s.userPaused || s.error || s.ended || s.locked) return;
      patchAttempt({ slowBuffer: true }, key);
    }, slowBufferMs);
  };
  const replayEnded = () => {
    if (orientPendingNow()) return; // S13
    try {
      player.currentTime = 0;
      player.play();
    } catch { /* 忽略 */ }
    setCurrentTime(0);
    patchAttempt({ ended: false, userPaused: false, slowBuffer: false });
    intentRef.current = { key: attemptKeyRef.current, playing: true };
    setIsPlaying(true);
    setControlsVisible(true);
    announce(t("play"));
    logFeedback("操作 播放器 中心控件 重播点击");
  };
  const togglePlay = (source = "控件") => {
    const st = stateRef.current;
    if (orientPendingNow()) return; // S13 pending 期中心暂停/播放禁用
    if (st.error || st.locked) {
      logFeedback(`操作 播放器 ${source} toggle被守卫拒绝 error=${st.error ? 1 : 0} locked=${st.locked ? 1 : 0}`);
      return;
    }
    if (st.ended) { replayEnded(); return; }
    const rawLoading = !!st.buffering || !st.hasFrame;
    const derived = !!st.isPlaying || (rawLoading && !st.userPaused && !st.ended && !st.error);
    const cur = intentRef.current.key === st.attemptKey && intentRef.current.playing !== null
      ? intentRef.current.playing : derived;
    const next = !cur;
    intentRef.current = { key: st.attemptKey, playing: next };
    try {
      if (next) player.play(); else player.pause();
    } catch {
      intentRef.current = { key: st.attemptKey, playing: cur };
      logFeedback(`操作 播放器 ${source} ${next ? "播放" : "暂停"}失败已回滚`);
      return;
    }
    patchAttempt({ userPaused: !next, slowBuffer: next ? st.slowBuffer : false });
    if (!next) {
      // 第六批③：暂停结束缓冲归因
      emitBufferLogRef.current({
        type: "end", attemptId: st.bufferAttemptId, at: Date.now(),
        recovery: "pause", title: st.title || "", episode: st.selectedEpisode || 1,
      });
    }
    if (!next) {
      clearSlowTimer();
      // S17 意图优先：暂停取消在途边缘追赶（断流重连在触发时复核暂停）
      if (liveEdgeTimerRef.current) { clearTimeout(liveEdgeTimerRef.current); liveEdgeTimerRef.current = null; }
    }
    else if (st.buffering) startSlowTimer(st.attemptKey);
    setIsPlaying(next);
    setControlsVisible(true);
    announce(next ? t("play") : t("pause"));
    logFeedback(`操作 播放器 ${source} ${next ? "播放" : "暂停"}点击`);
    resetHideTimer();
  };
  // 直播不可 seek（与进度条隐藏同口径）：守卫直接返回 false，调用方
  // 据此不显 seek 指示；原生 currentTime 赋值异常不抛穿手势/控件。
  // CR-20261231 立即执行：缓冲期/首帧前 seek 立即落位（不再排队绑
  // attempt 作废），落位更新位置意图并重置自动换源计时（给新位置
  // 缓冲机会）；相对 seek 以最近落位目标累积（player.currentTime
  // 落位后可能滞后）；暂停意图下只落位不顺带播放。S13 pending 期
  // seek 直接无效。
  const clampSeekTarget = (v: number): number => {
    const d = player.duration || stateRef.current.duration || 0;
    return d > 0 && Number.isFinite(d) ? Math.max(0, Math.min(d, v)) : Math.max(0, v);
  };
  const applySeekTarget = (target: number, source: string): boolean => {
    try {
      const cur = player.currentTime || 0;
      const next = clampSeekTarget(target);
      player.currentTime = next;
      setCurrentTime(next);
      positionIntentRef.current = next;
      positionIntentExplicitRef.current = true;
      lastSeekRef.current = { attemptKey: stateRef.current.attemptKey, target: next, at: Date.now() };
      logFeedback(`操作 播放器 ${source} seek落位: ${Math.round(cur)}->${Math.round(next)}`);
      // 第六批③：seek 结束缓冲归因（无开缓冲时状态机不记）
      emitBufferLogRef.current({
        type: "end", attemptId: stateRef.current.bufferAttemptId, at: Date.now(),
        recovery: "seek", title: stateRef.current.title || "",
        episode: stateRef.current.selectedEpisode || 1,
      });
      return true;
    } catch {
      logFeedback(`操作 播放器 ${source} seek失败已忽略`);
      return false;
    }
  };
  const seekGuard = (scrubbingNow: boolean) => {
    const st = stateRef.current;
    if (orientPendingNow()) return null;
    const resets = seekResetCountRef.current.key === st.attemptKey
      ? seekResetCountRef.current.count : 0;
    const bufferingElapsedMs = st.buffering && bufferingSinceRef.current.key === st.attemptKey
      && bufferingSinceRef.current.since > 0
      ? Date.now() - bufferingSinceRef.current.since : 0;
    const decision = seekDecision({
      buffering: !!st.buffering, hasFrame: !!st.hasFrame,
      isLive: !!st.isLive, error: !!st.error, scrubbing: scrubbingNow,
      autoSwitchResets: resets, bufferingElapsedMs,
    });
    return decision.action === "reject" ? null : decision;
  };
  const afterSeekApplied = () => {
    // 重置自动换源计时（整改 M6 封顶由 seekDecision 判定，计数
    // 按 attempt 累计）；gate effect 依赖 seekResetTick 重排
    const key = stateRef.current.attemptKey;
    seekResetCountRef.current = {
      key,
      count: (seekResetCountRef.current.key === key ? seekResetCountRef.current.count : 0) + 1,
    };
    setSeekResetTick((n) => n + 1);
    const st = stateRef.current;
    if (st.buffering && !st.userPaused) startSlowTimer(st.attemptKey);
  };
  const seekBy = (delta: number, source = "控件"): boolean => {
    const decision = seekGuard(false);
    if (!decision) return false;
    const st = stateRef.current;
    const last = lastSeekRef.current;
    const base = last && last.attemptKey === st.attemptKey && Date.now() - last.at < 3000
      ? last.target
      : player.currentTime || 0;
    const ok = applySeekTarget(base + delta, source);
    if (ok && decision.resetAutoSwitchTimer) afterSeekApplied();
    return ok;
  };
  const seekToAbsolute = (target: number, source: string): boolean => {
    const decision = seekGuard(false);
    if (!decision) return false;
    const next = clampSeekTarget(target);
    const ok = applySeekTarget(next, source);
    if (ok) {
      setScrubTime(next);
      if (decision.resetAutoSwitchTimer) afterSeekApplied();
    }
    return ok;
  };
  // duration 未知时续播目标待 readyToPlay 补应用（位置意图不丢）
  const flushPendingResume = () => {
    const pending = pendingResumeRef.current;
    if (!pending) return;
    if (pending.attemptKey !== stateRef.current.attemptKey) { pendingResumeRef.current = null; return; }
    pendingResumeRef.current = null;
    if ((player.currentTime || 0) < pending.target - 1) {
      try {
        player.currentTime = pending.target;
        setCurrentTime(pending.target);
        logFeedback(`操作 播放器 位置应用 resume补应用: 目标=${Math.round(pending.target)}秒`);
      } catch { /* 忽略 */ }
    }
  };
  const flushPendingResumeRef = useRef(flushPendingResume);
  flushPendingResumeRef.current = flushPendingResume;
  const seekToAbsoluteRef = useRef(seekToAbsolute);
  seekToAbsoluteRef.current = seekToAbsolute;
  const showSeekIndicator = (dir: string) => {
    setSeekIndicator((prev: any) => (prev && prev.dir === dir ? { dir, seconds: prev.seconds + 10 } : { dir, seconds: 10 }));
    if (seekClearRef.current) clearTimeout(seekClearRef.current);
    seekClearRef.current = setTimeout(() => setSeekIndicator(null), 900);
  };
  const handleLockedTap = () => {
    const now = Date.now();
    if (now - lockTapRef.current < 2000) {
      lockTapRef.current = 0;
      setLocked(false);
      setControlsVisible(true);
      logFeedback("操作 播放器 手势 双击解锁控制层显示");
      showToast(t("unlocked"));
    } else {
      lockTapRef.current = now;
      showToast(t("tapAgainUnlock"));
    }
  };

  // 统一选集入口：上一集/选集网格与下一集同口径回调历史（清旧集进度/timeLeft）。
  // 终审 Medium1 空位守卫：集表内目标集为空位（Low2 云播集清地址，
  // 空串/纯空白）时不切集、不写历史、不换流——否则 streamUrl=""
  // 时 replace effect 直接 return，旧流继续播而界面标成空位集
  // 静默错标。走既有 noPlayUrl 提示停在当前集；无集表（单片
  // videoUrl 回落）不触发守卫。返回是否已切集（连播据此停播）。
  // inDrawer：选集抽屉（Modal）内点选时提示改抽屉内就地显示，
  // 不发会被 Modal 盖住、关抽屉后又迟到弹出的 App 层 toast。
  const selectEpisode = (n: number, inDrawer = false, carryPausedOpt?: boolean, allowOrientPending = false): boolean => {
    // S13 pending 期手动切集禁用；自动连播（allowOrientPending）非控件不拦
    if (!allowOrientPending && orientPendingNow()) return false;
    const urls = item.episodeUrls;
    if (Array.isArray(urls) && urls.length > 0) {
      const target = urls[n - 1];
      if (typeof target !== "string" || !target.trim()) {
        if (inDrawer) setEpisodeDrawerNotice(true);
        else showToast(t("noPlayUrl"));
        return false;
      }
    }
    setEpisodeDrawerNotice(false);
    positionIntentRef.current = 0; // 切集位置意图清零（新集从头/按新集续播）
    positionIntentExplicitRef.current = false;
    manualRetryIntentRef.current = null;
    pendingResumeRef.current = null;
    lastSeekRef.current = null;
    patchAttempt({ ended: false, error: false, slowBuffer: false });
    const carry = carryPausedOpt ?? !!stateRef.current.userPaused;
    pendingPausedRef.current = carry ? { fromKey: attemptKeyRef.current, appliedKey: "" } : null;
    setSelectedEpisode(n);
    setCurrentTime(0);
    setIsPlaying(!carry);
    if (!stateRef.current.isLive) onEpisodePlayed(n);
    return true;
  };
  const playNextEpisode = (auto = false): boolean => {
    const s = stateRef.current;
    if (s.selectedEpisode >= s.total) return false;
    return selectEpisode(s.selectedEpisode + 1, false, auto ? false : undefined, auto);
  };
  const playNextRef = useRef(playNextEpisode);
  playNextRef.current = playNextEpisode;

  // 单一装流入口：切集/重试与 S17 直播断流重连同口径 replace 同一
  // uri（HLS 代理/请求头一致），播放意图决定 replace 后 play/pause
  const loadStream = (url: string, cmsSourceApi?: string) => {
    // HLS 清单经 HLS 代理（未配时通用代理）转发（对齐参考版 resolveHlsUrl）
    const playUrl = isM3u8Url(url) ? resolveHlsUrl(url, getHlsProxyBase()) : url;
    // 请求头：浏览器 UA + 源站 Referer，部分 CDN 按头拦截无头请求
    let referer = "";
    try {
      referer = cmsSourceApi ? new URL(cmsSourceApi).origin + "/" : "";
    } catch {
      /* 源地址不合法时不带 Referer */
    }
    player.replace({
      uri: playUrl,
      contentType: isM3u8Url(url) ? "hls" : "auto",
      headers: {
        "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
        ...(referer ? { Referer: referer } : {}),
      },
    } as any);
    if (stateRef.current.userPaused) player.pause(); else player.play();
  };
  const loadStreamRef = useRef(loadStream);
  loadStreamRef.current = loadStream;

  // S17 直播断流自动重连：播放意图下 error 后退避（1/2/4 秒，10 秒
  // 内发起）replace 同一流；重连等待期不落错误层（缓冲态），成功
  // readyToPlay 清零计数；连续上限 3 次，超限返回 false 落失败态
  // 等手动重试。暂停意图不重连（返回 false 落失败态，不自动 play）。
  // 同一断流重复 error 不叠加计时、不重复烧计数。
  const scheduleLiveReconnect = (): boolean => {
    const st = stateRef.current;
    if (!st.isLive || st.userPaused || !st.streamUrl) return false;
    if (liveReconnectRef.current.key !== st.attemptKey) {
      if (liveReconnectRef.current.timer) clearTimeout(liveReconnectRef.current.timer);
      liveReconnectRef.current = { key: st.attemptKey, count: 0, timer: null };
    }
    const rec = liveReconnectRef.current;
    if (rec.timer) return true;
    if (rec.count >= 3) return false;
    const key = st.attemptKey;
    const url = st.streamUrl;
    const cmsSourceApi = item.cmsSourceApi;
    const delay = 1000 * Math.pow(2, rec.count);
    rec.timer = setTimeout(() => {
      rec.timer = null;
      const s = stateRef.current;
      if (s.attemptKey !== key || !s.isLive) return;
      if (s.userPaused) {
        // 等待期用户改暂停：意图优先不重连不播放，落失败态待手动
        patchAttempt({ error: true, buffering: false, slowBuffer: false }, key);
        setIsPlaying(false);
        return;
      }
      rec.count += 1;
      logFeedback(`操作 播放器 直播断流自动重连: 第${rec.count}次`);
      try {
        loadStreamRef.current(url, cmsSourceApi);
      } catch {
        /* replace 异常等下一次 error/手动重试 */
      }
      patchAttempt({ buffering: true, error: false, slowBuffer: false }, key);
    }, delay);
    patchAttempt({ buffering: true, error: false, slowBuffer: false });
    logFeedback(`操作 播放器 直播断流待重连: ${delay}ms后第${rec.count + 1}次`);
    return true;
  };
  const scheduleLiveReconnectRef = useRef(scheduleLiveReconnect);
  scheduleLiveReconnectRef.current = scheduleLiveReconnect;

  // S17 直播边缘追赶：落后边缘（bufferedPosition-currentTime≥60 秒）
  // 且持续缓冲 3 秒仍未恢复，跳到边缘附近（buffered-5）；短暂缓冲
  // 恢复（ready/playing 清计时）不误触发；暂停意图不追赶不播放。
  const maybeScheduleLiveEdgeChase = (curPos?: number, bufPos?: number) => {
    const st = stateRef.current;
    if (!st.isLive || st.userPaused || st.error || st.ended) return;
    if (liveEdgeTimerRef.current) return;
    const cur = typeof curPos === "number" && Number.isFinite(curPos) ? curPos : player.currentTime || 0;
    const buf = typeof bufPos === "number" && Number.isFinite(bufPos) ? bufPos : (player as any).bufferedPosition;
    if (typeof buf !== "number" || !Number.isFinite(buf) || buf - cur < 60) return;
    const key = st.attemptKey;
    liveEdgeTimerRef.current = setTimeout(() => {
      liveEdgeTimerRef.current = null;
      const s = stateRef.current;
      if (s.attemptKey !== key || !s.isLive || s.userPaused || s.error || s.ended || !s.buffering) return;
      const c = player.currentTime || 0;
      const b = (player as any).bufferedPosition;
      if (typeof b !== "number" || !Number.isFinite(b) || b - c < 60) return;
      const dur = player.duration || 0;
      let target = b - 5;
      if (dur > 0 && Number.isFinite(dur)) target = Math.min(target, Math.max(c, dur - 5));
      target = Math.max(c, target);
      try {
        player.currentTime = target;
        setCurrentTime(target);
        logFeedback(`操作 播放器 直播边缘追赶: ${Math.round(c)}->${Math.round(target)}`);
      } catch {
        /* 忽略 */
      }
    }, 3000);
  };
  const maybeScheduleLiveEdgeChaseRef = useRef(maybeScheduleLiveEdgeChase);
  maybeScheduleLiveEdgeChaseRef.current = maybeScheduleLiveEdgeChase;
  const clearLiveEdgeTimer = () => {
    if (liveEdgeTimerRef.current) { clearTimeout(liveEdgeTimerRef.current); liveEdgeTimerRef.current = null; }
  };

  // 换源地址：episode 切换/重试时 replace 并播放
  useEffect(() => {
    if (!streamUrl) return;
    qosLaunchTsRef.current = Date.now();
    qosStartRecordedRef.current = false;
    qosWaitingSinceRef.current = 0;
    try {
      loadStreamRef.current(streamUrl, item.cmsSourceApi);
    } catch {
      /* 播放器未就绪时静默 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随 streamUrl/retryTick/launchTick 换流重载；item.cmsSourceApi 是随流附带的源标识快照，补入会在同 URL 切源或 enrich 改 api 时 replace 重载同一流、打断播放进度
  }, [streamUrl, retryTick, launchTick]);

  // 换片/换集/同 id 切源/重试时重置播完与缓冲态；错误态随之清除（H1）。
  // hasFrame 绑 attemptKey 自动复位，新 attempt 首帧前中心三钮隐藏、
  // 缓冲提示在场
  // B4：attempt 变化清慢表（状态本身 keyed 派生不继承）
  useEffect(() => () => {
    if (slowBufferTimerRef.current) { clearTimeout(slowBufferTimerRef.current); slowBufferTimerRef.current = null; }
    // S17 旧 attempt 的重连/追赶计时不落到新 attempt
    if (liveEdgeTimerRef.current) { clearTimeout(liveEdgeTimerRef.current); liveEdgeTimerRef.current = null; }
    if (liveReconnectRef.current.timer) { clearTimeout(liveReconnectRef.current.timer); liveReconnectRef.current.timer = null; }
  }, [attemptKey]);
  // 换片/切源时简介收起、选集页码回第一页
  useEffect(() => {
    setDescExpanded(false);
    setEpisodePage(0);
  }, [playIdentity]);

  // 打开播放器时重置进度与状态；首次打开给一句手势提示
  useEffect(() => {
    setCurrentTime(0);
    setDuration(0);
    setBufferedPos(0);
    setSheet(null);
    setControlsVisible(true);
    setSeekIndicator(null);
    setFastForward(false);
    positionIntentRef.current = 0;
    positionIntentExplicitRef.current = false;
    manualRetryIntentRef.current = null;
    historyWriteRef.current = { ts: 0, pct: -1 };
    if (!sessionHintShown) {
      sessionHintShown = true;
      showToast(t("gestureHintText"));
      onGestureHintShown();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随 item.id 换片重置进度与控件态；onGestureHintShown 是 App 内联箭头每渲染新引用，补入会每渲染把 currentTime/duration/抽屉打回初始；showToast/t 只用于首次打开手势提示的文案快照
  }, [item.id]);

  // 倍速落到播放器（长按快进期间不覆盖）
  useEffect(() => {
    try {
      player.playbackRate = fastForward ? 2 : prefs.speed;
    } catch {
      /* 忽略 */
    }
  }, [prefs.speed, fastForward, player]);

  // Q2：偏好画质起播自动应用（多码率轨道就绪后设 maxResolution 上限）
  const applyPreferredQuality = (hs: number[]) => {
    const real = hs.filter((h) => h > 0);
    if (real.length <= 1) return;
    const q = normalizeQuality(prefs.quality);
    try {
      if (q === "AUTO") (player as any).maxResolution = null;
      else {
        const tierH = qualityTierHeight(q);
        (player as any).maxResolution = { width: Math.round((tierH * 16) / 9), height: tierH };
      }
    } catch { /* 忽略 */ }
  };
  const applyQualityRef = useRef(applyPreferredQuality);
  applyQualityRef.current = applyPreferredQuality;
  // 轨道就绪后偏好变更/晚到轨道补应用（M3）
  useEffect(() => { applyQualityRef.current(trackHeights); }, [prefs.quality, trackHeights]);

  // 首帧判据单一入口：readyToPlay 或 playingChange(true) 到达即出
  // 画面（广告片头同算），sourceLoad 不算；frameSeen 与停转圈的
  // hasFrame 同口径同步置位，不得各置各的；每 attempt 只记日志一次
  const markFrameSeen = (criterion: string) => {
    const s = stateRef.current;
    const key = String(s.attemptKey || "");
    if (!key || frameSeenKeyRef.current === key) return;
    frameSeenKeyRef.current = key;
    setFrameSeenKey(key);
    setHasFrameKey(key);
    setControlsVisible(true);
    resetHideTimer();
    const start = attemptStartRef.current;
    const elapsed = start.key === key ? Math.max(0, Date.now() - start.ts) : 0;
    const resolveTotal = s.resolveStartedAt > 0 ? Math.max(0, Date.now() - s.resolveStartedAt) : null;
    logFeedback(`操作 播放器 首帧 ${criterion}: ${s.title || ""} 第${s.selectedEpisode || 1}集 attempt耗时=${elapsed}ms attempt=${s.bufferAttemptId || s.resolveAttemptId || 0}${resolveTotal !== null ? ` 取址到首帧=${resolveTotal}ms` : ""}`);
    // 第六批④：首帧停源名转圈（事件驱动）
    setSwitchingSourceLoggedRef.current(false, "首帧");
    // 半开清播放账：真出首帧是可播实证（广告片头同算，口径不变）
    if (!s.isLive) s.onPlaybackOk?.({ api: s.cmsSourceApi, playUrl: s.streamUrl || "" });
  };
  const markFrameSeenRef = useRef(markFrameSeen);
  markFrameSeenRef.current = markFrameSeen;
  const startSlowTimerRef = useRef(startSlowTimer);
  startSlowTimerRef.current = startSlowTimer;

  // 播放器事件订阅（H2）：监听按 attempt 注册并捕获 attemptKey，
  // 旧 attempt 迟到事件（error/loading/playToEnd/timeUpdate 等）
  // 归属不符直接丢弃，不污染新 attempt 状态/历史
  useEffect(() => {
    const capturedKey = attemptKey;
    const capturedBufferAttemptId = bufferAttemptId;
    const subs: any[] = [];
    const on = (ev: string, cb: (p: any) => void) => {
      try {
        subs.push(player.addListener(ev as any, (payload: any) => {
          if (attemptKeyRef.current !== capturedKey) return;
          cb(payload);
        }));
      } catch {
        /* 事件不支持时静默 */
      }
    };
    on("statusChange", (p: any) => {
      if (p.status === "error") {
        errorIdentityRef.current = stateRef.current.playIdentity || "";
        errorLaunchTickRef.current = stateRef.current.launchTick ?? 0;
        // 脱敏 error 日志（方案 §3.6）：只记流 host/是否 m3u8 与
        // 剥除 URL 后的 error message，不记完整地址（可能含 token）
        const errUrl = String(stateRef.current.streamUrl || "");
        let errHost = "";
        try { errHost = new URL(errUrl).host; } catch { errHost = ""; }
        const errMsg = String(p.error?.message || p.error || "")
          .replace(/https?:\/\/\S+/gi, "[url]").slice(0, 200);
        logFeedback(`操作 播放器 error: ${stateRef.current.title || ""} 第${stateRef.current.selectedEpisode || 1}集 host=${errHost} m3u8=${isM3u8Url(errUrl) ? 1 : 0}${errMsg ? ` msg=${errMsg}` : ""}`);
        // 冻结位置意图（error 后 currentTime 可能被重置 0 不污染）
        positionIntentRef.current = freezePositionIntent({
          intentSeconds: positionIntentRef.current,
          playerSeconds: player.currentTime || 0,
          stateSeconds: stateRef.current.currentTime || 0,
          error: false,
          intentExplicit: positionIntentExplicitRef.current,
        });
        // 播放失败落账（整改 H6 分类收窄）：仅明确 extractor 落账；
        // 404/410 判 episode 不连带整源；403/429/5xx/SSL/abort/
        // DNS/超时判 unknown 类不落账。同 attempt 只报一次（防
        // 验可播+error 双报/连发双落账，App 账本 attemptId 再去重）
        if (!stateRef.current.isLive && errorReportedAttemptRef.current !== capturedKey) {
          errorReportedAttemptRef.current = capturedKey;
          const kind = classifyPlayErrorKind(errMsg);
          stateRef.current.onPlaybackError?.({
            api: stateRef.current.cmsSourceApi, playUrl: errUrl, errorKind: kind,
            attemptId: capturedBufferAttemptId,
            ...(kind === "episode" ? { scope: "episode" as const } : {}),
          });
        }
        if (slowBufferTimerRef.current) { clearTimeout(slowBufferTimerRef.current); slowBufferTimerRef.current = null; }
        clearLiveEdgeTimer();
        // 第六批③④：error 结束缓冲归因+源名转圈隐藏（失败落定）
        emitBufferLogRef.current({
          type: "end", attemptId: capturedBufferAttemptId, at: Date.now(), recovery: "error",
          title: stateRef.current.title || "", episode: stateRef.current.selectedEpisode || 1,
        });
        setSwitchingSourceLoggedRef.current(false, "失败");
        // S17 直播播放意图断流先自动重连（不落错误层）；暂停/超限落失败态
        if (!scheduleLiveReconnectRef.current()) {
          patchAttempt({ error: true, buffering: false, slowBuffer: false });
        }
        setIsPlaying(false);
        if (stateRef.current.qosEnabled && stateRef.current.onQosEvent) stateRef.current.onQosEvent("error");
      } else if (p.status === "loading") {
        const ls = stateRef.current;
        // 第六批③：缓冲开始边沿（首帧前/中途/直播阶段）
        emitBufferLogRef.current({
          type: "start", attemptId: capturedBufferAttemptId, at: Date.now(),
          stage: ls.isLive ? "live" : ls.frameSeen ? "mid" : "first-frame",
          positionSec: ls.currentTime || 0, bufferedSec: ls.bufferedPos || 0,
          title: ls.title || "", episode: ls.selectedEpisode || 1,
        });
        if (!ls.ended) patchAttempt({ buffering: true });
        else patchAttempt({ buffering: true, slowBuffer: false });
        if (qosWaitingSinceRef.current === 0) qosWaitingSinceRef.current = Date.now();
        if (!ls.userPaused && !ls.error && !ls.ended && !ls.locked) {
          announce(t("bufferingAnnounce"));
          startSlowTimerRef.current(ls.attemptKey);
        }
        maybeScheduleLiveEdgeChaseRef.current(); // S17 落后边缘持续缓冲追赶
      } else if (p.status === "readyToPlay") {
        // 第六批③：缓冲结束 readyToPlay（闪断窗挂起合并）
        emitBufferLogRef.current({
          type: "end", attemptId: capturedBufferAttemptId, at: Date.now(), recovery: "readyToPlay",
          title: stateRef.current.title || "", episode: stateRef.current.selectedEpisode || 1,
        });
        markFrameSeenRef.current("readyToPlay");
        clearLiveEdgeTimer();
        if (stateRef.current.isLive) {
          // S17 重连成功：错误层不残留、计数清零，下次断流仍可重连
          if (liveReconnectRef.current.timer) clearTimeout(liveReconnectRef.current.timer);
          liveReconnectRef.current = { key: attemptKeyRef.current, count: 0, timer: null };
          patchAttempt({ buffering: false, slowBuffer: false, error: false });
        } else {
          setBuffering(false);
          setSlowBuffer(false);
        }
        flushPendingResumeRef.current(); // duration 未知续播补应用
        if (slowBufferTimerRef.current) clearTimeout(slowBufferTimerRef.current);
        try {
          const tracks = (player as any).availableVideoTracks || [];
          const hs = tracks.map((tr: any) => tr?.size?.height || tr?.height || 0);
          if (hs.some((h: number) => h > 0)) { setTrackHeights(hs); applyQualityRef.current(hs); }
        } catch { /* 忽略 */ }
        if (stateRef.current.qosEnabled && stateRef.current.onQosEvent && qosWaitingSinceRef.current > 0) {
          stateRef.current.onQosEvent("buffer", Date.now() - qosWaitingSinceRef.current);
          qosWaitingSinceRef.current = 0;
        }
      }
    });
    on("playingChange", (p: any) => {
      setIsPlaying(!!p.isPlaying);
      if (p.isPlaying) {
        emitBufferLogRef.current({
          type: "end", attemptId: capturedBufferAttemptId, at: Date.now(), recovery: "playing",
          title: stateRef.current.title || "", episode: stateRef.current.selectedEpisode || 1,
        });
        markFrameSeenRef.current("playingChange(true)");
        clearLiveEdgeTimer();
        setBuffering(false);
        setSlowBuffer(false);
        if (stateRef.current.isLive) patchAttempt({ error: false }); // S17 恢复播放错误层不残留
        flushPendingResumeRef.current(); // duration 未知续播补应用
        if (slowBufferTimerRef.current) clearTimeout(slowBufferTimerRef.current);
        setEnded(false);
        if (stateRef.current.qosEnabled && stateRef.current.onQosEvent && qosWaitingSinceRef.current > 0) {
          stateRef.current.onQosEvent("buffer", Date.now() - qosWaitingSinceRef.current);
          qosWaitingSinceRef.current = 0;
        }
      }
    });
    on("timeUpdate", (p: any) => {
      const current = typeof p.currentTime === "number" ? p.currentTime : player.currentTime || 0;
      const total = player.duration || 0;
      // 整改 H7：显式 seek 后旧 timeUpdate（前后任一方向远离目标）
      // 3 秒内不覆盖意图/显示；落位确认（贴近目标）后恢复正常
      // 跟随；3 秒仍未落位以实际位置为准清显式标记
      let settling = false;
      if (!stateRef.current.isLive && positionIntentExplicitRef.current) {
        const last = lastSeekRef.current;
        const target = positionIntentRef.current;
        if (Math.abs(current - target) <= 2) {
          positionIntentExplicitRef.current = false;
          positionIntentRef.current = current;
        } else if (last && last.attemptKey === stateRef.current.attemptKey
          && Date.now() - last.at < 3000) {
          settling = true;
        } else {
          positionIntentExplicitRef.current = false;
          if (current > 0) positionIntentRef.current = current;
        }
      } else if (!stateRef.current.isLive && current > 0) {
        positionIntentRef.current = current;
      }
      if (!settling) setCurrentTime(current);
      if (typeof p.bufferedPosition === "number") setBufferedPos(p.bufferedPosition);
      if (total > 0) setDuration(total);
      if (settling) return;
      // S17 缓冲中边缘差距拉大（无新 loading 事件）同样触发追赶判定
      if (stateRef.current.buffering) {
        maybeScheduleLiveEdgeChaseRef.current(current, typeof p.bufferedPosition === "number" ? p.bufferedPosition : undefined);
      }
      // 只给正片写历史，且节流：进度变化 ≥2 个百分点或距上次写入 ≥10 秒才落一次
      const s = stateRef.current;
      if (s.isLive || total <= 0) return;
      const pct = Math.min(100, Math.round((current / total) * 100));
      const now = Date.now();
      const last = historyWriteRef.current;
      if (Math.abs(pct - last.pct) < 2 && now - last.ts < 10000) return;
      historyWriteRef.current = { ts: now, pct };
      onProgressRef.current(pct, current, Math.round((total - current) / 60));
    });
    on("sourceLoad", () => {
      // sourceLoad 不算首帧，不置 hasFrame（首帧判据见 markFrameSeen）
      setDuration(player.duration || 0);
      // QoS：起播耗时只记一次（换源地址 → 首次 sourceLoad）
      if (stateRef.current.qosEnabled && stateRef.current.onQosEvent && !qosStartRecordedRef.current && qosLaunchTsRef.current > 0) {
        qosStartRecordedRef.current = true;
        stateRef.current.onQosEvent("start", Date.now() - qosLaunchTsRef.current);
      }
      try {
        const tracks = (player as any).availableVideoTracks || [];
        const hs = tracks.map((tr: any) => tr?.size?.height || tr?.height || 0); setTrackHeights(hs); applyQualityRef.current(hs);
      } catch {
        /* 轨道不可读时保持空 */
      }
      // 位置应用（CR-20261231）：首次打开 >5 秒门槛保留，换源/重试
      // 无条件保留（含 <=5 秒、同秒数新 attempt 照常应用）；按
      // attempt 代次恰一次，全程记日志（无日志视为未实现）
      const retryIntent = manualRetryIntentRef.current;
      const useRetryIntent = !!retryIntent && retryIntent.fromKey !== capturedKey;
      if (useRetryIntent) manualRetryIntentRef.current = null;
      // 手动重试保留 seek/冻结位置（整改 H7，不只靠 resumePosition
      // prop）；显式 seek 意图次之；否则 resumePosition
      const rp = useRetryIntent
        ? (retryIntent as { target: number }).target
        : positionIntentExplicitRef.current
          ? positionIntentRef.current
          : stateRef.current.resumePosition || 0;
      const origin = useRetryIntent || firstAttemptKeyRef.current !== capturedKey
        ? "switch" : "first-open";
      const dur = player.duration || 0;
      const target = positionToApply({
        origin, seconds: rp, attemptKey: capturedKey,
        appliedAttemptKey: resumeAppliedAttemptRef.current,
        duration: dur > 0 && Number.isFinite(dur) ? dur : undefined,
      });
      if (target !== null) {
        resumeAppliedAttemptRef.current = capturedKey;
        positionIntentRef.current = target;
        positionIntentExplicitRef.current = false;
        lastSeekRef.current = { attemptKey: capturedKey, target, at: Date.now() };
        if (!(dur > 0)) pendingResumeRef.current = { attemptKey: capturedKey, target };
        try {
          player.currentTime = target;
          setCurrentTime(target);
        } catch {
          /* 忽略 */
        }
        logFeedback(`操作 播放器 位置应用 resume: 目标=${Math.round(target)}秒 origin=${origin} 第${stateRef.current.selectedEpisode || 1}集`);
      } else if (rp > 0) {
        logFeedback(`操作 播放器 位置跳过 resume: 目标=${Math.round(rp)}秒 origin=${origin} 原因=${resumeAppliedAttemptRef.current === capturedKey ? "同attempt已应用" : "首次续播门槛"}`);
      }
    });
    on("videoTrackChange", () => {
      try {
        const tracks = (player as any).availableVideoTracks || [];
        const hs = tracks.map((tr: any) => tr?.size?.height || tr?.height || 0); setTrackHeights(hs); applyQualityRef.current(hs);
      } catch {
        /* 忽略 */
      }
    });
    on("playToEnd", () => {
      const s = stateRef.current;
      const dur = player.duration || 0;
      const cur = player.currentTime || 0;
      // 仅当真实播到尾才处理：时长须为正常正片长度（>60 秒）、已真实播放过（>10 秒）
      // 且位置贴近结尾。空流/404/缓冲失败阶段 expo-video 也会误发 playToEnd
      // （duration 异常小或为 0），一律忽略，避免误弹「下一集」、误标历史已看完、
      // 连播/循环时误跳集。
      const reachedEnd = dur > 60 && cur > 10 && cur >= dur - 2;
      if (!reachedEnd) return;
      if (s.loopSingle) {
        try {
          player.currentTime = 0;
          player.play();
        } catch {
          /* 忽略 */
        }
        setCurrentTime(0);
        setIsPlaying(true);
      } else if (s.autoPlay && playNextRef.current(true)) {
        // 自动连播跳下一集（新 attempt），不置 ended
      } else if (reachedEnd) {
        // H3：autoPlay 开但无下一集（最后一集/单片）同落 ended
        // 重播钮 + 标播完，不留无钮死区
        if (slowBufferTimerRef.current) { clearTimeout(slowBufferTimerRef.current); slowBufferTimerRef.current = null; }
        setIsPlaying(false);
        patchAttempt({ ended: true, slowBuffer: false });
        if (!s.isLive) onEndedMark();
      }
    });
    return () => {
      subs.forEach((s) => {
        try {
          s?.remove?.();
        } catch {
          /* 忽略 */
        }
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 监听只随 player/attemptKey（已含条目/源/集/launch/retry）订阅一次；patchAttempt/setBuffering/setEnded/setSlowBuffer 是普通函数每渲染新引用，补入会随 timeUpdate 每次 setState 重渲染反复注销重订阅全部播放器事件；回调内状态读 stateRef/attemptKeyRef 最新值，onProgress 读 onProgressRef 最后提交回调（语言变化不换 attempt 也不用旧回调），onEndedMark/t 随 attempt 刷新、语言单独变化不刷新（播放器覆盖期间语言设置不可达）
  }, [player, attemptKey]);

  // 控制栏自动隐藏：播放中 3 秒无操作淡出；锁屏时强制隐藏；暂停 / 抽屉打开 / 拖动时常驻
  useEffect(() => {
    if (locked) {
      setControlsVisible(false);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      return;
    }
    if (!isPlaying || sheet || scrubbing) {
      setControlsVisible(true);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      return;
    }
    resetHideTimer();
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, [isPlaying, sheet, locked, scrubbing]);

  // 打开资源抽屉 / 播放失败时测速（已测过的源不重复测）
  useEffect(() => {
    if (sheet === "sources" && item.title) probe(item.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在资源抽屉打开（sheet 变 sources）时测速一次；item.title 变化或 probe 随源池换引用时补入会在抽屉开着期间重复测速，片名取打开时刻快照（probe 内另有新鲜度防重）
  }, [sheet]);
  useEffect(() => {
    if (error && item.title) probe(item.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 error 置真时测速供自动/手动切源；probe 随源池换引用或 item.title 变化时补入会在错误态持续期间反复测速，片名取报错时刻快照
  }, [error]);
  // 失败播报单通道（整改 Low）：只走失败标题 accessibilityLiveRegion，
  // 不再 announceForAccessibility 双通道重复播报（同骨架失败）。
  // M1 状态兜底：拖动中 error/locked/isLive 使底栏（或进度行）
  // 卸载，onPressOut 永不发，scrubbing 卡死 true 会让自动隐藏
  // 失效、拖动 HUD 常驻；三入口置真即清（ref+state 同步）。
  useEffect(() => {
    if (!error && !locked && !isLive) return;
    scrubbingRef.current = false;
    setScrubbing(false);
  }, [error, locked, isLive]);

  // 失败态手势失效（UI Medium①）：报错瞬间清掉在途手势——长按计时
  // 跨报错不得触发 2 倍速，拖进度目标/HUD/双击指示一并作废。
  useEffect(() => {
    if (!error) return;
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
    if (seekClearRef.current) clearTimeout(seekClearRef.current);
    longPressFiredRef.current = false;
    gestureEngagedRef.current = false;
    gestureStartRef.current = null;
    scrubTargetRef.current = null;
    lastTapRef.current = null;
    setGestureHud(null);
    setSeekIndicator(null);
    setFastForward(false);
  }, [error]);

  // 播放失败自动切源：探活到流层通过的最快其他源自动切过去（每部片最多自动切 2 次，
  // 切过的源不再回切；用户已打开资源抽屉手动选源时不抢）。切完仍失败则停在错误层手动处理。
  const probesRef = useRef(probes);
  probesRef.current = probes;
  const currentTimeRef = useRef(0);
  currentTimeRef.current = currentTime;
  // 续播秒数：state 快照可能未落定，取播放器实时位置兜底；NaN/负数剔除，
  // 超过时长（切集后陈旧位置）钳到时长，避免过续播
  const resumeSeconds = () => {
    // 位置意图单一事实源：error 后 player 位置被重置 0 不污染意图
    const sec = freezePositionIntent({
      intentSeconds: positionIntentRef.current,
      playerSeconds: typeof player.currentTime === "number" ? player.currentTime : 0,
      stateSeconds: currentTimeRef.current,
      error: !!stateRef.current.error,
      intentExplicit: positionIntentExplicitRef.current,
    });
    const dur = player.duration;
    return typeof dur === "number" && Number.isFinite(dur) && dur > 0 ? Math.min(sec, dur) : sec;
  };
  const bufferingRef = useRef(false);
  bufferingRef.current = buffering;
  const autoSwitchRef = useRef<{ title: string; tried: Set<string>; count: number }>({ title: "", tried: new Set(), count: 0 });
  // 同一 attempt 只自动切一次（probes 变化/骨架开关重跑 effect 不重复
  // 触发）。pending 键 attemptKey（含单调代次、launchTick/retryTick），
  // 不只键 playIdentity：切走再切回同源同集是新 attempt（代次递增），
  // 旧 pending 不得复活拦截；同 attempt 防重复不变，总次数上限 2 兜底。
  // attemptKey 已含 launchTick，无需再靠 launchTick 清除 pending。
  const autoSwitchPendingRef = useRef("");
  // 切源后旧 error 态重置前 effect 重跑不得对新源再触发自动切
  // （二次误切）；新源真报错时 statusChange 更新错误归属身份
  const triggerAutoSwitch = (reason: "error" | "buffering" | "first-frame-timeout"): boolean => {
    const st = autoSwitchRef.current;
    if (st.title !== item.title) {
      autoSwitchRef.current = { title: item.title, tried: new Set(), count: 0 };
    }
    const cur = autoSwitchRef.current;
    if (cur.count >= 2) {
      logFeedback(`操作 播放器 自动切源被拒绝: ${item.title} 第${selectedEpisode}集 reason=${reason} 原因=已达上限2次`);
      return false;
    }
    if (autoSwitchPendingRef.current === attemptKey) {
      logFeedback(`操作 播放器 自动切源被拒绝: ${item.title} 第${selectedEpisode}集 reason=${reason} 原因=同attempt切源进行中`);
      return false;
    }
    if (item.cmsSourceApi) cur.tried.add(item.cmsSourceApi);
    // M1：选源排除停用/已试源、按 streamMs 选（fastestOtherSource 内）
    const best = fastestOtherSource(probesRef.current, videoSources, item.cmsSourceApi, cur.tried, { title: item.title, year: item.year, targetEpisode: selectedEpisode, adultFilter, hideAdultSource });
    pendingPausedRef.current = null;
    if (onAutoSwitch) {
      // M1：走 resolver 换源池（池内按名竞速、排除当前/已试源）；
      // 换源无 toast，源名旁小转圈、落定后源名直接更新
      autoSwitchPendingRef.current = attemptKey;
      cur.count += 1;
      logFeedback(`操作 播放器 自动切源走换源池: ${item.title} 第${selectedEpisode}集 reason=${reason} 第${cur.count}次 排除=${cur.tried.size}个`);
      void best;
      emitBufferLogRef.current({
        type: "end", attemptId: bufferAttemptId, at: Date.now(), recovery: "switch",
        title: item.title, episode: selectedEpisode,
      });
      setSwitchingSourceLogged(true, "换源开始");
      onAutoSwitch(resumeSeconds(), [...cur.tried]);
      return true;
    }
    // 无 resolver 回调的旧调用方：探活单源回落
    if (!best || [...cur.tried].some((a) => normalizeUrlKey(a) === normalizeUrlKey(best.src.api))) {
      logFeedback(`操作 播放器 自动切源被拒绝: ${item.title} 第${selectedEpisode}集 reason=${reason} 原因=无可用候选源`);
      return false;
    }
    cur.tried.add(best.src.api);
    cur.count += 1;
    emitBufferLogRef.current({
      type: "end", attemptId: bufferAttemptId, at: Date.now(), recovery: "switch",
      title: item.title, episode: selectedEpisode,
    });
    setSwitchingSourceLogged(true, "换源开始");
    onSwitchSource(best.src, resumeSeconds(), true);
    return true;
  };
  const triggerAutoSwitchRef = useRef(triggerAutoSwitch);
  triggerAutoSwitchRef.current = triggerAutoSwitch;
  const errorSuppressedRef = useRef("");
  useEffect(() => {
    if (!error || isLive || sheet || accessibilityHidden) return;
    if (errorIdentityRef.current !== playIdentity) return;
    if (errorLaunchTickRef.current !== (launchTick ?? 0)) return;
    // B3/D4：暂停或锁屏时报错只落失败页，不自动切不烧上限；
    // 解锁/恢复后不追溯自动切（同 attempt 抑制，手动重试新 attempt）
    if (userPaused || locked) { errorSuppressedRef.current = attemptKey; return; }
    if (errorSuppressedRef.current === attemptKey) return;
    triggerAutoSwitch("error");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- triggerAutoSwitch 是普通函数每渲染新引用，补入会每渲染重跑自动切源判定（靠 pending/抑制守卫挡重复）；isLive/launchTick/playIdentity 是与报错时刻 errorIdentityRef/errorLaunchTickRef 对账的身份守卫快照，触发键 error/probes/抽屉/遮盖/暂停/锁屏/attemptKey 已在依赖
  }, [error, probes, sheet, accessibilityHidden, userPaused, locked, attemptKey]);

  // 探活前移（CR-20261231）：起播 1 秒未出画面即后台探候选（详情
  // 探活同池复用、新鲜度防重），不等 buffering/2 秒；1 秒内出画面
  // 的健康起播不白探全源。门控 partial 不延期后探活结果主要供
  // 选源排序/Toast。已出画面/直播/报错不探
  useEffect(() => {
    if (isLive || error || !item.title || accessibilityHidden) return;
    const key = attemptKey;
    const timer = setTimeout(() => {
      if (stateRef.current.attemptKey !== key) return;
      if (frameSeenKeyRef.current === key) return;
      if (stateRef.current.error || stateRef.current.isLive || stateRef.current.userPaused) return;
      probe(item.title);
    }, 1000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随 attemptKey 等触发键在 attempt 后 2 秒探候选一次；probe 随源池换引用时补入会 cleanup 清掉 2 秒计时并重新计时，源池频繁变化时探活被无限推迟；片名已在依赖
  }, [attemptKey, isLive, error, item.title, accessibilityHidden]);

  // 持续缓冲计时（整改 M6 seek 重置封顶 bufferingElapsedMs 依据）
  useEffect(() => {
    if (buffering) {
      if (bufferingSinceRef.current.key !== attemptKey || bufferingSinceRef.current.since === 0) {
        bufferingSinceRef.current = { key: attemptKey, since: Date.now() };
      }
    } else {
      bufferingSinceRef.current = { key: attemptKey, since: 0 };
    }
  }, [buffering, attemptKey]);

  // 探活只挂 buffering=true 时触发（起播计时本身不依赖 buffering，
  // 覆盖无 loading 事件的挂死；探活结果供切源选源/Toast 用）
  useEffect(() => {
    if (!buffering || error || isLive || !item.title || accessibilityHidden) return;
    probe(item.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 buffering 置真边沿探候选；isLive/item.title 只作本轮守卫与片名快照，probe 随源池换引用时补入会在持续缓冲期间反复测速
  }, [buffering, error, accessibilityHidden]);

  // 自动切源双阶段计时（frameSeen 互斥，与报错共用上限 2 次、走
  // resolver 换源池带进度续播；直播永不切，error 清计时）：
  // 未出画面锚 attempt 落定计 firstFrameSwitchMs；出画面后持续
  // buffering 计 bufferSwitchMs。抽屉/骨架遮盖/用户暂停挂起，
  // 恢复重计满阈值；切集/换片/重试 attempt 变化重计，卸载清理。
  // 回调读 stateRef 最新值判定挂起/身份，不读 effect 旧闭包。
  const switchTimerSuspended = (key: string): boolean => {
    const s = stateRef.current;
    return (
      s.attemptKey !== key ||
      !!s.sheet ||
      !!s.accessibilityHidden ||
      !!s.userPaused ||
      !!s.locked ||
      !!s.error ||
      !!s.isLive
    );
  };
  // 候选门控（CR-20261231 收紧）：partial（探活在途）不延期到点
  // 即切（证据迟到不拖用户，池竞速收集证据）；slow-confirmed
  // （合格候选 streamMs>=4000 实证全慢）短延期硬上限 +2000ms；
  // fast/无证据立即切。S3 流层口径不变（总 ms 不替代 streamMs）。
  // 源池最新引用：gate 计时闭包跨渲染，候选判定必须读最新池
  // （重试后补入候选源时旧闭包会误判无候选落失败页）
  const videoSourcesRef = useRef(videoSources);
  videoSourcesRef.current = videoSources;
  const getHealthLedgerRef = useRef(getHealthLedger);
  getHealthLedgerRef.current = getHealthLedger;
  const candidateGate = () => {
    const st = autoSwitchRef.current;
    const tried = st.title === item.title ? st.tried : undefined;
    const opts = { title: item.title, year: item.year, targetEpisode: selectedEpisode, adultFilter, hideAdultSource };
    const gateStreamMs = candidateGateStreamMs(probesRef.current, videoSourcesRef.current, item.cmsSourceApi, tried, opts);
    const curKey = normalizeUrlKey(item.cmsSourceApi || "");
    const triedKeys = new Set([...(tried || [])].map((a) => normalizeUrlKey(a)));
    const anyProbing = videoSourcesRef.current.some((src) =>
      src.enabled && normalizeUrlKey(src.api) !== curKey && !triedKeys.has(normalizeUrlKey(src.api)) &&
      !((adultFilter || hideAdultSource) && src.isAdult) &&
      probesRef.current[src.id]?.status === "probing");
    return { ...gateDecision({ gateStreamMs, anyProbing }), gateStreamMs, anyProbing };
  };
  const scheduleAutoSwitchGate = (
    reason: "first-frame-timeout" | "buffering",
    thresholdMs: number,
    key: string,
    guard: () => boolean,
    elapsedMs: number = thresholdMs,
  ) => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    let done = false;
    const fire = () => {
      if (done || switchTimerSuspended(key) || !guard()) return;
      done = true;
      // B3-03 gate 判定行进日志：超时必换、无候选/达上限落失败页
      const st = stateRef.current;
      const tried = autoSwitchRef.current.title === item.title ? autoSwitchRef.current.tried : new Set<string>();
      // 整改 L2 gate 候选计数：按 api 归一去重（同 api 多行只算
      // 1 个候选，与换源池 deduped 口径一致，不虚报有候选）。
      // 轮3：排除播放熔断（含 known playHost）/搜索熔断/不支持
      // 搜索/测试源——这些进不了换源池（partitionPlayCandidates
      // 硬排除），计入会虚报有候选、switch 后才落 no-candidate。
      // 全为熔断类时半开恰 1 个（与池半开口径一致不死胡同）；
      // 不支持搜索/测试源永不半开。
      const gateLedger: HealthLedger = (() => {
        try { return getHealthLedgerRef.current?.() || {}; } catch { return {}; }
      })();
      const gateNow = Date.now();
      const candidateKeys = new Set<string>();
      const halfOpenKeys = new Set<string>();
      for (const src of videoSourcesRef.current) {
        if (!src.enabled) continue;
        const k = normalizeUrlKey(src.api);
        if (!k || k === normalizeUrlKey(item.cmsSourceApi || "")) continue;
        if ([...tried].some((a) => normalizeUrlKey(a) === k)) continue;
        if ((adultFilter || hideAdultSource) && src.isAdult) continue;
        if (isTestSource(src)) continue;
        if (isUnsupportedSearch(gateLedger, src.api, gateNow)) continue;
        if (playHealthTierForSource(gateLedger, src.api, gateNow) === 2
          || isSearchCircuitOpen(gateLedger, src.api, gateNow)) {
          halfOpenKeys.add(k);
          continue;
        }
        candidateKeys.add(k);
      }
      const candidateCount = candidateKeys.size > 0
        ? candidateKeys.size
        : (halfOpenKeys.size > 0 ? 1 : 0);
      const decision = autoSwitchDecision({
        reason, elapsedMs, thresholdMs: elapsedMs,
        frameSeen: !!st.frameSeen, buffering: !!st.buffering, isLive: !!st.isLive,
        userPaused: !!st.userPaused, sheetOpen: !!st.sheet, locked: !!st.locked,
        error: !!st.error,
        attempts: autoSwitchRef.current.title === item.title ? autoSwitchRef.current.count : 0,
        maxAttempts: 2, candidateCount,
      });
      logFeedback(`操作 播放器 gate判定: ${item.title} 第${selectedEpisode}集 thresholdMs=${thresholdMs} elapsedMs=${elapsedMs} ${decision.logReason}`);
      const landFailure = (why: string) => {
        errorSuppressedRef.current = key;
        errorIdentityRef.current = playIdentity;
        errorLaunchTickRef.current = launchTick ?? 0;
        patchAttempt({ error: true, buffering: false, slowBuffer: false }, key);
        setIsPlaying(false);
        logFeedback(`操作 播放器 自动切源落失败页: ${item.title} 第${selectedEpisode}集 reason=${reason} 原因=${why}`);
      };
      if (decision.action === "fail") { landFailure(decision.logReason); return; }
      if (decision.action !== "switch") return;
      const ok = triggerAutoSwitchRef.current(reason);
      if (!ok && autoSwitchPendingRef.current !== key) landFailure("no-candidate");
    };
    const first = setTimeout(() => {
      if (done || switchTimerSuspended(key) || !guard()) return;
      const decision = candidateGate();
      if (decision.action === "switch") { fire(); return; }
      logFeedback(`操作 播放器 自动切源延期: ${item.title} 第${selectedEpisode}集 reason=${reason} 候选慢 streamMs=${decision.gateStreamMs} 硬上限+${decision.maxDeferMs}ms`);
      const hardAt = Date.now() + decision.maxDeferMs;
      const recheck = () => {
        if (done || switchTimerSuspended(key) || !guard()) return;
        if (candidateGate().action === "switch" || Date.now() >= hardAt) { fire(); return; }
        timers.push(setTimeout(recheck, Math.min(1000, Math.max(1, hardAt - Date.now()))));
      };
      timers.push(setTimeout(recheck, Math.min(1000, decision.maxDeferMs)));
    }, thresholdMs);
    timers.push(first);
    return () => { done = true; timers.forEach(clearTimeout); };
  };
  useEffect(() => {
    if (frameSeen || error || isLive || !item.title || sheet || accessibilityHidden || userPaused || locked) return;
    const key = attemptKey;
    return scheduleAutoSwitchGate("first-frame-timeout", firstFrameSwitchMs, key,
      () => frameSeenKeyRef.current !== key);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scheduleAutoSwitchGate 是普通函数每渲染新引用，补入会随每次重渲染 cleanup 清计时并重排 8 秒首帧阈值、计时永不到期；触发条件（frameSeen/error/直播/片名/抽屉/遮盖/暂停/锁屏/attemptKey）已全在依赖，回调内读 stateRef/probesRef 最新值
  }, [frameSeen, error, isLive, item.title, sheet, accessibilityHidden, userPaused, locked, attemptKey, seekResetTick]);
  useEffect(() => {
    if (!frameSeen || !buffering || error || isLive || !item.title || sheet || accessibilityHidden || userPaused || locked) return;
    const key = attemptKey;
    // 整改 M6 buffering 闪断累计：恢复 <1s 再缓冲不重排满阈值，
    // 累计缓冲满阈值即切；恢复 >=1s 视为真恢复清累计；seek
    // 重置（seekResetTick 变化）清累计重排
    const acc = bufferAccRef.current;
    if (acc.key !== key) {
      bufferAccRef.current = { key, accumulatedMs: 0, since: 0, lastEndAt: 0, seekTick: seekResetTick };
    } else if (acc.seekTick !== seekResetTick) {
      acc.accumulatedMs = 0;
      acc.seekTick = seekResetTick;
    } else if (acc.lastEndAt > 0 && Date.now() - acc.lastEndAt >= 1000) {
      acc.accumulatedMs = 0;
    }
    const cur = bufferAccRef.current;
    cur.since = Date.now();
    const remainingMs = Math.max(0, bufferSwitchMs - cur.accumulatedMs);
    const cleanupGate = scheduleAutoSwitchGate("buffering", remainingMs, key,
      () => bufferingRef.current && frameSeenKeyRef.current === key, bufferSwitchMs);
    return () => {
      cleanupGate();
      if (cur.since > 0) {
        cur.accumulatedMs += Date.now() - cur.since;
        cur.since = 0;
        cur.lastEndAt = Date.now();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scheduleAutoSwitchGate 是普通函数每渲染新引用，补入会随每次重渲染 cleanup 清计时并重排 15 秒缓冲阈值、计时永不到期；触发条件（frameSeen/buffering/error/直播/片名/抽屉/遮盖/暂停/锁屏/attemptKey）已全在依赖，回调内读 stateRef/probesRef 最新值
  }, [frameSeen, buffering, error, isLive, item.title, sheet, accessibilityHidden, userPaused, locked, attemptKey, seekResetTick]);

  // 外挂字幕：设置里保存的默认字幕 URL；.vtt 直通解析，.srt 先经 srtToVtt 转码。
  // expo-video 无外挂字幕文件 API，改为自渲染覆盖层；拉取/转换失败不显示字幕、Toast 提示。
  useEffect(() => {
    const u = (prefs.subtitleUrl || "").trim();
    if (!subtitlesOn || !u) {
      setSubtitleCues([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchWithTimeout(proxyFetchUrl(u, getGeneralProxyBase()));
        if (!res.ok) throw new Error("HTTP " + res.status);
        const raw = await res.text();
        const vtt = /\.srt(\?|#|$)/i.test(u) ? srtToVtt(raw) : raw;
        const cues = parseVttCues(vtt);
        if (!cues.length) throw new Error("empty subtitle");
        if (!cancelled) setSubtitleCues(cues);
      } catch {
        if (!cancelled) {
          setSubtitleCues([]);
          showToast(t("subtitleLoadFail"));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随字幕开关/URL/条目变化拉取解析；showToast/t 只用于拉取失败 Toast 文案快照，t 随语言换引用时补入会切语言重拉字幕文件
  }, [subtitlesOn, prefs.subtitleUrl, item.id]);
  const activeCue = subtitleCues.find((c) => currentTime >= c.start && currentTime <= c.end);

  // ---- 手势（PanResponder）：单击显隐/播放暂停、双击±10、长按2倍速、亮度/音量/横滑进度 ----
  const handleTap = (side: string) => {
    if (stateRef.current.error) return;
    if (gestureEngagedRef.current) {
      gestureEngagedRef.current = false;
      return;
    }
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    if (stateRef.current.locked) {
      handleLockedTap();
      return;
    }
    if (orientPendingNow()) return; // S13 pending 期双击 seek/单击显隐无效
    const now = Date.now();
    const last = lastTapRef.current;
    if (last && now - last.time < 350 && last.side === side) {
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
      lastTapRef.current = null;
      if (seekBy(side === "back" ? -10 : 10, "手势双击")) showSeekIndicator(side);
      resetHideTimer();
      return;
    }
    lastTapRef.current = { time: now, side };
    tapTimerRef.current = setTimeout(() => {
      lastTapRef.current = null;
      // Q9：单击只显隐控制层，暂停只点暂停钮（YouTube 惯例）
      if (!stateRef.current.controlsVisible) {
        setControlsVisible(true);
        logFeedback("操作 播放器 手势 单击控制层显隐: 显示");
        resetHideTimer();
      } else {
        setControlsVisible(false);
        logFeedback("操作 播放器 手势 单击控制层显隐: 隐藏");
      }
    }, 350);
  };

  const gestureResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        // 失败态手势失效：不记录起点、不启长按计时（重试/返回钮为
        // 子 Pressable，不经此层，仍可点）
        if (stateRef.current.error) {
          gestureStartRef.current = null;
          return;
        }
        // S13 pending 期手势不记录起点（锁屏双击解锁除外）
        if (orientPendingNow() && !stateRef.current.locked) {
          gestureStartRef.current = null;
          return;
        }
        longPressFiredRef.current = false;
        gestureEngagedRef.current = false;
        gestureKindRef.current = null;
        const { locationX, locationY } = e.nativeEvent;
        gestureStartRef.current = {
          x: locationX,
          y: locationY,
          left: locationX < (zoneWidthRef.current || 300) / 2,
          brightness: brightnessRef.current,
          volume: playerRef.current?.volume ?? 1,
          time: playerRef.current?.currentTime ?? 0,
          ts: Date.now(),
        };
        if (stateRef.current.locked) return;
        resetHideTimerRef.current();
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = setTimeout(() => {
          if (stateRef.current.error || orientPendingNow()) return;
          longPressFiredRef.current = true;
          setFastForward(true);
        }, 600);
      },
      onPanResponderMove: (e) => {
        const st = gestureStartRef.current;
        if (!st || stateRef.current.locked || stateRef.current.error || orientPendingNow()) return;
        // 长按倍速已触发后滑动不补 seek/亮度/音量，松手只恢复倍速
        if (longPressFiredRef.current) { scrubTargetRef.current = null; return; }
        const { locationX, locationY } = e.nativeEvent;
        const dy = st.y - locationY;
        const dx = locationX - st.x;
        // 方向占优仲裁（classifyGesture）：engage 后锁定一类不中途改判，
        // 起点半屏分区左亮度右音量，跨中线不切换
        if (!gestureKindRef.current) {
          const kind = classifyGesture({ dx, dy: -dy, startX: st.x, zoneW: zoneWidthRef.current || 300 });
          if (kind === "tap") return;
          gestureKindRef.current = kind;
        }
        if (gestureKindRef.current === "seek") {
          gestureEngagedRef.current = true;
          if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
          const d = playerRef.current?.duration || stateRef.current.duration || 0;
          const w = zoneWidthRef.current || 300;
          const rawTarget = (st.time || 0) + scrubDeltaSeconds(dx, w, d || 0);
          const target = d > 0 ? Math.max(0, Math.min(d, rawTarget)) : Math.max(0, rawTarget);
          scrubTargetRef.current = target;
          setGestureHud({ type: "scrub", value: formatPlayerTime(target), delta: Math.round(target - (st.time || 0)) });
          return;
        }
        gestureEngagedRef.current = true;
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        if (gestureKindRef.current === "brightness") {
          const b = Math.min(1.5, Math.max(0.3, st.brightness + verticalGestureDelta(dy, zoneHeightRef.current)));
          setBrightness(b);
          void Brightness.setBrightnessAsync(Math.min(1, Math.max(0.05, b))).catch(() => {});
          setGestureHud({ type: "brightness", value: Math.round(b * 100) });
        } else if (playerRef.current) {
          const vol = Math.min(1, Math.max(0, st.volume + verticalGestureDelta(dy, zoneHeightRef.current)));
          try {
            playerRef.current.volume = vol;
          } catch {
            /* 忽略 */
          }
          setGestureHud({ type: "volume", value: Math.round(vol * 100) });
        }
      },
      onPanResponderRelease: (_e) => {
        const st = gestureStartRef.current;
        // 失败态松手不跳转/不点按：只清在途手势状态
        if (stateRef.current.error) {
          scrubTargetRef.current = null;
          gestureStartRef.current = null;
          setGestureHud(null);
          if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
          if (fastForwardRef.current) setFastForward(false);
          gestureEngagedRef.current = false;
          longPressFiredRef.current = false;
          return;
        }
        if (scrubTargetRef.current !== null && playerRef.current) {
          // 横滑松手与双击/进度条同口径：立即落位、pending 无效
          seekToAbsoluteRef.current(scrubTargetRef.current, "手势横滑");
        }
        scrubTargetRef.current = null;
        gestureStartRef.current = null;
        setGestureHud(null);
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        if (fastForwardRef.current) setFastForward(false);
        // 点按（位移小、时长短）：交给单击/双击逻辑
        if (st && !gestureEngagedRef.current && !longPressFiredRef.current && Date.now() - st.ts < 300) {
          handleTapRef.current(st.left ? "back" : "fwd");
        } else {
          gestureEngagedRef.current = false;
          longPressFiredRef.current = false;
        }
      },
      onPanResponderTerminate: () => {
        scrubTargetRef.current = null;
        gestureStartRef.current = null;
        setGestureHud(null);
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        if (fastForwardRef.current) setFastForward(false);
        gestureEngagedRef.current = false;
        longPressFiredRef.current = false;
      },
    }),
  ).current;
  // PanResponder 回调读最新值（Responder 只创建一次）
  const playerRef = useRef(player);
  playerRef.current = player;
  const brightnessRef = useRef(brightness);
  brightnessRef.current = brightness;
  const zoneWidthRef = useRef(zoneWidth);
  zoneWidthRef.current = zoneWidth;
  const zoneHeightRef = useRef(zoneHeight);
  zoneHeightRef.current = zoneHeight;
  const fastForwardRef = useRef(fastForward);
  fastForwardRef.current = fastForward;
  const resetHideTimerRef = useRef(resetHideTimer);
  resetHideTimerRef.current = resetHideTimer;
  const handleTapRef = useRef(handleTap);
  handleTapRef.current = handleTap;

  // 自定义进度条：点按/拖动 seek（CR-20261231）：拖动中只更新
  // scrub 显示与目标 ref（不落位、不逐 move 记日志），松手落位
  // 一次记一条日志（缓冲中立即落位不等出画面）；点按 grant+release
  // 同位置即点按落位。terminate 取消不落位。
  const seekToFraction = (locationX: number, apply: boolean) => {
    if (orientPendingNow()) return; // S13 pending 期进度条拖动无效
    const w = trackWidthRef.current;
    if (!w) return;
    const frac = Math.max(0, Math.min(1, locationX / w));
    const d = player.duration || duration || 0;
    if (!(d > 0)) return;
    const target = frac * d;
    trackScrubTargetRef.current = target;
    setScrubTime(target);
    if (apply) seekToAbsolute(target, "进度条");
  };
  const trackWidthRef = useRef(trackWidth);
  trackWidthRef.current = trackWidth;
  const trackResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        if (orientPendingNow()) return; // S13
        scrubbingRef.current = true;
        setScrubbing(true);
        seekToFractionRef.current(e.nativeEvent.locationX, false);
      },
      onPanResponderMove: (e) => {
        // M1 move 守卫：未 grant/已 out/被兜底清后 Pressability
        // 仍无条件续发 onPressMove，不得 seek 或复活 HUD
        if (!scrubbingRef.current) return;
        if (orientPendingNow()) return; // S13
        seekToFractionRef.current(e.nativeEvent.locationX, false);
      },
      onPanResponderRelease: (e) => {
        const wasScrubbing = scrubbingRef.current;
        clearScrubbing();
        if (!wasScrubbing || orientPendingNow()) { trackScrubTargetRef.current = null; return; }
        const x = e?.nativeEvent?.locationX;
        if (typeof x === "number" && Number.isFinite(x)) {
          seekToFractionRef.current(x, true);
        } else if (trackScrubTargetRef.current !== null) {
          seekToAbsoluteRef.current(trackScrubTargetRef.current, "进度条");
        }
        trackScrubTargetRef.current = null;
      },
      onPanResponderTerminate: () => {
        trackScrubTargetRef.current = null;
        clearScrubbing();
      },
    }),
  ).current;
  const seekToFractionRef = useRef(seekToFraction);
  seekToFractionRef.current = seekToFraction;

  const openSheet = (name: "more" | "speed" | "episodes" | "sources" | "subtitles") => {
    if (orientPendingNow()) return; // S13 pending 期字幕/画质/倍速/选集/资源禁用
    setSheet(name);
  };
  const lockPlayer = () => {
    if (orientPendingNow()) return; // S13 pending 期锁定禁用
    clearSlowTimer();
    patchAttempt({ slowBuffer: false });
    setLocked(true);
    setControlsVisible(false);
    logFeedback("操作 播放器 控件 锁屏点击控制层隐藏");
    showToast(t("lockedTapHint"));
  };

  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedFrac = duration > 0 ? Math.min(1, bufferedPos / duration) : 0;
  const enabledCount = videoSources.filter((s) => s.enabled).length;
  const ep = getEpisodePage(item.episodes || 1, episodePage, episodeDesc);
  const showUi = controlsVisible && !scrubbing && !locked;
  // 中心三钮：缓冲期 ±10 保留（第二批整改），转圈独立右上角；
  // 图标按意图不按 isPlaying
  const endedNext = ended && isDrama && selectedEpisode < (item.episodes || 1);
  const rawLoading = buffering || !hasFrame;
  const intentPlaying = !ended && (isPlaying || (rawLoading && !userPaused && !ended && !error)) && !userPaused;
  // B3-06 阶段判定：首帧前只转圈、播放态控件（进度行/正在播放
  // 标签）不显；中心暂停入口保留（第二批唯一暂停入口口径不变）
  const phaseInfo = playbackPhase({ frameSeen: hasFrame, error, buffering, playing: isPlaying });
  const isLoading = intentPlaying && phaseInfo.showSpinner && rawLoading && !locked && !error && !ended;
  // B3-09 横屏几何取真实屏幕尺寸（非 PiP/竖屏 window）：screen
  // 为横屏口径时才采用，竖屏/分屏仍用 window。整改 L3 window
  // 校验：window 须同为横屏且接近全屏（宽高均 >=screen 的
  // 80%），PiP/分屏小窗不得套全屏 screen 几何溢出
  const screenDims = Dimensions.get("screen");
  const useScreenDims = layoutLandscape
    && Number.isFinite(screenDims.width) && Number.isFinite(screenDims.height)
    && screenDims.width > screenDims.height
    && windowWidth > windowHeight
    && windowWidth >= screenDims.width * 0.8
    && windowHeight >= screenDims.height * 0.8;
  const geoWidth = useScreenDims ? screenDims.width : windowWidth;
  const geoHeight = useScreenDims ? screenDims.height : windowHeight;
  // 几何日志（CR-20261231 查证口径，CR-20270101 改落定后记，
  // 整改轮2 L3 合并单记）：窗口/screen/geo/insets/比例/黑边对称
  // 量进诊断日志，真机截图量左右黑边差与日志对账。依赖窗口尺寸
  // 且仅窗口已转横时记——旧口径只依赖方向锁，翻转瞬间窗口未
  // 更新，快照记竖屏值且永不重记。黑边按 geo 口径算（套 screen
  // 几何时与实际渲染同源）。CR-20270102 补 zone 实测（onLayout
  // 落定值）：只记窗口/geo 查不出视频区实际高溢出（471>388），
  // zone 才是 Yoga 落定证据。zone 未测（0）记「未测」，不拿
  // geo/窗口值冒充实测。
  // CR-20270102 整改轮 M1 守卫/去重：已测 zone 只有在布局已落
  // 横屏（layoutLandscape）时才评估——旋转前竖屏实测不得记进
  // 横屏行冒充当前几何；同一落定几何（窗口/screen/geo/zone/
  // insets/aspect 元组相同）重复触发、或中间不一致态后回到原
  // 几何，不重复记同一行（ref 元组去重，退横清 ref 下次重
  // 记）。zone 未测行保留旧口径兼容（仅窗口转横即记，
  // batch5-round2 L3 窗口转横恰一条），测到后元组变化再记。
  // 横屏 Low 日志补强 round2（2027-01-02）四项：
  // ③ mismatch 统一口径：期望 zone=min(geo,窗口) 逐边取小
  // （与 zone 样式钉死值同源），实测宽/高任一边与期望差>2dp
  // 才算 mismatch，每行标 zoneMismatchBasis=min(geo,window)；
  // 所有 mismatch 一律约 600ms 落定才记（真溢出 837x471 不被
  // 守卫吞、瞬时旧实测落定前纠正永不记，R2/R5 口径不变），
  // 不得按 geo/窗口双口径立即记。
  // ① 未落定 mismatch 退横不丢证据：pending 快照在退横当下
  // （意图退横 layout 落竖、或窗口直接转竖）补记恰一条含退
  // 横前窗口/实测 zone/zoneMismatch=1，原定时随 cleanup 取消
  // 不再补第二条；已纠正/已落定的 pending 已清，退横不补记。
  // ② insets 四边入依赖：横屏内 insets 单独变化（元组含四
  // 边）重记一行带新值，反复变化每变各记、同值去重；未落定
  // 期内变化以新快照替换 pending，落定行带新 insets 恰一条；
  // 竖屏窗口 insets 变化不记（窗口转竖分支只补记/清 ref）。
  // ⑥ 未测明确标注：单边为 0 仍未测，行含 zone=未测+
  // zoneMeasured=0、无推算数字、无 mismatch；实测行含
  // zone=<实测>+zoneMeasured=1；未测元组 zone 归一 0x0，单边
  // 0 变化不重复记同一未测行，实测后回 0 末行回未测口径。
  // fit/fill 切换 aspect 入依赖重记（元组含 aspect，去重不吞）。
  // 盲验 Low4 round3（2027-01-02）：
  // L-1 卸载补记：pending 定时器归 pending ref 所有（不随
  // effect cleanup 取消），卸载 cleanup 当下 flush 恰一条并
  // 取消定时；已纠正/已落定/已补记 pending 为空不重复。
  // L-2 意图退横伪行：本轮 layout 落横后意图退横、窗口未
  // 落竖期间不记几何行——未测时 geo 随 layout 翻回窗口口径
  // 也不得记伪行，期间 insets 变化同然（抑制标记至再进横
  // 或窗口落竖才清）。从未落横的宽窗（系统旋转/分屏、
  // desired 竖）保留旧口径：未测记一行、已测守卫不记
  // （batch5 B5R2-L3 窗口转横恰一条不退步）。
  // L-3 轮次去重：意图退横/窗口转竖即轮次界，flush 后清
  // 去重元组，窗口未落竖快速再进横同几何每轮各记一条；
  // 同轮内同元组仍去重。每行带递增 geoSeq：同几何多轮行
  // 文本不完全相同，不被反馈日志高频重复合并（10 秒窗第三
  // 次起合并）吞掉第三轮起的轮次证据。
  // L-4 zone 回 0 不吞 pending：pending 期 zone 回 0x0/单边
  // 0 不是纠正，保留原实测快照与原定时（久等落定记、退横/
  // 卸载提前 flush，总数恰一条），期间窗口/insets/aspect
  // 变化只更新快照附属字段；回 0 后测到正确值清 pending、
  // 测到新 mismatch 以新快照替换，只补新值。
  // 复审 Low-1 分数 dp 跨容差：去重元组纳入 mismatch 标志，
  // 舍入同值但跨容差（839.0 正常/839.4 mismatch）不互吞——
  // 正向走落定/退横补记、反向回正常新记一行；亚 dp 同侧
  // 变化舍入与标志均同，仍去重不刷行（不以原始浮点入元组）。
  const geoLogTupleRef = useRef("");
  const geoLogSeqRef = useRef(0);
  type GeoLogSnapshot = {
    windowWidth: number; windowHeight: number;
    screenWidth: number; screenHeight: number;
    geoWidth: number; geoHeight: number;
    zoneWidth: number; zoneHeight: number; zoneMeasured: boolean;
    insets: { left: number; right: number; top: number; bottom: number };
    aspect: "fit" | "fill";
  };
  const pendingGeoLogRef = useRef<{
    snapshot: GeoLogSnapshot;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  const geoLogTupleOf = (s: GeoLogSnapshot, zoneMismatch: boolean) => [
    Math.round(s.windowWidth), Math.round(s.windowHeight),
    Math.round(s.screenWidth), Math.round(s.screenHeight),
    Math.round(s.geoWidth), Math.round(s.geoHeight),
    s.zoneMeasured ? Math.round(s.zoneWidth) : 0,
    s.zoneMeasured ? Math.round(s.zoneHeight) : 0,
    Math.round(s.insets.left), Math.round(s.insets.right),
    Math.round(s.insets.top), Math.round(s.insets.bottom),
    s.aspect,
    // Low-1：mismatch 标志入元组，分数 dp 跨容差但舍入同值
    // 时正常/mismatch 两行不互吞；亚 dp 同侧标志不变仍去重
    zoneMismatch ? 1 : 0,
  ].join("x");
  // 实际记行函数定义在下方几何 effect 内守卫之后（守卫/
  // 依赖与记行同 effect，batch5 B5-03 静态口径），经 ref
  // 供退横/卸载 flush 调用；函数只读 refs 与导入，任一版
  // 本等价。pending 只在该 effect 守卫后创建、创建前 ref
  // 已赋值，故 flush 时 ref 必已赋值，空操作初值不吞证据
  const logGeoSnapshotRef = useRef<
    (s: GeoLogSnapshot, zoneMismatch: boolean) => void
  >(() => {});
  // L-2/L-3 轮次状态：上一轮 layout 是否落横、意图退横抑制
  const geoPrevLayoutRef = useRef(false);
  const geoIntentExitSuppressRef = useRef(false);
  const clearPendingGeoLog = () => {
    const pending = pendingGeoLogRef.current;
    if (pending?.timer) clearTimeout(pending.timer);
    pendingGeoLogRef.current = null;
  };
  const flushPendingGeoLog = () => {
    const pending = pendingGeoLogRef.current;
    if (!pending) return;
    pendingGeoLogRef.current = null;
    if (pending.timer) clearTimeout(pending.timer);
    logGeoSnapshotRef.current(pending.snapshot, true);
  };
  const flushPendingGeoLogRef = useRef(flushPendingGeoLog);
  flushPendingGeoLogRef.current = flushPendingGeoLog;
  // L-1：仅卸载时 flush 未落定 mismatch 恰一条（定时已取消，
  // 不再补第二条）；无 pending 时为空操作不多记伪行
  useEffect(() => () => flushPendingGeoLogRef.current(), []);
  useEffect(() => {
    const wasLayoutLandscape = geoPrevLayoutRef.current;
    geoPrevLayoutRef.current = layoutLandscape;
    const zoneMeasured = zoneWidth > 0 && zoneHeight > 0;
    if (!windowLandscape) {
      // 窗口直接转竖（系统旋转）或退横落竖：先补记未落定
      // mismatch 的退横前快照恰一条，再清去重元组作轮次界
      // （L-3 再进横同几何重记）并清意图退横抑制
      flushPendingGeoLog();
      geoLogTupleRef.current = "";
      geoIntentExitSuppressRef.current = false;
      return;
    }
    if (!layoutLandscape) {
      if (wasLayoutLandscape) geoIntentExitSuppressRef.current = true;
      if (geoIntentExitSuppressRef.current) {
        // 意图退横、窗口未落竖：补记未落定 mismatch 恰一条
        // 并清去重元组作轮次界，本期间不记任何几何行，未测
        // +screen≠window 也不记 geo 翻转伪行（L-2），insets
        // 变化重跑本分支同然
        flushPendingGeoLog();
        geoLogTupleRef.current = "";
        return;
      }
      if (zoneMeasured) {
        // 从未落横的宽窗已测 zone 守卫（旧口径）：竖屏/分屏
        // 实测不得记进横屏行；pending 为空不记不补
        flushPendingGeoLog();
        return;
      }
      // 从未落横的宽窗未测：落到下方记一行未测（旧口径，
      // batch5 B5R2-L3 窗口转横恰一条，元组去重防重复）
    } else {
      geoIntentExitSuppressRef.current = false;
    }
    const logGeoSnapshot = (s: GeoLogSnapshot, zoneMismatch: boolean) => {
      const tuple = geoLogTupleOf(s, zoneMismatch);
      if (geoLogTupleRef.current === tuple) return;
      geoLogTupleRef.current = tuple;
      geoLogSeqRef.current += 1;
      const g = landscapeVideoGeometry({
        w: s.geoWidth, h: s.geoHeight, aspect: s.aspect, insets: s.insets,
      });
      const zoneText = s.zoneMeasured
        ? `${Math.round(s.zoneWidth)}x${Math.round(s.zoneHeight)}`
        : "未测";
      logFeedback(
        `操作 播放器 横屏几何: 窗口=${Math.round(s.windowWidth)}x${Math.round(s.windowHeight)} ` +
        `screen=${Math.round(s.screenWidth)}x${Math.round(s.screenHeight)} geo=${Math.round(s.geoWidth)}x${Math.round(s.geoHeight)} zone=${zoneText} zoneMeasured=${s.zoneMeasured ? 1 : 0} ` +
        `insets=${Math.round(s.insets.left)},${Math.round(s.insets.right)},${Math.round(s.insets.top)},${Math.round(s.insets.bottom)} ` +
        `aspect=${s.aspect} videoAspect=${g.videoAspect === null ? "null" : g.videoAspect.toFixed(3)} aspectAssumed=${g.aspectAssumed ? 1 : 0}${g.aspectAssumed ? "（假设16:9非实测）" : ""} 左黑边=${Math.round(g.leftBar)} 右黑边=${Math.round(g.rightBar)} 底色=${g.barColor} zoneMismatchBasis=min(geo,window)${zoneMismatch ? " zoneMismatch=1" : ""} geoSeq=${geoLogSeqRef.current}`,
      );
    };
    logGeoSnapshotRef.current = logGeoSnapshot;
    const aspect = prefs.aspect === "fill" ? "fill" : "fit";
    if (!zoneMeasured && pendingGeoLogRef.current) {
      // L-4：zone 回 0/单边 0 不是纠正，保留原实测 mismatch
      // 快照与原落定定时，不记未测行吞证据；附属字段（窗口/
      // screen/geo/insets/aspect）更新到当前值，落定/补记行
      // 带新值。窗口变化后原实测已不再 mismatch 的，清
      // pending 并落到下方未测评估
      const s = pendingGeoLogRef.current.snapshot;
      s.windowWidth = windowWidth;
      s.windowHeight = windowHeight;
      s.screenWidth = screenDims.width;
      s.screenHeight = screenDims.height;
      s.geoWidth = geoWidth;
      s.geoHeight = geoHeight;
      s.insets = {
        left: insets.left, right: insets.right,
        top: insets.top, bottom: insets.bottom,
      };
      s.aspect = aspect;
      const stillMismatch =
        Math.abs(s.zoneWidth - Math.min(geoWidth, windowWidth)) > 2
        || Math.abs(s.zoneHeight - Math.min(geoHeight, windowHeight)) > 2;
      if (stillMismatch) return;
      clearPendingGeoLog();
    }
    // 本轮实测/未测评估取代旧 pending：纠正/新 mismatch/无
    // pending 未测均清旧定时（mismatch 分支以新快照重建），
    // 退横/卸载不再补旧值
    clearPendingGeoLog();
    const snapshot: GeoLogSnapshot = {
      windowWidth, windowHeight,
      screenWidth: screenDims.width, screenHeight: screenDims.height,
      geoWidth, geoHeight,
      zoneWidth: zoneMeasured ? zoneWidth : 0,
      zoneHeight: zoneMeasured ? zoneHeight : 0,
      zoneMeasured,
      insets: {
        left: insets.left, right: insets.right,
        top: insets.top, bottom: insets.bottom,
      },
      aspect,
    };
    // Low-1：先算 mismatch 再去重，元组含标志——分数 dp 跨
    // 容差但舍入同值（839.0->839.4）不得在评估前被吞，
    // 反向回正常（839.4->839.0）同理新记一行；亚 dp 同侧
    // 舍入与标志均同，仍在此去重不刷行
    const expectedZoneWidth = Math.min(geoWidth, windowWidth);
    const expectedZoneHeight = Math.min(geoHeight, windowHeight);
    const zoneMismatch = zoneMeasured
      && (Math.abs(zoneWidth - expectedZoneWidth) > 2
        || Math.abs(zoneHeight - expectedZoneHeight) > 2);
    if (geoLogTupleRef.current === geoLogTupleOf(snapshot, zoneMismatch)) return;
    if (zoneMismatch) {
      // 持续不一致落定才记：600ms 内 zone 纠正/新 mismatch/
      // 窗口/aspect/insets 变化均重跑 effect 并以新快照替换
      // pending（旧定时在 clearPendingGeoLog 取消），瞬时值
      // 不记；zone 回 0 保留本 pending 与定时（L-4）；退横/
      // 卸载由 flush 提前补记恰一条
      const pending: {
        snapshot: GeoLogSnapshot;
        timer: ReturnType<typeof setTimeout> | null;
      } = { snapshot, timer: null };
      pending.timer = setTimeout(() => {
        if (pendingGeoLogRef.current === pending) pendingGeoLogRef.current = null;
        logGeoSnapshot(snapshot, true);
      }, 600);
      pendingGeoLogRef.current = pending;
      return;
    }
    logGeoSnapshot(snapshot, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 窗口尺寸/布局落横/zone 实测/aspect/insets 四边变化时记几何日志（落定值对账，不记翻转瞬间竖屏快照与瞬时旧实测）；screen/geo 取记录时刻派生值/快照并入去重元组，不单独触发重复记
  }, [windowLandscape, layoutLandscape, windowWidth, windowHeight, zoneWidth, zoneHeight, prefs.aspect, insets.left, insets.right, insets.top, insets.bottom]);
  // B3-12 系统打断前台恢复：进后台记 wasPlaying，回前台按判定续播
  const wasPlayingRef = useRef(false);
  useEffect(() => {
    // 经 App 唯一 AppState 监听分发（AppState.currentState 定初态）
    if (AppState.currentState === "background" || AppState.currentState === "inactive") {
      wasPlayingRef.current = !!stateRef.current.isPlaying && !stateRef.current.userPaused;
    }
    const unregister = registerForegroundStateHandler((state) => {
      const st = stateRef.current;
      if (state === "background" || state === "inactive") {
        wasPlayingRef.current = !!st.isPlaying && !st.userPaused && !st.error && !st.ended;
        return;
      }
      if (state !== "active") return;
      const decision = foregroundResumeDecision({
        wasPlaying: wasPlayingRef.current, userPaused: !!st.userPaused,
        error: !!st.error, isLive: !!st.isLive, ended: !!st.ended,
      });
      wasPlayingRef.current = false;
      // L7：已播完回前台不续播且按钮回播放态，不显假暂停
      if (st.ended) setIsPlaying(false);
      if (decision.resume) {
        try { player.play(); } catch { /* 忽略 */ }
        setIsPlaying(decision.showPause);
        logFeedback("操作 播放器 前台恢复自动续播");
      }
    });
    return unregister;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 处理器只注册一次，状态全读 stateRef 最新值、player 恒定引用
  }, []);
  // 第六批④：删 8 秒定时器假停——清零全由事件驱动（首帧/
  // error/骨架失败落定/用户返回），超 8 秒切换仍转不假完成。
  useEffect(() => {
    if (hasFrame) setSwitchingSourceLogged(false, "首帧");
    else if (error) setSwitchingSourceLogged(false, "失败");
  }, [hasFrame, error]);
  // 整改 M2：骨架失败返回播放器清源名转圈——骨架覆盖期
  // accessibilityHidden=true，关闭返回且 attempt 未换（失败
  // 返回旧源）时清零；成功换源 attempt 已换，保留转圈到首帧
  const skeletonHiddenAttemptRef = useRef("");
  useEffect(() => {
    if (accessibilityHidden) {
      skeletonHiddenAttemptRef.current = attemptKeyRef.current;
      return;
    }
    if (skeletonHiddenAttemptRef.current
      && skeletonHiddenAttemptRef.current === attemptKeyRef.current) {
      setSwitchingSourceLogged(false, "骨架返回");
    }
    skeletonHiddenAttemptRef.current = "";
  }, [accessibilityHidden]);
  const centerVisible = !locked && !error && !ended && (controlsVisible || isLoading);
  const centerSideVisible = centerVisible && !isLive;
  const slowVisible = slowBuffer && !error && !locked && !userPaused && !ended;
  // 慢态提示条整条删除（Lu 2026-12-26）：chip/pill/慢态行全删，
  // 界面只中心转圈；慢因只进隐藏 announce 播报（单通道）与诊断
  // 日志，不上屏、不挪字幕。源卡切换钮保留（见下方源卡）。
  useEffect(() => {
    if (!slowVisible) return;
    const hint = t("slowBufferHint");
    announce(/[。.!！]$/.test(hint) ? hint : hint + (/^[\x00-\x7F]/.test(hint) ? "." : "。"));
    logFeedback(`操作 播放器 慢态只转圈: ${hint} 第${selectedEpisode}集`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 slowVisible 置真边沿播报并记日志一次；selectedEpisode/t 补入会在慢态持续期间因切集/切语言重复播报与写日志，集号与文案取置真时刻快照
  }, [slowVisible]);
  const topbarH = layoutLandscape ? 46 : 6 + insets.top + 44;
  const barMetrics = bottomBarMetrics({ landscape: layoutLandscape, isLive, insets });
  // 字幕轨启用判定前移到 geo 调用前（按轨判定、不按 cue 有无，
  // 防 cue 切换跳动）；中心上移/HUD 上移/字幕预算全由
  // playerGeometry 派生（退步消除 2026-12-26），此处只消费。
  const subtitleTrackEnabled = subtitlesOn && !!(prefs.subtitleUrl || "").trim();
  const geo = playerGeometry({
    w: geoWidth, h: geoHeight, landscape: layoutLandscape, insets, isLive,
    bottomBarHeight: bottomBarHeight > 0 ? bottomBarHeight : barMetrics.totalH,
    topbarH, controlsVisible, fontScale, subtitleTrackEnabled,
  });
  // HUD 居中容器等效偏移 2×上移：正值走 paddingBottom、负值走
  // paddingTop（负 padding 真机不可靠，不用）；三处 HUD 同源。
  const hudPaddingBottom = Math.max(0, geo.hudShiftUp) * 2;
  const hudPaddingTop = Math.max(0, -geo.hudShiftUp) * 2;
  // 字幕 bottom 滑移（架构师方案）：控件显/隐切换时 180ms 平滑
  // 过渡（YouTube 式），减动效瞬时；旋转/底栏实测高变化等非控件
  // 切换的锚位变化直接落位不滑移。geo 只回目标值，动画归此处。
  const subtitleBottomAnim = useRef(new Animated.Value(geo.subtitleBottom)).current;
  const subtitleAnimPrevRef = useRef({ controlsVisible, bottom: geo.subtitleBottom });
  useEffect(() => {
    const prev = subtitleAnimPrevRef.current;
    subtitleAnimPrevRef.current = { controlsVisible, bottom: geo.subtitleBottom };
    if (prev.bottom === geo.subtitleBottom) return;
    if (prev.controlsVisible === controlsVisible) {
      subtitleBottomAnim.setValue(geo.subtitleBottom);
      return;
    }
    let cancelled = false;
    let anim: Animated.CompositeAnimation | null = null;
    const start = (reduced: boolean) => {
      if (cancelled) return;
      if (reduced) {
        subtitleBottomAnim.setValue(geo.subtitleBottom);
        return;
      }
      anim = Animated.timing(subtitleBottomAnim, {
        toValue: geo.subtitleBottom, duration: 180, useNativeDriver: false,
      });
      anim.start();
    };
    AccessibilityInfo.isReduceMotionEnabled()
      .then((reduced) => start(!!reduced))
      .catch(() => start(false));
    return () => { cancelled = true; anim?.stop(); };
  }, [geo.subtitleBottom, controlsVisible, subtitleBottomAnim]);

  const episodeGrid = (onPick: (n: number) => void, current: number) => (
    <>
      {ep.pages > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rangeRow} accessibilityLabel={t("episodePagination")}>
          {Array.from({ length: ep.pages }).map((_, p) => (
            <Pressable
              key={p}
              style={[styles.chip, p === ep.page ? styles.chipActive : null]}
              onPress={() => setEpisodePage(p)}
              accessibilityRole="button"
              accessibilityState={{ selected: p === ep.page }}
              accessibilityLabel={tf("showEps", { v0: episodeRangeLabel(p, item.episodes || 1, episodeDesc) })}
            >
              <Text style={[styles.chipText, p === ep.page ? styles.chipTextActive : null]}>
                {episodeRangeLabel(p, item.episodes || 1, episodeDesc)}
                {t("epSuffix")}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <View style={styles.epGrid}>
        {ep.list.map((n) => (
          <Pressable
            key={n}
            style={[styles.epBtn, current === n ? styles.epBtnCurrent : null]}
            disabled={orientPending} accessibilityState={{ disabled: orientPending }}
            onPress={() => onPick(n)}
            accessibilityLabel={tf("epTitle", { v0: n })}
          >
            <Text style={[styles.epBtnText, current === n ? styles.epBtnTextCurrent : null]}>{n}</Text>
          </Pressable>
        ))}
      </View>
    </>
  );

  return (
    <>
    <View style={[styles.layer, layoutLandscape ? { backgroundColor: C.playerBg } : null]} accessibilityLabel={t("playerSection")} accessibilityElementsHidden={!!accessibilityHidden} importantForAccessibility={accessibilityHidden ? "no-hide-descendants" : "auto"}>
      {/* 状态栏随控件显隐（横屏恒隐），卸载恢复 App 层显示 */}
      <StatusBar hidden={statusBarHidden({ landscape, controlsVisible: controlsVisible || error })} animated />
      {/* 视频区：手势层 + 覆盖层 */}
      <View
        style={[
          styles.videoZone,
          // CR-20270101 拆基样式：16/9 比例只挂竖屏播放态专属
          // 样式。失败态 minHeight 与基比例共存时 Yoga 按比例反推
          // 容器宽（290×16/9≈516>屏宽388，双钮右偏切边）；横屏
          // aspectRatio:undefined 覆盖不保证解除比例（高388反推
          // 宽690占82.4%，右侧黑带17.7%）。失败/横屏合并样式里
          // aspectRatio 键彻底缺席，高度分别由 minHeight/撑满定。
          !layoutLandscape && !error ? styles.videoZonePortrait : null,
          layoutLandscape ? styles.videoZoneLandscape : null,
          // CR-20270102 A 方案显式钉死：同一 Yoga 节点先竖后横，
          // 竖屏 aspectRatio 键缺席不保证清掉节点残留比例，横屏
          // 宽 837 被反推高 471>屏高 388（底栏溢出屏外、中心钮
          // 下偏、顶部黑带）。横屏内联显式数值宽高+flex:0 钉死
          // 尺寸不给比例反推机会。整改轮 H1 封顶窗口：geo 套
          // screen 时可大于窗口（窗口 700x320/screen 837x388，
          // useScreenDims 80% 守卫仍取 geo），宽高取
          // min(geo,窗口) 且 maxWidth/maxHeight=窗口，zone 恒
          // 不溢出窗口（geo 小于窗口时仍取 geo 与几何同源）
          layoutLandscape
            ? {
              width: Math.min(geoWidth, windowWidth),
              height: Math.min(geoHeight, windowHeight),
              // 整改轮4 R4-M1：横屏条目显式 minHeight:0 覆盖
              // 竖屏失败态 minHeight 残留（键缺席不保证清除同一
              // Yoga 节点残留，残留会撑高横屏播放/失败区）
              minHeight: 0,
              flex: 0, maxWidth: windowWidth, maxHeight: windowHeight,
            }
            : null,
          // CR-20270102 整改轮 H2 竖屏播放态显式钉高：横屏显式
          // height/maxHeight 键在竖屏缺席时同一 Yoga 节点残留
          // 值不保证清除（与 aspectRatio 残留同机制，退横高
          // 388 残留会撑高竖屏视频区）。竖屏非失败态显式
          // height=maxHeight=窗口宽*9/16+flex:0 覆盖残留，
          // 与 aspectRatio 16/9 同值不改视觉；失败态除外（下方
          // minHeight 居中口径不封顶，见失败条目）
          !layoutLandscape && !error
            ? {
              height: (windowWidth * 9) / 16,
              // 整改轮4 R4-M1：竖屏播放条目显式 minHeight:0
              // 覆盖失败态 minHeight 残留（失败重试恢复同一节点，
              // 残留 minHeight>钉高会把恢复后视频区撑到失败区高）
              minHeight: 0,
              // 整改轮5 R5-M2：显式 maxWidth=窗口宽覆盖横屏
              // maxWidth 残留（键缺席不保证清除，窄窗横屏残留
              // 会封顶退横后更宽竖屏的视频区宽）
              maxWidth: windowWidth,
              maxHeight: (windowWidth * 9) / 16, flex: 0,
            }
            : null,
          // 失败页 A 大 inset 扩高（同骨架失败几何）：失败内容
          // （顶栏 6+top+44 + 图标/标题/双钮）高度由 minHeight
          // 定，下方区随之下移；无比例反推，容器宽恒=窗口宽，
          // 双钮居中不切边。整改轮3 R3-H1：失败态 height/
          // maxHeight 键缺席不保证清除同一节点上一态残留
          // （竖屏播放钉高 9/16 或横屏失败 388），残留 maxHeight
          // 小于失败 minHeight 会封顶截断失败区。显式
          // height=minHeight、maxHeight=窗口高、flex:0 覆盖
          // 残留；height 为失败内容高（非 9/16 钉高，R2 守护
          // 不被 9/16 封顶口径不变），横屏失败退横同此条目
          error && !layoutLandscape
            ? {
              minHeight: 6 + insets.top + 44 + failedContentHeight(fontScale, windowWidth),
              height: 6 + insets.top + 44 + failedContentHeight(fontScale, windowWidth),
              // 整改轮5 R5-M2 同竖屏播放：maxWidth 显式=窗口宽
              // 覆盖横屏残留
              maxWidth: windowWidth,
              maxHeight: windowHeight, flex: 0,
            }
            : null,
        ]}
        onLayout={(e) => { setZoneWidth(e.nativeEvent.layout.width); setZoneHeight(e.nativeEvent.layout.height); }}
        accessibilityActions={locked
          ? [{ name: "unlock", label: t("unlocked") }]
          : error ? [] : [{ name: intentPlaying ? "pause" : "play", label: intentPlaying ? t("pause") : t("play") }]}
        onAccessibilityAction={(e: any) => {
          const name = e?.nativeEvent?.actionName;
          if (locked) {
            if (name === "unlock") { setLocked(false); setControlsVisible(true); showToast(t("unlocked")); }
            return;
          }
          if (name === "pause" || name === "play") togglePlay("读屏动作");
        }}
      >
        {/* L新1 播报单通道：任一状态 liveRegion 节点恰 1 个。常态走
            此隐藏 announce 节点（缓冲/慢因/播放暂停均经 announce()
            进同一节点，不另挂缓冲节点）；失败态改走失败标题、
            选集抽屉空位提示改走抽屉内就地文本时，本节点不渲染，
            防双通道重复播报 */}
        {!error && !(sheet === "episodes" && episodeDrawerNotice) ? (
          <Text accessibilityLiveRegion="polite" style={styles.announceHidden}>{announceText}</Text>
        ) : null}
        <VideoView
          testID="player-video-view"
          pointerEvents="none"
          ref={videoViewRef}
          player={player}
          style={styles.video}
          contentFit={layoutLandscape
            ? landscapeVideoGeometry({ w: geoWidth, h: geoHeight, aspect: prefs.aspect === "fill" ? "fill" : "fit", insets }).contentFit
            : prefs.aspect === "fill" ? "cover" : "contain"}
          nativeControls={false}
          allowsPictureInPicture={pipSupported}
        />
        {/* 手势层与控件同为兄弟层：控件在上层先接触摸，手势层只接
            其余区域，父层不参与 responder 协商抢夺控件点按 */}
        <View style={styles.gestureLayer} {...gestureResponder.panHandlers} />
        {/* 亮度遮罩（RN 无系统亮度 API：<1 黑色遮罩、>1 白色提亮近似） */}
        {brightness > 1 ? <View pointerEvents="none" style={[styles.brightnessMask, { backgroundColor: C.onPurple, opacity: (brightness - 1) * 0.25 }]} /> : null}
        {/* L01 方向切换过渡遮罩：pending 盖住旋转过程，并保持到
            窗口方向与目标一致（CR-20270101，见 showTransitionMask） */}
        {showTransitionMask ? (
          <View testID="orientation-transition" pointerEvents="none" style={styles.transitionMask}>
            <ActivityIndicator color={C.onPurple} />
          </View>
        ) : null}


        {/* 播完：下一集大按钮（连播关时） */}
        {ended && !locked && !error && isDrama && selectedEpisode < (item.episodes || 1) ? (
          <View pointerEvents="box-none" style={styles.centerMask}>
            <Pressable
              style={styles.nextBigBtn}
              disabled={orientPending} accessibilityState={{ disabled: orientPending }}
              onPress={() => {
                // 不预清 ended（终审新 Low①）：selectEpisode 成功
                // 路径本就 setEnded(false)；下一集为空位被守卫拦下
                // 时 ended 保留、大按钮不消失，可重试/改选其他集
                playNextEpisode();
              }}
            >
              <Feather name="skip-forward" size={16} color={C.onPurple} /><Text style={styles.nextBigText}>{t("nextEp")}</Text>
            </Pressable>
          </View>
        ) : null}

        {/* B5 最后一集/单片播完重播（ended 优先于缓冲，无死区） */}
        {ended && !locked && !error && !endedNext ? (
          <View pointerEvents="box-none" style={styles.centerMask}>
            <Pressable style={styles.nextBigBtn} onPress={replayEnded} disabled={orientPending} accessibilityState={{ disabled: orientPending }} accessibilityRole="button" accessibilityLabel={t("replayBtn")}>
              <Feather name="rotate-ccw" size={16} color={C.onPurple} /><Text style={styles.nextBigText}>{t("replayBtn")}</Text>
            </Pressable>
          </View>
        ) : null}

        {/* 手势 HUD：亮度/音量/拖进度。S11 层级表：抽屉开时不在场
            压抽屉边缘（视频<字幕<控件<抽屉<toast<Modal） */}
        {gestureHud && !sheet ? (
          <View pointerEvents="none" style={[styles.hudWrap, { paddingBottom: hudPaddingBottom, paddingTop: hudPaddingTop }]}>
            <View style={styles.hudPill}>
              <Text style={styles.hudText}>
                {gestureHud.type === "scrub"
                  ? tf("scrubTimeDelta", { v0: gestureHud.value, v1: gestureHud.delta >= 0 ? "+" : "", v2: gestureHud.delta })
                  : `${gestureHud.type === "brightness" ? t("brightnessLabel") : t("volumeHud")} ${gestureHud.value}%`}
              </Text>
            </View>
          </View>
        ) : null}

        {/* 拖动进度条时的中央时间 */}
        {scrubbing ? (
          <View pointerEvents="none" style={[styles.hudWrap, { paddingBottom: hudPaddingBottom, paddingTop: hudPaddingTop }]}>
            <View style={styles.hudPill}>
              <Text style={styles.hudText}>
                {formatPlayerTimeRange(scrubTime, duration)}
              </Text>
            </View>
          </View>
        ) : null}

        {/* 双击快进/快退指示（S11 同手势 HUD，抽屉开时不在场） */}
        {seekIndicator && !sheet ? (
          <View pointerEvents="none" style={[styles.seekInd, seekIndicator.dir === "back" ? styles.seekBack : styles.seekFwd, { paddingBottom: hudPaddingBottom, paddingTop: hudPaddingTop }]}>
            <View style={styles.hudPill}>
              <Text style={styles.hudText}>{seekIndicator.dir === "back" ? tf("seekMinusSec", { v0: seekIndicator.seconds }) : tf("seekPlusSec", { v0: seekIndicator.seconds })}</Text>
            </View>
          </View>
        ) : null}

        {/* 中心三钮：-10/暂停播放/+10。删底栏暂停后中心为唯一暂停入口：
            缓冲/首帧前主钮与 ±10 均保留可点，转圈独立右上角不挡
            点击；控制层隐藏时加载中主钮仍在，正常
            播放同隐；锁屏/失败/播完下一集隐藏。图标按 intentPlaying */}
        {centerVisible ? (
          <View pointerEvents="box-none" style={[styles.centerMask, geo.centerShiftUp ? { transform: [{ translateY: -geo.centerShiftUp }] } : null]}>
            <View pointerEvents="box-none" style={[styles.centerRow, { gap: geo.centerGap }]}>
              {centerSideVisible ? (
              <Pressable
                style={styles.centerSideBtn}
                accessibilityRole="button"
                accessibilityLabel={t("rewind10")}
                disabled={orientPending} accessibilityState={{ disabled: orientPending }}
                onPress={() => { seekBy(-10, "中心控件"); resetHideTimer(); }}
              >
                <Feather name="rotate-ccw" size={24} color={C.textOnMedia} />
                <Text style={styles.centerSideText}>10</Text>
              </Pressable>
              ) : null}
              <View pointerEvents="box-none" style={styles.centerMainWrap}>
                <Pressable
                  style={styles.centerMainBtn}
                  accessibilityRole="button"
                  accessibilityLabel={intentPlaying ? t("pause") : t("play")}
                  disabled={orientPending} accessibilityState={{ disabled: orientPending }}
                  onPress={() => togglePlay("中心控件")}
                >
                  <Feather name={intentPlaying ? "pause" : "play"} size={28} color={C.textOnMedia} />
                </Pressable>
              </View>
              {centerSideVisible ? (
              <Pressable
                style={styles.centerSideBtn}
                accessibilityRole="button"
                accessibilityLabel={t("forward10")}
                disabled={orientPending} accessibilityState={{ disabled: orientPending }}
                onPress={() => { seekBy(10, "中心控件"); resetHideTimer(); }}
              >
                <Feather name="rotate-cw" size={24} color={C.textOnMedia} />
                <Text style={styles.centerSideText}>10</Text>
              </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* 缓冲圈独立右上角（第二批），不绕暂停钮 */}
        {(isLoading || (buffering && !userPaused && !error && !ended && !locked)) ? (
          <ActivityIndicator
            testID="player-buffer-spinner"
            pointerEvents="none"
            color={C.textOnMedia}
            size="small"
            style={[styles.bufferSpinner, { top: topbarH + 12, right: 16 + insets.right }]}
          />
        ) : null}

{/* 暂停态且控制层隐藏：中央大播放钮指示（控制层可见时中心钮承担） */}
        {userPaused && !isPlaying && !ended && !locked && !error && !controlsVisible && !centerVisible ? (
          <View pointerEvents="none" style={styles.centerMask}>
            <View style={styles.pausedBtn}>
              <Feather name="play" size={26} color={C.textOnMedia} />
            </View>
          </View>
        ) : null}

        {/* 失败页 A 错误层：压暗 .55 + 图标 + 标题 + 渐变重试单钮，
            无提示词/无切换钮，控件全隐藏，返回只留顶栏一个 */}
        {error ? (
          <View
            style={[
              styles.errorMask,
              // 错误内容避开顶栏（6+top+44）真实预留，不被返回钮覆盖
              { paddingTop: 6 + insets.top + 44, paddingBottom: 16 + insets.bottom },
            ]}
          >
            <View style={[styles.errorInner, { width: "100%", maxWidth: failureLayout(windowWidth, fontScale).contentWidth }]}>
              <View testID="playback-failure-icon" style={styles.errorIcon}>
                <Feather name="play-circle" size={40} color={C.muted} />
              </View>
              <Text style={styles.errorTitle} accessibilityLiveRegion="polite">{t("playbackFailed")}</Text>
              <Text style={styles.errorSub}>{t("playbackFailedSub")}</Text>
              <PlaybackFailureActions
                labels={{
                  retry: t("retry"),
                  switchFastest: t("switchResource"),
                  back: t("back"),
                  noOtherSource: t("noOtherSource"),
                }}
                switchDisabled={enabledCount <= 1}
                switchHidden={enabledCount <= 1}
                busyAction={failureBusy}
                layout="row"
                onAction={(action) => {
                  if (orientPendingNow()) return; // S13 pending 期失败层动作禁用
                  const label = action === "retry" ? "重试点击" : action === "switch" ? "切换最快源点击" : "返回点击";
                  logFeedback(`操作 播放失败 ${label}: ${item.title} 第${selectedEpisode}集 origin=player-failed`);
                  if (action === "back") { onClose(); return; }
                  if (failureBusy) {
                    logFeedback(`操作 播放失败 点击被拒绝: 动作=${action} 原因=连点`);
                    return;
                  }
                  if (action === "switch") {
                    // 切换资源打开资源抽屉选源（手动选源不被熔断拦）
                    setSheet("sources");
                    return;
                  }
                  setFailureBusy(action);
                  if (action === "retry") {
                    // 手动重试保留 seek/冻结位置（整改 H7）
                    manualRetryIntentRef.current = { fromKey: attemptKey, target: resumeSeconds() };
                    setError(false);
                    setRetryTick((n) => n + 1);
                  }
                }}
              />
            </View>
          </View>
        ) : null}


        {/* 顶栏只留返回+标题+源名（换源中小转圈）+更多入口；
            音量/画质/问号假控件删，投屏/比例/锁屏进更多抽屉 */}
        {showUi || error ? (
          <View style={[styles.topbar, layoutLandscape ? styles.topbarLandscape : null, error ? styles.topbarError : null]} pointerEvents="box-none">
            <Pressable style={styles.topBtn} onPress={handleBackPress} disabled={orientPending} accessibilityState={{ disabled: orientPending }} accessibilityRole="button" accessibilityLabel={t("back")}>
              <Feather name="arrow-left" size={22} color={C.textOnMedia} />
            </Pressable>
            <Text style={styles.topTitle} numberOfLines={1}>
              {item.title}
              {isDrama ? tf("epSuffixDot", { v0: selectedEpisode }) : ""}
            </Text>
            {!isLive && !error ? (
              <View style={styles.topSourceWrap}>
                <View style={styles.sourceSpinnerSlot}>
                  {sourceSpinnerVisible({ switching: switchingSource, buffering, phase: switchingSource ? "switch" : "idle" }) ? (
                    <ActivityIndicator testID="source-switch-spinner" size="small" color={C.textOnMedia} />
                  ) : null}
                </View>
                <Text style={styles.topSource} numberOfLines={1}>
                  {item.cmsSourceName || videoSources.find((src) => normalizeUrlKey(src.api) === normalizeUrlKey(item.cmsSourceApi || ""))?.name || ""}
                </Text>
              </View>
            ) : null}
            {!error ? (
              <Pressable
                style={styles.topBtn}
                accessibilityLabel={t("moreOptions")}
                disabled={orientPending} accessibilityState={{ disabled: orientPending }}
                onPress={() => openSheet("more")}
              >
                <Feather name="more-horizontal" size={20} color={C.textOnMedia} />
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {locked && !error ? (
          <View pointerEvents="none" style={[styles.lockedBadge, { right: geo.lockPlacement.right, top: geo.lockPlacement.top as any }]}>
            <Feather name="lock" size={17} color={C.textOnMedia} />
          </View>
        ) : null}

        {/* 底部：进度条 + 控制行（失败页 A 全隐藏） */}
        {controlsVisible && !locked && !error ? (
          <View testID="player-bottom-bar" style={[styles.bottom, { paddingTop: barMetrics.progressHitPadTop }]} pointerEvents="box-none" onLayout={(e) => setBottomBarHeight(e.nativeEvent.layout.height - barMetrics.progressHitPadTop)}>
            {/* 容器顶部 12 透明垫层（点播）容纳进度
                触摸顶带，背景下移至绝对层保视觉栏高 totalH 不变；
                onLayout 实测扣垫层再入 geo，禁布局高直当 barH。 */}
            <View pointerEvents="none" style={[styles.bottomBg, { top: barMetrics.progressHitPadTop }]} />
            {!isLive && !error ? (
              <View style={[styles.progressRow, phaseInfo.showPlayingControls ? null : styles.progressRowHidden]} pointerEvents={phaseInfo.showPlayingControls ? "box-none" : "none"}>
                <Text style={styles.timeText} pointerEvents="none" maxFontSizeMultiplier={1.3}>{formatPlayerTime(scrubbing ? scrubTime : currentTime)}</Text>
                {/* CR-20261231 进度条改 PanResponder View 直挂（旧
                    Pressable 桥接 onPressOut 延迟 130ms 且拖动出区
                    release 不发 onPress，松手落位不可靠）；hitSlop
                    上下各 12 扩张触摸高至 44，视觉高 20 不变。
                    拖动中只显 scrub 目标，松手落位一次。 */}
                <View
                  style={styles.track}
                  hitSlop={{ top: barMetrics.progressHitSlop, bottom: barMetrics.progressHitSlop }}
                  accessible
                  accessibilityRole="adjustable"
                  accessibilityLabel={t("playbackProgress")}
                  accessibilityValue={{
                    min: 0,
                    max: Math.max(0, Math.round(duration) || 0),
                    now: Math.max(0, Math.round(scrubbing ? scrubTime : currentTime) || 0),
                  }}
                  accessibilityState={{ disabled: orientPending }}
                  accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
                  onAccessibilityAction={(e) => {
                    if (orientPendingNow()) return;
                    if (e.nativeEvent.actionName === "increment") seekBy(10, "读屏动作");
                    else if (e.nativeEvent.actionName === "decrement") seekBy(-10, "读屏动作");
                  }}
                  onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
                  {...trackResponder.panHandlers}
                >
                  <View style={[styles.trackBuffered, { width: `${bufferedFrac * 100}%` }]} pointerEvents="none" />
                  <View style={[styles.trackPlayed, { width: `${progress}%` }]} pointerEvents="none" />
                  <View style={[styles.trackThumb, { left: `${progress}%` }]} pointerEvents="none" />
                </View>
                {duration > 0 ? <Text style={styles.timeText} pointerEvents="none" maxFontSizeMultiplier={1.3}>{formatPlayerTime(duration)}</Text> : null}
              </View>
            ) : null}
            <View style={styles.controls} pointerEvents="box-none">
              {/* 底栏五项平铺：选集/资源/倍速/字幕/全屏 */}
              <Pressable
                testID="player-ctl-episodes"
                style={styles.ctlTextBtn} hitSlop={{ top: 4, bottom: 4 }}
                onPress={() => {
                  if (orientPendingNow()) return;
                  // 电影/单集无选集：禁用态只由 a11y 表达，真 disabled
                  // 只留 orientPending 瞬态（豁免拆分；非 pending 传
                  // undefined，传 false 会被 Pressable 覆盖 a11y disabled），
                  // 点击 toast+日志双有
                  if (!isDrama) {
                    logFeedback(`操作 播放器 选集禁用点击: ${item.title} 单集/电影无选集`);
                    showToast(t("singleEpNoEpisodes"));
                    return;
                  }
                  const total = item.episodes || 1;
                  const idx = episodeDesc ? total - selectedEpisode : selectedEpisode - 1;
                  setEpisodePage(Math.floor(Math.max(0, idx) / 30));
                  setEpisodeDrawerNotice(false);
                  setSheet("episodes");
                }}
                disabled={orientPending || undefined} accessibilityState={{ disabled: orientPending || !isDrama }}
                accessibilityLabel={t("episodes")}
              >
                <Text style={[styles.ctlTextSmall, !isDrama ? styles.ctlDisabled : null]}>{t("episodes")}</Text>
              </Pressable>
              <Pressable
                testID="player-ctl-sources"
                style={styles.ctlTextBtn} hitSlop={{ top: 4, bottom: 4 }}
                onPress={() => {
                  if (orientPendingNow()) return;
                  // 直播不可切换资源：同选集钮口径，禁用态只由 a11y
                  // 表达、真 disabled 只留 orientPending 瞬态，点击双反馈
                  if (isLive) {
                    logFeedback(`操作 播放器 资源禁用点击: ${item.title} 直播不可切换资源`);
                    showToast(t("liveNoSwitchSource"));
                    return;
                  }
                  openSheet("sources");
                }}
                disabled={orientPending || undefined} accessibilityState={{ disabled: orientPending || isLive }}
                accessibilityLabel={t("sourcesBtn")}
              >
                <Text style={[styles.ctlTextSmall, isLive ? styles.ctlDisabled : null]}>{t("sourcesBtn")}</Text>
              </Pressable>
              <Pressable
                testID="player-ctl-speed"
                style={styles.ctlTextBtn} hitSlop={{ top: 4, bottom: 4 }}
                onPress={() => openSheet("speed")}
                disabled={orientPending} accessibilityState={{ disabled: orientPending }}
                accessibilityLabel={t("speed")}
              >
                <Text style={styles.ctlTextSmall}>{formatSpeedLabel(prefs.speed)}</Text>
              </Pressable>
              <Pressable
                testID="player-ctl-subtitles"
                style={styles.ctlTextBtn} hitSlop={{ top: 4, bottom: 4 }}
                onPress={() => openSheet("subtitles")}
                disabled={orientPending} accessibilityState={{ disabled: orientPending }}
                accessibilityLabel={t("subtitleLabel")}
              >
                <Text style={styles.ctlTextSmall}>{t("subtitleLabel")}</Text>
              </Pressable>
              <View style={styles.ctlSpacer} pointerEvents="none" />
              <Pressable
                testID="player-ctl-fullscreen"
                style={styles.ctlBtnWide} hitSlop={{ top: 4, bottom: 4 }}
                accessibilityLabel={desiredLandscape ? t("exitFullscreen") : t("fullscreen")}
                accessibilityState={{ selected: desiredLandscape }}
                onPress={toggleLandscape}
              >
                <Feather name={desiredLandscape ? "minimize" : "maximize"} size={20} color={C.textOnMedia} />
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* 外挂字幕覆盖层（Lu 2026-12-26 定版撤销 strip）：横竖屏
            一致视频区内底部叠加，absolute 不占流、内容不下移；
            bottom 由 geo 派生（控件显 barH+6 永不入底栏区，控件
            隐竖 12/横 12+insets.bottom），渲染序在底栏与中心钮之后
            （不被盖）；左右避安全区。无 cue 不渲染零占位；失败态
            不显字幕，失败页保持干净；锁屏照显（控件隐口径）。 */}
        {activeCue && !error ? (
          <Animated.View
            testID="player-subtitle-overlay"
            pointerEvents="none"
            style={[
              styles.subtitleWrap,
              {
                left: geo.subtitleLeft,
                right: geo.subtitleRight,
                bottom: subtitleBottomAnim,
              },
            ]}
          >
            {/* L新4 不双缩放：字号/行高由 geo 派生（正常 13/18（横14/18）、
                紧凑 12/16、tiny 11/14），只靠 maxFontSizeMultiplier 封顶系统
                fontScale 缩放一次（旧写法 fontSize 先按 fontScale
                放大、multiplier 再放大一遍） */}
            <Text style={[styles.subtitleText, { maxWidth: geo.subtitleMaxWidth, fontSize: geo.subtitleFontSize, lineHeight: geo.subtitleLineHeight }]} maxFontSizeMultiplier={1.3}>{activeCue.text}</Text>
          </Animated.View>
        ) : null}
      </View>

      {/* 视频下方内容区（L11：横屏卸载省内存，退横按保存偏移恢复） */}
      {!layoutLandscape ? (
      <ScrollView
        ref={belowScrollRef}
        testID="player-below-scroll"
        showsVerticalScrollIndicator={false}
        style={styles.flex}
        contentContainerStyle={styles.content}
        contentOffset={{ x: 0, y: belowOffsetRef.current }}
        scrollEventThrottle={16}
        onScroll={(e) => { belowOffsetRef.current = e.nativeEvent.contentOffset.y; }}
      >
        <Text style={styles.contentTitle} numberOfLines={2}>
          {item.title}
        </Text>
        <Text testID="player-meta" style={styles.contentMeta}>{buildPlayerMeta(item, lang)}</Text>
        <BelowSection
          item={item}
          t={t}
          tf={tf}
          showToast={showToast}
          sections={belowSectionsForPhase(error ? "failed" : "playing")}
          showWatchlistShare={!isLive}
          nowPlayingLabel={!isLive && !error && phaseInfo.showPlayingControls ? tf("nowPlayingEp", { v0: selectedEpisode }) : undefined}
          descExpanded={descExpanded}
          onToggleDesc={() => setDescExpanded(!descExpanded)}
          sourceName={!isLive && enabledCount >= 1
            ? (item.cmsSourceName || videoSources.find((src) => normalizeUrlKey(src.api) === normalizeUrlKey(item.cmsSourceApi || ""))?.name || t("localRecord"))
            : undefined}
          onSwitchSource={enabledCount > 1 ? () => openSheet("sources") : undefined}
          switchDisabled={orientPending}
          episodes={isDrama ? {
            total: item.episodes || 1,
            current: selectedEpisode,
            onSelect: (n) => { if (!orientPendingNow()) selectEpisode(n); },
            desc: episodeDesc,
            onToggleDesc: () => { if (!orientPendingNow()) { setEpisodeDesc(!episodeDesc); setEpisodePage(0); } },
            page: episodePage,
            onPage: setEpisodePage,
            selectDisabled: orientPending,
          } : null}
          related={related}
          onOpenRelated={(it) => { if (!orientPendingNow()) { onClose(); onOpenRelated(it); } }}
          myWatchlist={myWatchlist}
          onToggleWatchlist={onToggleWatchlist}
        />
      </ScrollView>
      ) : null}

      {/* 底部抽屉（同时只开一个）：资源/更多/倍速/字幕/选集 */}
      <Sheet visible={sheet === "sources"} title={t("sourceSheetTitle")} closeLabel={t("close")} onClose={() => setSheet(null)}>
        <SourcesSheetBody
          cur={item}
          videoSources={videoSources}
          adultFilter={adultFilter}
          hideAdultSource={hideAdultSource}
          probes={probes}
          onRetest={() => item.title && probe(item.title, true)}
          onPick={(src) => {
            // 第四批双层守卫：无此资源/当前源不进播放尝试
            if (!sourcePickable(probes[src.id], isCurrentSource(src, item))) return;
            setSheet(null);
            setSwitchingSourceLogged(true, "换源开始");
            if (stateRef.current.userPaused) pendingPausedRef.current = { fromKey: attemptKeyRef.current, appliedKey: "" };
            onSwitchSource(src, resumeSeconds(), error);
          }}
          t={t}
          tf={tf}
          showToast={showToast}
        />
      </Sheet>
      <Sheet visible={sheet === "more"} title={t("moreOptions")} closeLabel={t("close")} onClose={() => setSheet(null)}>
        <View testID="player-more-drawer">
          <Pressable
            style={styles.sheetOption}
            accessibilityLabel={t("cast")}
            onPress={() => { setSheet(null); showToast(t("castUnsupported")); }}
          >
            <Feather name="cast" size={17} color={C.text2} />
            <Text style={styles.sheetOptionText}>{t("cast")}</Text>
          </Pressable>
          <Pressable
            style={styles.sheetOption}
            accessibilityLabel={prefs.aspect === "fill" ? t("aspectFill") : t("aspectFit")}
            accessibilityState={{ selected: prefs.aspect === "fill" }}
            onPress={() => { if (!orientPendingNow()) setAspect?.(prefs.aspect === "fill" ? "fit" : "fill"); }}
          >
            <Feather name="maximize-2" size={17} color={C.text2} />
            <Text style={styles.sheetOptionText}>{prefs.aspect === "fill" ? t("aspectFill") : t("aspectFit")}</Text>
            {prefs.aspect === "fill" ? <Feather name="check" size={17} color={C.purpleBright} /> : null}
          </Pressable>
          <Pressable
            style={styles.sheetOption}
            accessibilityLabel={t("lockBtn")}
            onPress={() => { setSheet(null); lockPlayer(); }}
          >
            <Feather name="lock" size={17} color={C.text2} />
            <Text style={styles.sheetOptionText}>{t("lockBtn")}</Text>
          </Pressable>
          {pipSupported ? (
            <Pressable
              style={styles.sheetOption}
              accessibilityLabel={t("pip")}
              onPress={() => {
                setSheet(null);
                try { videoViewRef.current?.startPictureInPicture?.(); }
                catch { showToast(t("pipUnsupported")); }
              }}
            >
              <View testID="pip-icon" style={styles.pipIcon}><View style={styles.pipIconInner} /></View>
              <Text style={styles.sheetOptionText}>{t("pip")}</Text>
            </Pressable>
          ) : null}
        </View>
      </Sheet>
      <Sheet visible={sheet === "speed"} title={t("speed")} closeLabel={t("close")} onClose={() => setSheet(null)}>
        {[0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => (
          <Pressable
            key={s}
            style={[styles.sheetOption, prefs.speed === s ? styles.sheetOptionOn : null]}
            onPress={() => {
              setSpeed(s);
              setSheet(null);
            }}
            accessibilityLabel={formatSpeedLabel(s)}
          >
            <Text style={styles.sheetOptionText}>{formatSpeedLabel(s)}</Text>
            {prefs.speed === s ? <Feather name="check" size={17} color={C.purpleBright} /> : null}
          </Pressable>
        ))}
      </Sheet>
      <Sheet visible={sheet === "subtitles"} title={t("subtitleLabel")} closeLabel={t("close")} onClose={() => setSheet(null)}>
        <Pressable style={[styles.sheetOption, subtitlesOn ? styles.sheetOptionOn : null]} accessibilityLabel={t("subtitleOn")} onPress={() => { setSubtitlesOn(true); setSheet(null); }}>
          <Text style={styles.sheetOptionText}>{t("subtitleOn")}</Text>
          {subtitlesOn ? <Feather name="check" size={17} color={C.purpleBright} /> : null}
        </Pressable>
        <Pressable style={[styles.sheetOption, !subtitlesOn ? styles.sheetOptionOn : null]} accessibilityLabel={t("subtitleOff")} onPress={() => { setSubtitlesOn(false); setSheet(null); }}>
          <Text style={styles.sheetOptionText}>{t("subtitleOff")}</Text>
          {!subtitlesOn ? <Feather name="check" size={17} color={C.purpleBright} /> : null}
        </Pressable>
        {prefs.subtitleUrl ? <Text style={styles.sheetNote}>{t("subtitleRecentUrl")}: {maskSubtitleUrl(prefs.subtitleUrl)}</Text> : <Text style={styles.sheetNote}>{t("subtitleNoUrl")}</Text>}
      </Sheet>
      <Sheet visible={sheet === "episodes"} title={t("episodes")} closeLabel={t("close")} onClose={() => { setEpisodeDrawerNotice(false); setSheet(null); }}>
        {sheet === "episodes" && episodeDrawerNotice ? (
          <Text style={styles.sheetNote} accessibilityLiveRegion="polite">{t("noPlayUrl")}</Text>
        ) : null}
        {episodeGrid((n) => {
          // 仅切集成功才关抽屉（终审新 Low①）：空位集被守卫拦下
          // 时抽屉保持打开，可在同一抽屉改选可播集；拦下提示
          // 在抽屉内就地显示（终审 Low，toast 会被 Modal 盖住）
          if (selectEpisode(n, true)) setSheet(null);
        }, selectedEpisode)}
      </Sheet>
    </View>
    </>
  );
}

const makeStyles = (C: ThemeTokens, topbarPaddingTop: number, bottomPadding: number, leftInset: number, rightInset: number, compactControls = false) =>
  StyleSheet.create({
  // overflow hidden 兜底裁溢出（CR-20270102）：视频区尺寸异常
  // 时不许内容溢出屏外压住/挤走底栏；抽屉走 Modal、控件在
  // 视频区内，不受 layer 裁剪影响
  layer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.bg, zIndex: 30, overflow: "hidden" },
  flex: { flex: 1 },
  // 基样式不带 aspectRatio（CR-20270101）：比例与失败 minHeight/
  // 横屏 flex 共存会被 Yoga 反推容器宽。比例只挂竖屏播放态
  // 专属样式，失败/横屏合并样式无 aspectRatio 键。
  videoZone: { width: "100%", backgroundColor: C.playerBg, position: "relative" },
  videoZonePortrait: { aspectRatio: playerLayout.videoAspect },
  // 横屏沉浸：视频区撑满整屏，下方内容区隐藏；横屏 fit 黑边
  // 纯黑对称（CR-20261231，不再深蓝带），由 contentFit 产生，
  // 不再由容器过窄产生单侧黑带。实际宽高由渲染处内联显式
  // 数值钉死覆盖此处 flex/百分比（CR-20270102，防 aspectRatio
  // 残留反推高溢出），此处保留 alignSelf/底色与撑满兜底口径
  videoZoneLandscape: { flex: 1, width: "100%", height: "100%", alignSelf: "stretch", backgroundColor: C.playerBg },
  video: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  brightnessMask: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  subtitleWrap: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  subtitleText: {
    color: C.textOnMedia,
    textAlign: "center",
    backgroundColor: C.mediaShade,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: "hidden",
  },
  centerMask: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  gestureLayer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  centerRow: { flexDirection: "row", alignItems: "center", gap: 40 },
  centerSideBtn: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: C.mediaShade,
    alignItems: "center",
    justifyContent: "center",
  },
  centerMainWrap: { width: 76, height: 76, alignItems: "center", justifyContent: "center" },
  // 尺寸/居中偏移由使用处按 geo.spinnerSize 内联（76 wrap 内
  // 居中，不溢出不压 ±10），此处只留绝对定位
  bufferSpinner: { position: "absolute", zIndex: 4 },
  topSourceWrap: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "34%", flexShrink: 1, minWidth: 0 },
    sourceSpinnerSlot: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  topSource: { color: C.textOnMedia2, fontSize: 13, flexShrink: 1, minWidth: 0 },
  errorSub: { color: C.textOnMedia2, fontSize: 13, lineHeight: 18, textAlign: "center" },
  centerMainBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: C.mediaShade,
    alignItems: "center",
    justifyContent: "center",
  },
  centerSideText: { color: C.textOnMedia, fontSize: 11, lineHeight: 13 },
  nextBigBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 28, paddingVertical: 14, minHeight: 52, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 6 },
  nextBigText: { color: C.onPurple, fontSize: 15, fontWeight: "700" },
  // S14 状态给控件让位：偏移全由使用处内联 hudPaddingBottom/
  // hudPaddingTop 按区高封顶（目标上移 66，竖屏矮区减小、负值
  // 下移避顶栏，横屏仍上移 66），基样式不带死值偏移。容器只
  // 管纵向居中+偏移，pill 靠 alignSelf 横向居中（全宽/半宽同）
  hudWrap: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, justifyContent: "center" },
  hudPill: { alignSelf: "center", backgroundColor: C.mediaShade, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 },
  hudText: { color: C.textOnMedia, fontSize: 14 },
  // S14 同 hudWrap 偏移避让：不居中压 ±10 钮（56，顶缘屏心-28）
  seekInd: { position: "absolute", top: 0, bottom: 0, width: "50%", justifyContent: "center" },
  seekBack: { left: 0 },
  seekFwd: { right: 0 },
  pausedBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: C.mediaShade,
    alignItems: "center",
    justifyContent: "center",
  },
  announceHidden: { position: "absolute", width: 1, height: 1, opacity: 0 },
  errorMask: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  // 海报压暗单层 .55（同骨架 posterShade），不与遮罩底色双层叠暗
  errorInner: { width: "100%", maxWidth: playerLayout.errorMaxWidth, alignItems: "center", gap: 14, alignSelf: "center" },
  progressRowHidden: { opacity: 0 },
  errorIcon: {
    width: 64, height: 64, borderRadius: 32,
    backgroundColor: C.mediaTrack,
    borderWidth: 1, borderColor: C.mediaBorder,
    alignItems: "center", justifyContent: "center",
  },
  errorTitle: { color: C.textOnMedia, fontSize: 17, lineHeight: 20, fontWeight: "700", textAlign: "center" },
  topbar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    // 左右垫安全区+12 基础边距（CR-20270102 横屏标题/源名右端
    // 截断根治：旧 6+inset 不足，更多钮被挤出/贴边）
    paddingLeft: 12 + leftInset,
    paddingRight: 12 + rightInset,
    paddingTop: topbarPaddingTop,
    backgroundColor: C.mediaShade,
  },
  topbarLandscape: { paddingTop: 2 },
  topbarError: { backgroundColor: "transparent" },
  topBtn: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  topTitle: { flex: 1, flexShrink: 1, minWidth: 0, color: C.textOnMedia, fontSize: 15, fontWeight: "600" },
  lockedBadge: {
    position: "absolute",
    right: 8 + rightInset,
    top: "36%",
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: C.mediaShade,
    alignItems: "center",
    justifyContent: "center",
  },
  // 容器透明底+顶部垫层（paddingTop 渲染处取
  // metrics.progressHitPadTop），栏底色移 bottomBg 绝对层
  // （top=垫层）保视觉栏高；直播垫层 0 背景层贴顶同旧视觉。
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: "transparent", paddingLeft: 12 + leftInset, paddingRight: 12 + rightInset, paddingBottom: bottomPadding },
  // B2 遮罩铺满：底栏容器带左右 padding，背景层反向补偿
  // padding 铺满横屏宽，安全区侧不留未覆盖灰色竖带
  bottomBg: { position: "absolute", left: -(12 + leftInset), right: -(12 + rightInset), bottom: 0, backgroundColor: C.mediaShade },
  // track 视觉高 20 横竖一致（metrics.progressH）；
  // progressRow 高 44+上下负 margin -12（流高仍
  // 20），track hitSlop 12/12 扩张区落在行界内触摸高 44。
  // timeText 行高定版 15 + maxFontSizeMultiplier 1.3 封顶（渲染处），
  // 15*1.3=19.5<=20，fs1.3 时间字不撑高行。
  progressRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 0, height: 44, marginTop: -12, marginBottom: -12 },
  timeText: { color: C.textOnMedia, fontSize: 13, lineHeight: 15, minWidth: 40, textAlign: "center" },
  track: { flex: 1, height: 20, justifyContent: "center" },
  trackBuffered: { position: "absolute", left: 0, height: 4, borderRadius: 2, backgroundColor: C.mediaTrack },
  trackPlayed: { position: "absolute", left: 0, height: 4, borderRadius: 2, backgroundColor: C.purple },
  trackThumb: { position: "absolute", width: 14, height: 14, borderRadius: 7, backgroundColor: C.textOnMedia, marginLeft: -7 },
  controls: { flexDirection: "row", alignItems: "center" },
  // controlsH 36 为视觉/布局高；每钮 hitSlop 上下各 4 补触摸高 44。
  ctlBtn: { width: compactControls ? 36 : 38, height: 36, alignItems: "center", justifyContent: "center" },
  ctlBtnWide: { width: compactControls ? 40 : 44, height: 36, alignItems: "center", justifyContent: "center" },
  transitionMask: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.mediaShade, alignItems: "center", justifyContent: "center" },
  pipIcon: { width: 22, height: 16, borderWidth: 2, borderColor: C.textOnMedia, borderRadius: 3, justifyContent: "flex-end", alignItems: "flex-end", padding: 1 },
  pipIconInner: { width: 8, height: 6, backgroundColor: C.textOnMedia, borderRadius: 1 },
  ctlText: { color: C.textOnMedia, fontSize: 17 },
  ctlDisabled: { opacity: 0.35 },
  ctlSpacer: { flex: 1 },
  ctlTextBtn: { minWidth: compactControls ? 36 : 44, height: 36, alignItems: "center", justifyContent: "center", paddingHorizontal: compactControls ? 1 : 4 },
  ctlTextSmall: { color: C.textOnMedia, fontSize: compactControls ? 12 : 13, fontWeight: "600" },
  content: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 32 },
  contentTitle: { color: C.text, fontSize: 17, fontWeight: "700" },
  contentMeta: { color: C.muted, fontSize: 13, marginTop: 5, minHeight: 18 },

  rangeRow: { gap: 8, flexDirection: "row", marginBottom: 10 },
  chip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: C.selected },
  chipText: { color: C.text2, fontSize: 13 },
  chipTextActive: { color: C.selectedText },
  epGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  epBtn: { width: 52, height: 44, borderRadius: 14, backgroundColor: C.surface2, alignItems: "center", justifyContent: "center" },
  epBtnCurrent: { backgroundColor: C.purple },
  epBtnText: { color: C.text2, fontSize: 14 },
  epBtnTextCurrent: { color: C.onPurple, fontWeight: "700" },
  sheetNote: { color: C.muted, fontSize: 13, marginBottom: 10 },
  sheetOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: C.surface2,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
    marginBottom: 8,
    minHeight: 52,
  },
  sheetOptionOn: { borderWidth: 1, borderColor: C.purple },
  sheetOptionText: { color: C.text, fontSize: 14 },
});
