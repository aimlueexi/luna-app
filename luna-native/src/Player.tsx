// 播放器（全屏层，expo-video）：顶栏微标签、底部控制行、自定义进度条、四 sheet、
// 手势（单击/双击±10/长按2倍速/亮度遮罩/音量/横滑进度，PanResponder 实现）、
// 3 秒自动隐藏、锁屏两步解锁、缓冲/慢缓冲、错误层一键最快源、播完下一集、
// 直播模式、历史写入与续播、外挂字幕覆盖层（.srt 经 srtToVtt 转码后自渲染）。
// 移植自 luna-prototype 播放器（hls.js 部分由 expo-video 原生 HLS 对应）。

import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, PanResponder, Pressable, ScrollView, StatusBar, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Feather } from "@expo/vector-icons";
import { GradientFill } from "./GradientFill";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isPictureInPictureSupported, useVideoPlayer, VideoView } from "expo-video";
import * as ScreenOrientation from "expo-screen-orientation";
import * as Brightness from "expo-brightness";
import * as NavigationBar from "expo-navigation-bar";
import { isLandscapeOrientation, orientationController } from "./orientation";
import { scrubDeltaSeconds, verticalGestureDelta } from "./playerGesture";
import {
  episodeRangeLabel,
  fetchWithTimeout,
  formatPlayerTime,
  formatSpeedLabel,
  getEpisodePage,
  getGeneralProxyBase,
  getHlsProxyBase,
  isM3u8Url,
  normalizeQuality,
  qualityTierHeight,
  proxyFetchUrl,
  resolveHlsUrl,
  parseVttCues,
  srtToVtt,
  type SubtitleCue,
  type VideoItem,
  type VideoSource,
} from "./data";
import type { LangCode } from "./i18n";
import { PosterCard, PosterImage } from "./PosterCard";
import { fastestOtherSource, type ProbeResult } from "./probe";
import { Sheet, backGuardOpen, pushBackGuard, pushLandscapeBackGuard } from "./Sheet";
import { logFeedback } from "./feedbackLog";
import { SourcesSheetBody } from "./SourcesSheet";
import { PlaybackFailureActions, failedContentHeight, playerLayout, type PlaybackBusyAction } from "./PlaybackFailure";
import { useThemeTokens, type ThemeTokens } from "./theme";


// 首次打开播放器的手势提示：每个 App 会话只弹一次（与原型一致）
let sessionHintShown = false;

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
  selectedEpisode,
  setSelectedEpisode,
  lang: _lang,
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
}: {
  item: VideoItem;
  // App 每次 launch 递增：同源同地址重试也强制 replace+清错误态
  launchTick?: number;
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
}) {
  const C = useThemeTokens();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  // 小屏紧凑档同骨架（整改3：英文 "Subtitles" 撑宽文字钮，
  // 360 合计 364.6>360、390 非紧凑档约 398.6 同溢出；紧凑档
  // 文字 min36+字号 12，长标签语言 430 宽内也走紧凑档，
  // 中文 390 基线不变，触摸高仍 44）
  const compactControls = windowWidth < 387 || (windowWidth < 430 && t("subtitleLabel").length > 4);
  const styles = useMemo(
    () => makeStyles(C, 6 + insets.top, insets.bottom + 6, insets.left, insets.right, compactControls),
    [C, insets.top, insets.bottom, insets.left, insets.right, compactControls],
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
  // 用户经 togglePlay 主动暂停（区别于缓冲/报错的 isPlaying=false）：
  // 挂起自动切源计时，attempt 变化清零
  const [userPaused, setUserPaused] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [locked, setLocked] = useState(false);
  const [brightness, setBrightness] = useState(1);
  const [gestureHud, setGestureHud] = useState<any>(null);
  const [buffering, setBuffering] = useState(false);
  const [ended, setEnded] = useState(false);
  const [slowBuffer, setSlowBuffer] = useState(false);
  const [muted, setMuted] = useState(false);
  // 停转圈判据绑定的 attemptKey（见下方 attemptKey 定义）：键不匹配
  // 即本 attempt 未出画面。置位只有两路：首帧到达（markFrameSeen
  // 单一入口）或本 attempt 满 6 秒兜底停转圈（定时器绑 attempt）
  const [hasFrameKey, setHasFrameKey] = useState("");
  // 首帧闩锁绑定的 attemptKey：键不匹配即未出画面；与停转圈用的
  // hasFrame 分开判据（6 秒兜底只停转圈，不算首帧、不挂起切源计时）
  const [frameSeenKey, setFrameSeenKey] = useState("");
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubTime, setScrubTime] = useState(0);
  const [seekIndicator, setSeekIndicator] = useState<any>(null);
  const [fastForward, setFastForward] = useState(false);
  // 页内横屏（包B 方向控制器）：landscape=confirmed 物理确认态，desired=最后意图，
  // pending 期间沉浸态不先翻（L01）；不走原生全屏层
  const [orient, setOrient] = useState(() => orientationController.getSnapshot());
  const landscape = orient.landscape;
  const desiredLandscape = orient.desired;
  const { fontScale } = useWindowDimensions();
  const [bottomBarHeight, setBottomBarHeight] = useState(0);
  const [zoneHeight, setZoneHeight] = useState(0);
  const belowScrollRef = useRef<any>(null);
  const belowOffsetRef = useRef(0);
  const [descExpanded, setDescExpanded] = useState(false);
  const [sheet, setSheet] = useState<null | "quality" | "speed" | "episodes" | "sources" | "subtitles">(null);
  // 终审 Low：选集抽屉（Modal）内点空位集的就地提示。App 层
  // toast 在 Modal 之下会被抽屉盖住，故抽屉路径改在抽屉内
  // 显示同一 noPlayUrl 文案；开/关抽屉与切集成功时清除。
  const [episodeDrawerNotice, setEpisodeDrawerNotice] = useState(false);
  const [subtitlesOn, setSubtitlesOn] = useState(prefs.subtitles);
  const [error, setError] = useState(false);
  // 错误归属播放身份+起播代次（见自动切源守卫）：重试重播
  // launchTick 递增后旧 error 态未清的同帧不得再自动切源
  // 落回骨架失败（整改3 H2）
  const errorIdentityRef = useRef("");
  const errorLaunchTickRef = useRef(-1);
  // P3 错误层三按钮受控 busy：落定（error 清除/切源回骨架失败）清零，
  // 不自持锁死；返回永不禁用
  const [failureBusy, setFailureBusy] = useState<PlaybackBusyAction>(null);
  useEffect(() => { if (!error) setFailureBusy(null); }, [error]);
  useEffect(() => { setFailureBusy(null); }, [playIdentity, selectedEpisode]);
  // 骨架盖住期间的 busy 在骨架关闭露出错误层时清零，不锁死下层
  useEffect(() => { if (!accessibilityHidden) setFailureBusy(null); }, [accessibilityHidden]);
  const [retryTick, setRetryTick] = useState(0);
  // 一次起播尝试的身份：换片/切源/切集/重 launch/错误层重试任一
  // 变化即新 attempt。基础键切回来回（ep1→ep2→ep1/旧源）会与旧
  // attempt 相同，故基础键每次变化递增单调代次 attemptSeq 并入键：
  // 切回旧集/旧源也是新 attempt，旧计时与首帧闩锁不得复活（M1）
  const attemptBaseKey = `${playIdentity}|${selectedEpisode}|${launchTick ?? 0}|${retryTick}`;
  const attemptSeqRef = useRef<{ base: string; seq: number }>({ base: "", seq: 0 });
  if (attemptSeqRef.current.base !== attemptBaseKey) {
    attemptSeqRef.current = { base: attemptBaseKey, seq: attemptSeqRef.current.seq + 1 };
  }
  const attemptKey = `${attemptBaseKey}|${attemptSeqRef.current.seq}`;
  const frameSeen = frameSeenKey === attemptKey;
  // 切集/切源/重试（含切回旧集/旧源，代次递增）当帧即未出画面，
  // 不靠 effect 复位、不继承上一 attempt 的置位
  const hasFrame = hasFrameKey === attemptKey;
  const frameSeenKeyRef = useRef("");
  const attemptStartRef = useRef<{ key: string; ts: number }>({ key: "", ts: 0 });
  if (attemptStartRef.current.key !== attemptKey) {
    attemptStartRef.current = { key: attemptKey, ts: Date.now() };
  }
  // 新 attempt 不继承上一 attempt 的用户暂停挂起
  useEffect(() => { setUserPaused(false); }, [attemptKey]);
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
  const resumeAppliedForRef = useRef(0);
  const historyWriteRef = useRef<{ ts: number; pct: number }>({ ts: 0, pct: -1 });
  // QoS 计时：换源/换集时记启动时刻，sourceLoad 记一次起播耗时，loading→playing 记缓冲
  const qosLaunchTsRef = useRef(0);
  const qosStartRecordedRef = useRef(false);
  const qosWaitingSinceRef = useRef(0);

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
    frameSeen,
    userPaused,
    accessibilityHidden: !!accessibilityHidden,
    launchTick: launchTick ?? 0,
    streamUrl,
    title: item.title,
  };

  // 关闭播放器时强制回写一次进度，避免节流窗口内退出导致进度没落盘；全屏中关闭时恢复竖屏
  useEffect(() => {
    return () => {
      // L3：卸载清全部 UI timer，不拖 jest/进程退出
      [hideTimerRef, tapTimerRef, longPressTimerRef, seekClearRef, slowBufferTimerRef].forEach((r) => {
        if (r.current) clearTimeout(r.current);
      });
      // 方向锁恢复由控制器 releaseOwner 处理（L07：仅横屏/在途才锁竖，旧 owner 失效）
      const s = stateRef.current;
      if (s.isLive || !(s.duration > 0)) return;
      const pct = Math.min(100, Math.round((s.currentTime / s.duration) * 100));
      onProgress(pct, s.currentTime, Math.round((s.duration - s.currentTime) / 60));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  // L11 退横恢复下方滚动位置（下方区横屏卸载省内存，偏移存 ref）
  useEffect(() => {
    if (landscape || belowOffsetRef.current <= 0) return;
    const y = belowOffsetRef.current;
    const timer = setTimeout(() => {
      try { belowScrollRef.current?.scrollTo({ y, animated: false }); } catch { /* 忽略 */ }
    }, 0);
    return () => clearTimeout(timer);
  }, [landscape]);
  const setLandscapeMode = (next: boolean) => {
    orientationController.request(next, { source: "player-toggle" });
    setControlsVisible(true);
    resetHideTimer();
  };
  const toggleLandscape = () => setLandscapeMode(!orientationController.getSnapshot().desired);
  // 返回（顶栏钮/错误层）：横屏/意图横屏先退横屏，再返回才关播放器；
  // 退横失败 escape 置位时二次返回直接关闭逃生（L03）
  const handleBackPress = () => {
    const snap = orientationController.getSnapshot();
    if (snap.escape && snap.desired) onClose();
    else if (snap.desired || snap.landscape) setLandscapeMode(false);
    else onClose();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backGuardActive]);

  const resetHideTimer = () => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    const s = stateRef.current;
    if (!s.isPlaying || s.sheet || s.locked || s.scrubbing) return;
    hideTimerRef.current = setTimeout(() => setControlsVisible(false), 3000);
  };

  const togglePlay = (source = "控件") => {
    const wasPlaying = !!stateRef.current.isPlaying;
    if (wasPlaying) player.pause();
    else player.play();
    setUserPaused(wasPlaying);
    setIsPlaying(!wasPlaying);
    logFeedback(`操作 播放器 ${source} ${wasPlaying ? "暂停" : "播放"}点击`);
    resetHideTimer();
  };
  // 直播不可 seek（与进度条隐藏同口径）：守卫直接返回 false，调用方
  // 据此不显 seek 指示；原生 currentTime 赋值异常不抛穿手势/控件。
  const seekBy = (delta: number, source = "控件"): boolean => {
    if (stateRef.current.isLive) return false;
    try {
      const d = player.duration || stateRef.current.duration || 0;
      const cur = player.currentTime || 0;
      const next = d > 0 ? Math.max(0, Math.min(d, cur + delta)) : Math.max(0, cur + delta);
      player.currentTime = next;
      setCurrentTime(next);
      logFeedback(`操作 播放器 ${source} seek${delta >= 0 ? "快进" : "快退"}${Math.abs(delta)}秒: ${Math.round(cur)}->${Math.round(next)}`);
      return true;
    } catch {
      logFeedback(`操作 播放器 ${source} seek失败已忽略`);
      return false;
    }
  };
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
  const selectEpisode = (n: number, inDrawer = false): boolean => {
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
    setSelectedEpisode(n);
    setCurrentTime(0);
    setEnded(false);
    setIsPlaying(true);
    if (!stateRef.current.isLive) onEpisodePlayed(n);
    return true;
  };
  const playPrevEpisode = () => {
    if (stateRef.current.selectedEpisode <= 1) return;
    selectEpisode(stateRef.current.selectedEpisode - 1);
  };
  const playNextEpisode = (): boolean => {
    const s = stateRef.current;
    if (s.selectedEpisode >= s.total) return false;
    return selectEpisode(s.selectedEpisode + 1);
  };
  const playNextRef = useRef(playNextEpisode);
  playNextRef.current = playNextEpisode;

  // 换源地址：episode 切换/重试时 replace 并播放
  useEffect(() => {
    if (!streamUrl) return;
    qosLaunchTsRef.current = Date.now();
    qosStartRecordedRef.current = false;
    qosWaitingSinceRef.current = 0;
    try {
      // HLS 清单经 HLS 代理（未配时通用代理）转发（对齐参考版 resolveHlsUrl）
      const playUrl = isM3u8Url(streamUrl) ? resolveHlsUrl(streamUrl, getHlsProxyBase()) : streamUrl;
      // 请求头：浏览器 UA + 源站 Referer，部分 CDN 按头拦截无头请求
      let referer = "";
      try {
        referer = item.cmsSourceApi ? new URL(item.cmsSourceApi).origin + "/" : "";
      } catch {
        /* 源地址不合法时不带 Referer */
      }
      player.replace({
        uri: playUrl,
        contentType: isM3u8Url(streamUrl) ? "hls" : "auto",
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
          ...(referer ? { Referer: referer } : {}),
        },
      } as any);
      player.play();
    } catch {
      /* 播放器未就绪时静默 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamUrl, retryTick, launchTick]);

  // 换片/换集/同 id 切源/重试时重置播完与缓冲态；错误态随之清除（H1）。
  // hasFrame 绑 attemptKey 自动复位，新 attempt 首帧前中心三钮隐藏、
  // 缓冲提示在场
  useEffect(() => {
    setEnded(false);
    setBuffering(false);
    setSlowBuffer(false);
    setError(false);
  }, [playIdentity, selectedEpisode, launchTick, retryTick]);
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
    setLocked(false);
    setSheet(null);
    setControlsVisible(true);
    setSeekIndicator(null);
    setFastForward(false);
    resumeAppliedForRef.current = 0;
    historyWriteRef.current = { ts: 0, pct: -1 };
    if (!sessionHintShown) {
      sessionHintShown = true;
      showToast(t("gestureHintText"));
      onGestureHintShown();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  // 6 秒不出画面就停掉转圈：定时器绑 attempt，切集/切源/重试清理
  // 并为新 attempt 重计；回调捕获 attemptKey 并核当前键，旧定时器
  // 即使迟到也不得置位/覆盖新 attempt 的 hasFrame
  useEffect(() => {
    const key = attemptKey;
    const frameTimer = setTimeout(() => {
      if (stateRef.current.attemptKey === key) setHasFrameKey(key);
    }, 6000);
    return () => clearTimeout(frameTimer);
  }, [attemptKey]);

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
    const start = attemptStartRef.current;
    const elapsed = start.key === key ? Math.max(0, Date.now() - start.ts) : 0;
    logFeedback(`操作 播放器 首帧 ${criterion}: ${s.title || ""} 第${s.selectedEpisode || 1}集 attempt耗时=${elapsed}ms`);
  };
  const markFrameSeenRef = useRef(markFrameSeen);
  markFrameSeenRef.current = markFrameSeen;

  // 播放器事件订阅
  useEffect(() => {
    const subs: any[] = [];
    const on = (ev: string, cb: (p: any) => void) => {
      try {
        subs.push(player.addListener(ev as any, cb));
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
        setError(true);
        setIsPlaying(false);
        setBuffering(false);
        if (stateRef.current.qosEnabled && stateRef.current.onQosEvent) stateRef.current.onQosEvent("error");
      } else if (p.status === "loading") {
        setBuffering(true);
        if (qosWaitingSinceRef.current === 0) qosWaitingSinceRef.current = Date.now();
        if (slowBufferTimerRef.current) clearTimeout(slowBufferTimerRef.current);
        slowBufferTimerRef.current = setTimeout(() => setSlowBuffer(true), slowBufferMs);
      } else if (p.status === "readyToPlay") {
        markFrameSeenRef.current("readyToPlay");
        setBuffering(false);
        setSlowBuffer(false);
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
        markFrameSeenRef.current("playingChange(true)");
        setBuffering(false);
        setSlowBuffer(false);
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
      setCurrentTime(current);
      if (typeof p.bufferedPosition === "number") setBufferedPos(p.bufferedPosition);
      if (total > 0) setDuration(total);
      // 只给正片写历史，且节流：进度变化 ≥2 个百分点或距上次写入 ≥10 秒才落一次
      const s = stateRef.current;
      if (s.isLive || total <= 0) return;
      const pct = Math.min(100, Math.round((current / total) * 100));
      const now = Date.now();
      const last = historyWriteRef.current;
      if (Math.abs(pct - last.pct) < 2 && now - last.ts < 10000) return;
      historyWriteRef.current = { ts: now, pct };
      onProgress(pct, current, Math.round((total - current) / 60));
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
      // 断点续播（>5 秒）：首次打开与切源（resumePosition 变化）各应用一次，
      // 读 stateRef 最新值，避免事件闭包捕获旧 resumePosition
      const rp = stateRef.current.resumePosition || 0;
      if (rp > 5 && resumeAppliedForRef.current !== rp) {
        resumeAppliedForRef.current = rp;
        try {
          player.currentTime = rp;
        } catch {
          /* 忽略 */
        }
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
      } else if (s.autoPlay) {
        if (!playNextRef.current()) setIsPlaying(false);
      } else if (reachedEnd) {
        setIsPlaying(false);
        setEnded(true);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player]);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, sheet, locked, scrubbing]);

  // 打开资源抽屉 / 播放失败时测速（已测过的源不重复测）
  useEffect(() => {
    if (sheet === "sources" && item.title) probe(item.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet]);
  useEffect(() => {
    if (error && item.title) probe(item.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);
  // 失败播报单通道（整改 Low）：只走失败标题 accessibilityLiveRegion，
  // 不再 announceForAccessibility 双通道重复播报（同骨架失败）。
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
    const vals = [currentTimeRef.current, player.currentTime].filter(
      (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0,
    );
    const sec = vals.length ? Math.max(...vals) : 0;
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
    const best = fastestOtherSource(probesRef.current, videoSources, item.cmsSourceApi);
    if (onAutoSwitch) {
      // M1：走 resolver 换源池（池内按名竞速、排除当前/已试源），
      // 探活全 streamfail 时池仍可胜出；探活最快仅作乐观 Toast，
      // App 落定后以实际赢家 Toast 校正
      autoSwitchPendingRef.current = attemptKey;
      cur.count += 1;
      logFeedback(`操作 播放器 自动切源走换源池: ${item.title} 第${selectedEpisode}集 reason=${reason} 第${cur.count}次 排除=${cur.tried.size}个`);
      if (best && !cur.tried.has(best.src.api)) {
        showToast(tf("autoSwitchToast", { v0: best.src.name }));
      }
      onAutoSwitch(resumeSeconds(), [...cur.tried]);
      return true;
    }
    // 无 resolver 回调的旧调用方：探活单源回落
    if (!best || cur.tried.has(best.src.api)) {
      logFeedback(`操作 播放器 自动切源被拒绝: ${item.title} 第${selectedEpisode}集 reason=${reason} 原因=无可用候选源`);
      return false;
    }
    cur.tried.add(best.src.api);
    cur.count += 1;
    showToast(tf("autoSwitchToast", { v0: best.src.name }));
    onSwitchSource(best.src, resumeSeconds(), true);
    return true;
  };
  const triggerAutoSwitchRef = useRef(triggerAutoSwitch);
  triggerAutoSwitchRef.current = triggerAutoSwitch;
  useEffect(() => {
    if (!error || isLive || sheet || accessibilityHidden) return;
    if (errorIdentityRef.current !== playIdentity) return;
    // 旧起播代次的残留 error（重试已重播）不触发自动切源
    if (errorLaunchTickRef.current !== (launchTick ?? 0)) return;
    triggerAutoSwitch("error");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, probes, sheet, accessibilityHidden]);

  // 探活只挂 buffering=true 时触发（起播计时本身不依赖 buffering，
  // 覆盖无 loading 事件的挂死；探活结果供切源选源/Toast 用）
  useEffect(() => {
    if (!buffering || error || isLive || !item.title || accessibilityHidden) return;
    probe(item.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      !!s.error ||
      !!s.isLive
    );
  };
  useEffect(() => {
    if (frameSeen || error || isLive || !item.title || sheet || accessibilityHidden || userPaused) return;
    const key = attemptKey;
    const timer = setTimeout(() => {
      if (switchTimerSuspended(key)) return;
      if (frameSeenKeyRef.current === key) return;
      triggerAutoSwitchRef.current("first-frame-timeout");
    }, firstFrameSwitchMs);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameSeen, error, isLive, item.title, sheet, accessibilityHidden, userPaused, attemptKey]);
  useEffect(() => {
    if (!frameSeen || !buffering || error || isLive || !item.title || sheet || accessibilityHidden || userPaused) return;
    const key = attemptKey;
    const timer = setTimeout(() => {
      if (switchTimerSuspended(key)) return;
      if (!bufferingRef.current) return;
      if (frameSeenKeyRef.current !== key) return;
      triggerAutoSwitchRef.current("buffering");
    }, bufferSwitchMs);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameSeen, buffering, error, isLive, item.title, sheet, accessibilityHidden, userPaused, attemptKey]);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subtitlesOn, prefs.subtitleUrl, item.id]);
  const activeCue = subtitleCues.find((c) => currentTime >= c.start && currentTime <= c.end);

  // 画质诚实化：轨道数未知(0)或单码率时为自动（对齐参考版，不显用户偏好假装生效）；
  // 多码率时档位映射为 maxResolution 上限（原生播放器在上限内选流）
  const effectiveQuality = trackHeights.filter((h) => h > 0).length <= 1 ? "AUTO" : normalizeQuality(prefs.quality);
  const selectQuality = (rawQ: string) => {
    const q = normalizeQuality(rawQ);
    setQuality(q);
    try {
      if (q === "AUTO") (player as any).maxResolution = null;
      else {
        const tierH = qualityTierHeight(q);
        (player as any).maxResolution = { width: Math.round((tierH * 16) / 9), height: tierH };
      }
    } catch {
      showToast(t("qualityUnsupported"));
    }
    setSheet(null);
  };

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
        longPressFiredRef.current = false;
        gestureEngagedRef.current = false;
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
          if (stateRef.current.error) return;
          longPressFiredRef.current = true;
          setFastForward(true);
        }, 600);
      },
      onPanResponderMove: (e) => {
        const st = gestureStartRef.current;
        if (!st || stateRef.current.locked || stateRef.current.error) return;
        const { locationX, locationY } = e.nativeEvent;
        const dy = st.y - locationY;
        const dx = locationX - st.x;
        // 横滑拖进度：水平位移占优时按比例预览目标时间，松手跳转
        if (Math.abs(dx) > 24 && Math.abs(dx) > Math.abs(dy)) {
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
        if (Math.abs(dy) < 24) return;
        gestureEngagedRef.current = true;
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        if (st.left) {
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
      onPanResponderRelease: (e) => {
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
          try {
            playerRef.current.currentTime = scrubTargetRef.current;
          } catch {
            /* 忽略 */
          }
          setCurrentTime(scrubTargetRef.current);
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

  // 自定义进度条：点按 / 拖动 seek；拖动时显示中央时间
  const seekToFraction = (locationX: number) => {
    const w = trackWidthRef.current;
    if (!w) return;
    const frac = Math.max(0, Math.min(1, locationX / w));
    const d = player.duration || duration || 0;
    if (!(d > 0)) return;
    const seekT = frac * d;
    try {
      player.currentTime = seekT;
    } catch {
      /* 忽略 */
    }
    setCurrentTime(seekT);
    setScrubTime(seekT);
  };
  const trackWidthRef = useRef(trackWidth);
  trackWidthRef.current = trackWidth;
  const trackResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        setScrubbing(true);
        seekToFractionRef.current(e.nativeEvent.locationX);
      },
      onPanResponderMove: (e) => {
        seekToFractionRef.current(e.nativeEvent.locationX);
      },
      onPanResponderRelease: () => setScrubbing(false),
      onPanResponderTerminate: () => setScrubbing(false),
    }),
  ).current;
  const seekToFractionRef = useRef(seekToFraction);
  seekToFractionRef.current = seekToFraction;

  const lockPlayer = () => {
    setLocked(true);
    setControlsVisible(false);
    logFeedback("操作 播放器 控件 锁屏点击控制层隐藏");
    showToast(t("lockedTapHint"));
  };

  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedFrac = duration > 0 ? Math.min(1, bufferedPos / duration) : 0;
  const enabledCount = videoSources.filter((s) => s.enabled).length;
  const ep = getEpisodePage(item.episodes || 1, episodePage, episodeDesc);
  const description = item.description || "";
  const showUi = controlsVisible && !scrubbing && !locked;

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
    <View style={styles.layer} accessibilityLabel={t("playerSection")} accessibilityElementsHidden={!!accessibilityHidden} importantForAccessibility={accessibilityHidden ? "no-hide-descendants" : "auto"}>
      {/* 横屏沉浸隐藏状态栏，退横屏/卸载（本组件移除）恢复 App 层显示 */}
      <StatusBar hidden={landscape} animated />
      {/* 视频区：手势层 + 覆盖层 */}
      <View
        style={[
          styles.videoZone,
          landscape ? styles.videoZoneLandscape : null,
          // 失败页 A 大 inset 扩高（同骨架失败几何）：竖屏 16:9 高
          // （390→219）塞不下顶栏（6+top+44）+失败内容（图标/标题/
          // 重试钮 172）时视频区扩高，下方区随之下移；inset 小时
          // minHeight 低于 16:9 高、不改变布局
          error && !landscape
            ? { minHeight: 6 + insets.top + 44 + failedContentHeight(fontScale) }
            : null,
        ]}
        onLayout={(e) => { setZoneWidth(e.nativeEvent.layout.width); setZoneHeight(e.nativeEvent.layout.height); }}
      >
        <VideoView
          testID="player-video-view"
          pointerEvents="none"
          ref={videoViewRef}
          player={player}
          style={styles.video}
          contentFit={prefs.aspect === "fill" ? "cover" : "contain"}
          nativeControls={false}
          allowsPictureInPicture={pipSupported}
        />
        {/* 手势层与控件同为兄弟层：控件在上层先接触摸，手势层只接
            其余区域，父层不参与 responder 协商抢夺控件点按 */}
        <View style={styles.gestureLayer} {...gestureResponder.panHandlers} />
        {/* 亮度遮罩（RN 无系统亮度 API：<1 黑色遮罩、>1 白色提亮近似） */}
        {brightness > 1 ? <View pointerEvents="none" style={[styles.brightnessMask, { backgroundColor: C.onPurple, opacity: (brightness - 1) * 0.25 }]} /> : null}
        {/* L01 方向切换过渡遮罩：pending 盖住旋转过程，沉浸态落定才翻 */}
        {orient.pending ? (
          <View testID="orientation-transition" pointerEvents="none" style={styles.transitionMask}>
            <ActivityIndicator color={C.onPurple} />
          </View>
        ) : null}

        {/* 外挂字幕覆盖层：控制栏可见时上移到控制行上方，控制栏隐藏时回到底部默认位置；
            左右避安全区（刘海/挖孔），横屏底边即屏底再垫 bottom inset */}
        {activeCue ? (
          <View
            pointerEvents="none"
            style={[
              styles.subtitleWrap,
              {
                left: 16 + insets.left,
                right: 16 + insets.right,
                bottom: (showUi && bottomBarHeight > 0 ? bottomBarHeight + 12 : showUi ? 108 : 40) + (landscape ? insets.bottom : 0),
              },
            ]}
          >
            <Text style={[styles.subtitleText, { fontSize: Math.min(15 * Math.max(1, fontScale), 18) }]} maxFontSizeMultiplier={1.3}>{activeCue.text}</Text>
          </View>
        ) : null}

        {/* 播完：下一集大按钮（连播关时） */}
        {ended && !locked && !buffering && !error && isDrama && selectedEpisode < (item.episodes || 1) ? (
          <View pointerEvents="box-none" style={styles.centerMask}>
            <Pressable
              style={styles.nextBigBtn}
              onPress={() => {
                // 不预清 ended（终审新 Low①）：selectEpisode 成功
                // 路径本就 setEnded(false)；下一集为空位被守卫拦下
                // 时 ended 保留、大按钮不消失，可重试/改选其他集
                playNextEpisode();
              }}
            >
              <GradientFill />
              <Feather name="skip-forward" size={16} color={C.onPurple} /><Text style={styles.nextBigText}>{t("nextEp")}</Text>
            </Pressable>
          </View>
        ) : null}

        {/* 手势 HUD：亮度/音量/拖进度 */}
        {gestureHud ? (
          <View pointerEvents="none" style={styles.hudWrap}>
            <View style={styles.hudPill}>
              <Text style={styles.hudText}>
                {gestureHud.type === "scrub"
                  ? tf("scrubTimeDelta", { v0: gestureHud.value, v1: gestureHud.delta >= 0 ? "+" : "", v2: gestureHud.delta })
                  : `${gestureHud.type === "brightness" ? t("brightnessLabel") : t("volumeLabel")} ${gestureHud.value}%`}
              </Text>
            </View>
          </View>
        ) : null}

        {/* 拖动进度条时的中央时间 */}
        {scrubbing ? (
          <View pointerEvents="none" style={styles.hudWrap}>
            <View style={styles.hudPill}>
              <Text style={styles.hudText}>
                {formatPlayerTime(scrubTime)} / {formatPlayerTime(duration)}
              </Text>
            </View>
          </View>
        ) : null}

        {/* 双击快进/快退指示 */}
        {seekIndicator ? (
          <View pointerEvents="none" style={[styles.seekInd, seekIndicator.dir === "back" ? styles.seekBack : styles.seekFwd]}>
            <View style={styles.hudPill}>
              <Text style={styles.hudText}>{seekIndicator.dir === "back" ? tf("seekMinusSec", { v0: seekIndicator.seconds }) : tf("seekPlusSec", { v0: seekIndicator.seconds })}</Text>
            </View>
          </View>
        ) : null}

        {/* 中心三钮：-10/暂停播放/+10，与控制层同显同隐，锁屏/失败隐藏；
            直播与进度条同口径隐藏 ±10、保留中心暂停/播放；与缓冲提示
            同口径隐藏：buffering 或首帧前播放中（!hasFrame && isPlaying，
            未 emit loading 时 buffering 仍为假）整组不出现，不与缓冲
            提示同屏，底栏播放钮保留；首帧后恢复 */}
        {controlsVisible && !locked && !error && !buffering && (hasFrame || !isPlaying) && !(ended && isDrama && selectedEpisode < (item.episodes || 1)) ? (
          <View pointerEvents="box-none" style={styles.centerMask}>
            <View pointerEvents="box-none" style={[styles.centerRow, landscape ? styles.centerRowLandscape : null]}>
              {!isLive ? (
              <Pressable
                style={styles.centerSideBtn}
                accessibilityRole="button"
                accessibilityLabel={t("rewind10")}
                onPress={() => { seekBy(-10, "中心控件"); resetHideTimer(); }}
              >
                <Feather name="rotate-ccw" size={24} color={C.textOnMedia} />
                <Text style={styles.centerSideText}>10</Text>
              </Pressable>
              ) : null}
              <Pressable
                style={styles.centerMainBtn}
                accessibilityRole="button"
                accessibilityLabel={isPlaying ? t("pause") : t("play")}
                onPress={() => togglePlay("中心控件")}
              >
                <Feather name={isPlaying ? "pause" : "play"} size={28} color={C.textOnMedia} />
              </Pressable>
              {!isLive ? (
              <Pressable
                style={styles.centerSideBtn}
                accessibilityRole="button"
                accessibilityLabel={t("forward10")}
                onPress={() => { seekBy(10, "中心控件"); resetHideTimer(); }}
              >
                <Feather name="rotate-cw" size={24} color={C.textOnMedia} />
                <Text style={styles.centerSideText}>10</Text>
              </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* 暂停态且控制层隐藏：中央大播放钮指示（控制层可见时中心钮承担） */}
        {!isPlaying && !ended && !locked && !error && !controlsVisible ? (
          <View pointerEvents="none" style={styles.centerMask}>
            <View style={styles.pausedBtn}>
              <Feather name="play" size={26} color={C.textOnMedia} />
            </View>
          </View>
        ) : null}

        {/* 加载中：转圈 + 正在缓冲 + 已缓冲秒数；慢缓冲提示换源 */}
        {((!hasFrame && isPlaying) || buffering) && !locked && !error ? (
          <View testID="player-buffering" pointerEvents="box-none" style={styles.bufferingWrap}>
            <ActivityIndicator color={C.onPurple} size="large" />
            <Text pointerEvents="none" style={styles.bufferingText}>
              {t("buffering")}
              {duration > 0 && bufferedPos - currentTime > 1 ? tf("bufferedSuffix", { v0: Math.round(bufferedPos - currentTime) }) : ""}
            </Text>
            {slowBuffer ? (
              <View pointerEvents="box-none" style={styles.slowRow}>
                <Text pointerEvents="none" style={styles.slowText}>{t("slowBufferHint")}</Text>
                <Pressable style={styles.slowBtn} onPress={() => setSheet("sources")}>
                  <Text style={styles.slowBtnText}>{t("switchResource")}</Text>
                </Pressable>
              </View>
            ) : null}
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
            {/* 海报压暗背景与骨架一致（UI Medium②）：海报图 + .55
                压暗单层；无海报 fallback 首字+源名，不死黑 */}
            <View testID="player-failure-poster" pointerEvents="none" style={styles.errorPoster}>
              <PosterImage
                uri={item.poster}
                sourceApi={item.cmsSourceApi}
                style={styles.errorPosterImg}
                fallback={
                  <View style={styles.errorPosterFallback}>
                    <Text style={styles.errorPosterInitial}>{Array.from(String(item.title || "?"))[0] || "?"}</Text>
                    <Text style={styles.errorPosterSource} numberOfLines={1}>{item.cmsSourceName || t("sourceUnknown")}</Text>
                  </View>
                }
              />
              <View style={styles.errorPosterShade} />
            </View>
            <View style={styles.errorInner}>
              <View testID="playback-failure-icon" style={styles.errorIcon}>
                <Feather name="alert-circle" size={30} color={C.textOnMedia} />
              </View>
              <Text style={styles.errorTitle} accessibilityLiveRegion="polite">{t("playbackFailed")}</Text>
              <PlaybackFailureActions
                labels={{
                  retry: t("retry"),
                  switchFastest: t("switchFastestSource"),
                  back: t("back"),
                  noOtherSource: t("noOtherSource"),
                }}
                switchDisabled={!!switchFastestDisabled}
                switchHidden={!!switchFastestHidden || !onSwitchFastest}
                busyAction={failureBusy}
                layout="row"
                onAction={(action) => {
                  const label = action === "retry" ? "重试点击" : action === "switch" ? "切换最快源点击" : "返回点击";
                  logFeedback(`操作 播放失败 ${label}: ${item.title} 第${selectedEpisode}集 origin=player-failed`);
                  if (action === "back") { onClose(); return; }
                  if (failureBusy) {
                    logFeedback(`操作 播放失败 点击被拒绝: 动作=${action} 原因=连点`);
                    return;
                  }
                  if (action === "switch" && switchFastestDisabled) {
                    logFeedback("操作 播放失败 点击被拒绝: 动作=切换 原因=无其他可用源");
                    return;
                  }
                  setFailureBusy(action);
                  if (action === "retry") {
                    setError(false);
                    setRetryTick((n) => n + 1);
                  } else {
                    onSwitchFastest?.(resumeSeconds());
                  }
                }}
              />
            </View>
          </View>
        ) : null}


        {/* 顶栏：返回 + 标题 + 音量/画中画；失败页 A 只留返回+标题
            （控件隐藏、顶栏透明、返回永不禁用） */}
        {showUi || error ? (
          <View style={[styles.topbar, landscape ? styles.topbarLandscape : null, error ? styles.topbarError : null]} pointerEvents="box-none">
            <Pressable style={styles.topBtn} onPress={handleBackPress} accessibilityRole="button" accessibilityLabel={t("back")}>
              <Feather name="arrow-left" size={22} color={C.textOnMedia} />
            </Pressable>
            <Text style={styles.topTitle} numberOfLines={1}>
              {item.title}
              {isDrama ? tf("epSuffixDot", { v0: selectedEpisode }) : ""}
            </Text>
            {!error ? (
            <Pressable
              style={styles.topIconBtn}
              accessibilityLabel={t("volumeLabel")}
              onPress={() => {
                const next = !muted;
                setMuted(next);
                try {
                  player.muted = next;
                } catch {
                  /* 忽略 */
                }
                resetHideTimer();
              }}
            >
              <Feather name={muted ? "volume-x" : "volume-2"} size={20} color={C.textOnMedia} />
              {landscape ? null : <Text style={styles.topIconLabel} numberOfLines={1}>{t("volumeLabel")}</Text>}
            </Pressable>
            ) : null}
            {/* Q4：画中画仅支持时显示，占位入口不进主路径；失败态隐藏 */}
            {!error && pipSupported ? (
            <Pressable
              style={styles.topIconBtn}
              accessibilityLabel={t("pip")}
              onPress={() => {
                if (!pipSupported) {
                  showToast(t("pipUnsupported"));
                  return;
                }
                try {
                  videoViewRef.current?.startPictureInPicture?.();
                } catch {
                  showToast(t("pipUnsupported"));
                }
              }}
            >
              <View testID="pip-icon" style={styles.pipIcon}><View style={styles.pipIconInner} /></View>
              {landscape ? null : <Text style={styles.topIconLabel} numberOfLines={1}>{t("pip")}</Text>}
            </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* 锁屏按钮（右边缘） */}
        {controlsVisible && !locked && !error ? (
          <Pressable style={styles.lockBtn} onPress={lockPlayer} accessibilityLabel={t("lockBtn")}>
            <Feather name="lock" size={17} color={C.textOnMedia} />
          </Pressable>
        ) : null}
        {locked && !error ? (
          <View pointerEvents="none" style={styles.lockedBadge}>
            <Feather name="lock" size={17} color={C.textOnMedia} />
          </View>
        ) : null}

        {/* 底部：进度条 + 控制行（失败页 A 全隐藏） */}
        {controlsVisible && !locked && !error ? (
          <View testID="player-bottom-bar" style={styles.bottom} pointerEvents="box-none" onLayout={(e) => setBottomBarHeight(e.nativeEvent.layout.height)}>
            {!isLive && !error ? (
              <View style={[styles.progressRow, landscape ? styles.progressRowLandscape : null]}>
                <Text style={styles.timeText}>{formatPlayerTime(scrubbing ? scrubTime : currentTime)}</Text>
                <View
                  style={styles.track}
                  accessibilityLabel={t("playbackProgress")}
                  onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
                  {...trackResponder.panHandlers}
                >
                  <View style={[styles.trackBuffered, { width: `${bufferedFrac * 100}%` }]} />
                  <View style={[styles.trackPlayed, { width: `${progress}%` }]} />
                  <View style={[styles.trackThumb, { left: `${progress}%` }]} />
                </View>
                <Text style={styles.timeText}>{formatPlayerTime(duration)}</Text>
              </View>
            ) : null}
            <View style={styles.controls} pointerEvents="box-none">
              {!error ? (
              <Pressable style={styles.ctlBtn} onPress={() => togglePlay()} accessibilityLabel={isPlaying ? t("pause") : t("play")}>
                <Feather name={isPlaying ? "pause" : "play"} size={21} color={C.textOnMedia} />
              </Pressable>
              ) : null}
              {isDrama && !error ? (
                <Pressable style={styles.ctlBtn} onPress={playPrevEpisode} accessibilityLabel={t("prevEp")} disabled={selectedEpisode <= 1}>
                  <Feather name="skip-back" size={20} color={C.textOnMedia} style={selectedEpisode <= 1 ? styles.ctlDisabled : null} />
                </Pressable>
              ) : null}
              {isDrama && !error ? (
                <Pressable style={styles.ctlBtn} onPress={() => playNextEpisode()} accessibilityLabel={t("nextEp")} disabled={selectedEpisode >= (item.episodes || 1)}>
                  <Feather name="skip-forward" size={20} color={C.textOnMedia} style={selectedEpisode >= (item.episodes || 1) ? styles.ctlDisabled : null} />
                </Pressable>
              ) : null}
              <View style={styles.ctlSpacer} />
              {!error ? (<>
              <Pressable style={styles.ctlTextBtn} onPress={() => setSheet("subtitles")} accessibilityLabel={t("subtitleLabel")}><Text style={styles.ctlTextSmall}>{t("subtitleLabel")}</Text></Pressable>
              <Pressable style={styles.ctlTextBtn} onPress={() => setSheet("quality")} accessibilityLabel={t("quality")}>
                <Text style={styles.ctlTextSmall}>{effectiveQuality === "AUTO" ? t("qualityAuto") : effectiveQuality}</Text>
              </Pressable>
              <Pressable style={styles.ctlTextBtn} onPress={() => setSheet("speed")} accessibilityLabel={t("speed")}>
                <Text style={styles.ctlTextSmall}>{formatSpeedLabel(prefs.speed)}</Text>
              </Pressable>
              </>) : null}
              {isDrama && !error ? (
                <Pressable
                  style={styles.ctlBtn}
                  onPress={() => {
                    // 打开选集抽屉时定位到当前集所在页（对齐参考版 scrollIntoView 当前集）
                    const total = item.episodes || 1;
                    const idx = episodeDesc ? total - selectedEpisode : selectedEpisode - 1;
                    setEpisodePage(Math.floor(Math.max(0, idx) / 30));
                    setEpisodeDrawerNotice(false);
                    setSheet("episodes");
                  }}
                  accessibilityLabel={t("episodes")}
                >
                  <Feather name="list" size={20} color={C.textOnMedia} />
                </Pressable>
              ) : null}
              {!isLive ? (
                <Pressable style={styles.ctlBtn} onPress={() => setSheet("sources")} accessibilityLabel={t("sourcesBtn")}>
                  <Feather name="repeat" size={20} color={C.textOnMedia} />
                </Pressable>
              ) : null}
              {landscape && !error ? (
                <Pressable
                  style={styles.ctlTextBtn}
                  accessibilityLabel={`${t("aspectFit")}/${t("aspectFill")}: ${prefs.aspect === "fill" ? t("aspectFill") : t("aspectFit")}`}
                  accessibilityState={{ selected: prefs.aspect === "fill" }}
                  onPress={() => setAspect?.(prefs.aspect === "fill" ? "fit" : "fill")}
                >
                  <Text style={styles.ctlTextSmall}>{prefs.aspect === "fill" ? t("aspectFill") : t("aspectFit")}</Text>
                </Pressable>
              ) : null}
              <Pressable
                style={styles.ctlBtnWide}
                accessibilityLabel={desiredLandscape ? t("exitFullscreen") : t("fullscreen")}
                accessibilityState={{ selected: desiredLandscape }}
                onPress={toggleLandscape}
              >
                <Feather name={desiredLandscape ? "minimize" : "maximize"} size={20} color={C.textOnMedia} />
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>

      {/* 视频下方内容区（L11：横屏卸载省内存，退横按保存偏移恢复） */}
      {!landscape ? (
      <ScrollView
        ref={belowScrollRef}
        testID="player-below-scroll"
        style={styles.flex}
        contentContainerStyle={styles.content}
        contentOffset={{ x: 0, y: belowOffsetRef.current }}
        scrollEventThrottle={16}
        onScroll={(e) => { belowOffsetRef.current = e.nativeEvent.contentOffset.y; }}
      >
        <Text style={styles.contentTitle} numberOfLines={2}>
          {item.title}
        </Text>
        <Text style={styles.contentMeta}>
          {[item.year, ...((item.genre || []) as string[]), item.area, item.currentUpdate].filter(Boolean).join(" · ")}
        </Text>
        {!isLive && enabledCount >= 1 ? (
          <View style={styles.sourceCard}>
            <Feather name="grid" size={17} color={C.purpleBright} />
            <View style={styles.sourceMain}>
              <Text style={styles.sourceName} numberOfLines={1}>
                {item.cmsSourceName || videoSources.find((s) => s.api === item.cmsSourceApi)?.name || t("localRecord")}
              </Text>
              <Text style={styles.sourceSub}>
                {item.episodes || 1} {t("epSuffix")}
              </Text>
            </View>
            {enabledCount > 1 ? (
              <Pressable style={styles.sourceSwitch} onPress={() => setSheet("sources")}>
                <GradientFill />
                <Feather name="repeat" size={14} color={C.onPurple} /><Text style={styles.sourceSwitchText}>{t("switchResource")}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {description.length > 0 ? (
          <View style={styles.synopsis}>
            <Text style={styles.synopsisText}>{descExpanded || description.length <= 80 ? description : `${description.slice(0, 80)}…`}</Text>
            {description.length > 80 ? (
              <Pressable style={styles.synopsisToggle} onPress={() => setDescExpanded(!descExpanded)}>
                <Text style={styles.synopsisToggleText}>{descExpanded ? t("descLess") : t("descMore")}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {isDrama ? (
          <View style={styles.section}>
            <View style={styles.episodesHead}>
              <Text style={styles.sectionTitle}>{tf("episodesTotal", { v0: item.episodes || 1 })}</Text>
              <Pressable
                onPress={() => {
                  setEpisodeDesc(!episodeDesc);
                  setEpisodePage(0);
                }}
                accessibilityLabel={episodeDesc ? t("asc") : t("desc")}
                style={styles.epOrderBtn}
              >
                <Text style={styles.epOrderText}>{episodeDesc ? t("desc") : t("asc")}</Text>
              </Pressable>
            </View>
            {episodeGrid((n) => {
              selectEpisode(n);
            }, selectedEpisode)}
          </View>
        ) : null}
        {related.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.relatedTitle}>{t("relatedTitle")}</Text>
            <View style={styles.gridWrap}>
              {related.map((it) => (
                <View key={`prel-${it.id}`} style={styles.gridCell}>
                  <PosterCard
                    item={it}
                    fluid
                    onPress={() => {
                      onClose();
                      onOpenRelated(it);
                    }}
                    isWatchlisted={(myWatchlist || []).includes(it.id)}
                    onToggleWatchlist={onToggleWatchlist}
                    toggleLabel={t((myWatchlist || []).includes(it.id) ? "unfollow" : "navWatchlist")}
                  />
                </View>
              ))}
            </View>
          </View>
        ) : null}
      </ScrollView>
      ) : null}

      {/* 四个底部抽屉（同时只开一个） */}
      <Sheet visible={sheet === "sources"} title={t("sourceSheetTitle")} closeLabel={t("close")} onClose={() => setSheet(null)}>
        <SourcesSheetBody
          cur={item}
          videoSources={videoSources}
          adultFilter={adultFilter}
          hideAdultSource={hideAdultSource}
          probes={probes}
          onRetest={() => item.title && probe(item.title, true)}
          onPick={(src) => {
            setSheet(null);
            onSwitchSource(src, currentTimeRef.current);
          }}
          t={t}
          tf={tf}
        />
      </Sheet>
      <Sheet visible={sheet === "quality"} title={t("quality")} closeLabel={t("close")} onClose={() => setSheet(null)}>
        {trackHeights.length <= 1 ? <Text style={styles.sheetNote}>{t("qualitySingleNote2")}</Text> : null}
        {["AUTO", "1080P", "720P", "480P", "360P"].map((q) => {
          const tierH = q === "1080P" ? 1080 : q === "720P" ? 720 : q === "480P" ? 480 : 360;
          const available = q === "AUTO" || trackHeights.some((h) => h > 0 && h <= tierH);
          return (
            <Pressable
              key={q}
              style={[styles.sheetOption, effectiveQuality === q ? styles.sheetOptionOn : null, !available ? styles.sheetOptionDisabled : null]}
              disabled={!available}
              onPress={() => selectQuality(q)}
              accessibilityLabel={q === "AUTO" ? t("qualityAuto") : q}
            >
              <Text style={[styles.sheetOptionText, !available ? styles.sheetOptionTextDisabled : null]}>{q === "AUTO" ? t("qualityAuto") : q}</Text>
              {effectiveQuality === q ? <Feather name="check" size={17} color={C.purpleBright} /> : null}
            </Pressable>
          );
        })}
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
        {prefs.subtitleUrl ? <Text style={styles.sheetNote}>{t("subtitleRecentUrl")}: {prefs.subtitleUrl}</Text> : <Text style={styles.sheetNote}>{t("subtitleNoUrl")}</Text>}
      </Sheet>
      <Sheet visible={sheet === "episodes"} title={t("episodes")} closeLabel={t("close")} onClose={() => { setEpisodeDrawerNotice(false); setSheet(null); }}>
        {episodeDrawerNotice ? (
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
  );
}

const makeStyles = (C: ThemeTokens, topbarPaddingTop: number, bottomPadding: number, leftInset: number, rightInset: number, compactControls = false) =>
  StyleSheet.create({
  layer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.bg, zIndex: 30 },
  flex: { flex: 1 },
  videoZone: { width: "100%", aspectRatio: playerLayout.videoAspect, backgroundColor: C.playerBg, position: "relative" },
  // 横屏沉浸：视频区撑满整屏（去掉 16/9 定高），下方内容区隐藏
  videoZoneLandscape: { flex: 1, aspectRatio: undefined },
  belowHidden: { display: "none" },
  video: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  brightnessMask: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  subtitleWrap: { position: "absolute", left: 16, right: 16, bottom: 64, alignItems: "center" },
  subtitleText: {
    color: C.textOnMedia,
    fontSize: 15,
    lineHeight: 21,
    textAlign: "center",
    backgroundColor: "rgba(0,0,0,0.55)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    overflow: "hidden",
  },
  centerMask: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  gestureLayer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  centerRow: { flexDirection: "row", alignItems: "center", gap: 40 },
  centerRowLandscape: { gap: 72 },
  centerSideBtn: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
  },
  centerMainBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
  },
  centerSideText: { color: C.textOnMedia, fontSize: 11, lineHeight: 13 },
  nextBigBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 28, paddingVertical: 14, minHeight: 52, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 6 },
  nextBigText: { color: C.onPurple, fontSize: 15, fontWeight: "700" },
  hudWrap: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  hudPill: { backgroundColor: "rgba(0,0,0,0.65)", borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 },
  hudText: { color: C.textOnMedia, fontSize: 14 },
  seekInd: { position: "absolute", top: 0, bottom: 0, width: "50%", alignItems: "center", justifyContent: "center" },
  seekBack: { left: 0 },
  seekFwd: { right: 0 },
  pausedBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
  },
  pausedBtnText: { color: C.textOnMedia, fontSize: 26 },
  bufferingWrap: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", gap: 10 },
  bufferingText: { color: C.textOnMedia, fontSize: 13 },
  slowRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 4 },
  slowText: { color: C.textOnMedia2, fontSize: 13 },
  slowBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 14, paddingVertical: 8 },
  slowBtnText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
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
  errorPoster: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
  errorPosterImg: { width: "100%", height: "100%" },
  errorPosterFallback: { width: "100%", height: "100%", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 8 },
  errorPosterInitial: { color: C.textOnMedia, fontSize: 34, fontWeight: "700" },
  errorPosterSource: { color: C.textOnMedia2, fontSize: 12, textAlign: "center" },
  // 海报压暗单层 .55（同骨架 posterShade），不与遮罩底色双层叠暗
  errorPosterShade: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.55)" },
  errorInner: { width: "100%", maxWidth: playerLayout.errorMaxWidth, alignItems: "center", gap: 14 },
  errorIcon: {
    width: 64, height: 64, borderRadius: 32,
    backgroundColor: "rgba(255,255,255,0.1)",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.18)",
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
    // 左右垫安全区：横屏刘海/挖孔不遮返回/音量钮（竖屏 inset 为 0 不变）
    paddingLeft: 6 + leftInset,
    paddingRight: 6 + rightInset,
    paddingTop: topbarPaddingTop,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  topbarLandscape: { paddingTop: 2 },
  topbarError: { backgroundColor: "transparent" },
  topBtn: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  topBtnText: { color: C.textOnMedia, fontSize: 20 },
  topTitle: { flex: 1, color: C.textOnMedia, fontSize: 15, fontWeight: "600" },
  topIconBtn: { minWidth: 48, height: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 2 },
  topIconText: { fontSize: 15 },
  topIconLabel: { color: C.textOnMedia, fontSize: 11, marginTop: 1 },
  lockBtn: {
    position: "absolute",
    right: 8 + rightInset,
    top: "36%",
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center",
    justifyContent: "center",
  },
  lockedBadge: {
    position: "absolute",
    right: 8 + rightInset,
    top: "36%",
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center",
    justifyContent: "center",
  },
  lockBtnText: { fontSize: 15 },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.35)", paddingLeft: (compactControls ? 6 : 10) + leftInset, paddingRight: (compactControls ? 6 : 10) + rightInset, paddingBottom: bottomPadding },
  progressRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 0 },
  timeText: { color: C.textOnMedia, fontSize: 13, minWidth: 40, textAlign: "center" },
  track: { flex: 1, height: 36, justifyContent: "center" },
  trackBuffered: { position: "absolute", left: 0, height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.45)" },
  trackPlayed: { position: "absolute", left: 0, height: 4, borderRadius: 2, backgroundColor: C.purple },
  trackThumb: { position: "absolute", width: 14, height: 14, borderRadius: 7, backgroundColor: C.textOnMedia, marginLeft: -7 },
  controls: { flexDirection: "row", alignItems: "center" },
  ctlBtn: { width: compactControls ? 36 : 38, height: 44, alignItems: "center", justifyContent: "center" },
  ctlBtnWide: { width: compactControls ? 40 : 44, height: 44, alignItems: "center", justifyContent: "center" },
  transitionMask: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center" },
  pipIcon: { width: 22, height: 16, borderWidth: 2, borderColor: C.textOnMedia, borderRadius: 3, justifyContent: "flex-end", alignItems: "flex-end", padding: 1 },
  pipIconInner: { width: 8, height: 6, backgroundColor: C.textOnMedia, borderRadius: 1 },
  progressRowLandscape: { paddingVertical: 0 },
  ctlText: { color: C.textOnMedia, fontSize: 17 },
  ctlDisabled: { opacity: 0.35 },
  ctlSpacer: { flex: 1 },
  ctlTextBtn: { minWidth: compactControls ? 36 : 44, height: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: compactControls ? 1 : 4 },
  ctlTextSmall: { color: C.textOnMedia, fontSize: compactControls ? 12 : 13, fontWeight: "600" },
  content: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 32 },
  contentTitle: { color: C.text, fontSize: 17, fontWeight: "700" },
  contentMeta: { color: C.muted, fontSize: 13, marginTop: 5 },

  sourceCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: C.surface,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 14,
    gap: 10,
  },
  sourceIcon: { color: C.purpleBright, fontSize: 17 },
  sourceMain: { flex: 1 },
  sourceName: { color: C.text, fontSize: 14, fontWeight: "600" },
  sourceSub: { color: C.muted, fontSize: 13, marginTop: 2 },
  sourceSwitch: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 12, paddingVertical: 8, minHeight: 44, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 5 },
  sourceSwitchText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  synopsis: { marginTop: 14 },
  synopsisText: { color: C.text2, fontSize: 14, lineHeight: 21 },
  synopsisToggle: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
  synopsisToggleText: { color: C.purpleBright, fontSize: 13 },
  section: { marginTop: 18 },
  sectionTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10 },
  episodesHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  epOrderBtn: { paddingHorizontal: 8, paddingVertical: 6, minHeight: 44, justifyContent: "center" },
  epOrderText: { color: C.purpleBright, fontSize: 13 },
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
  relatedTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10 },
  gridWrap: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -5 },
  gridCell: { width: "33.333%", paddingHorizontal: 5, marginBottom: 14 },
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
  sheetOptionDisabled: { opacity: 0.4 },
  sheetOptionText: { color: C.text, fontSize: 14 },
  sheetOptionTextDisabled: { color: C.muted },
  sheetCheck: { color: C.purpleBright, fontSize: 15 },
});
