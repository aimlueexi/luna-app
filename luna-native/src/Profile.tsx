// 我的页与设置子页（移植自 luna-prototype 批次 4）：
// 主页 = 系统概览卡 + 常用六 + 系统与维护四；子页 = 全屏层（固定顶栏 + 独立滚动）。
// 已定决策：广告过滤原生端不做，推荐页不设开关（adFilter/filterRules 只在数据层保留兼容）。

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Keyboard, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DEFAULT_DOUBAN_ENDPOINT, fetchWithTimeout, hashLockPassword } from "./data";
import { tagLabel, type LangSetting } from "./i18n";
import { APP_VERSION, K_NETWORK_PROXY, K_NETWORK_PROXY_BACKUP, nextProxyTs, safeSet, serializeNetworkProxy } from "./storage";
import { Sheet } from "./Sheet";
import { getLockFail, loadLockFail, lockRemainingMs, recordLockFail, resetLockFail } from "./lockFail";
import type { AppCtx } from "./ctx";
import { useThemeTokens, type ThemeTokens } from "./theme";
import { getFeedbackLogs, isFeedbackEnabled, loadFeedbackState, logFeedback, logFeedbackThrottled, subscribeFeedback } from "./feedbackLog";

// CR-20270102 M1 禁用点击禁止静默：禁用态只由 accessibilityState.
// disabled 表达，Pressable 不设 disabled 吞点击；点按必 toast 和/或
// 日志说明原因、状态不变（同 Feedback A3 口径推广全部禁用面）。
const logDisabledPress = (where: string, label: string) =>
  logFeedback(`操作 ${where} ${label} 禁用点击不可操作：数据加载失败或未完成（partial/unknown）暂不可操作`);


export type ProfilePageId = "playback" | "recommend" | "language" | "liveSource" | "videoSource" | "tvbox" | "lock" | "network" | "data" | "feedback" | "about";

// 子页外壳：全屏层，固定顶栏（返回 + 标题 + 可选添加钮）+ 独立滚动内容
export function SubpageShell({
  title,
  backLabel,
  onBack,
  onAdd,
  addLabel,
  children,
}: {
  title: string;
  backLabel: string;
  onBack: () => void;
  onAdd?: () => void;
  addLabel?: string;
  children: ReactNode;
}) {
  const C = useThemeTokens();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={styles.subpageLayer}>
      <View style={[styles.subpageHead, { paddingTop: insets.top + 8 }]}>
        <Pressable style={styles.backBtn} onPress={() => { logFeedback(`操作 我的设置子页 返回: ${title}`); onBack(); }} accessibilityRole="button" accessibilityLabel={backLabel}>
          <Feather name="arrow-left" size={21} color={C.text} />
        </Pressable>
        <Text style={styles.subpageTitle}>{title}</Text>
        {onAdd ? (
          <Pressable style={styles.backBtn} onPress={() => { logFeedback(`操作 我的设置子页 添加点击: ${title} ${addLabel || ""}`.trim()); onAdd(); }} accessibilityRole="button" accessibilityLabel={addLabel}>
            <Feather name="plus" size={20} color={C.text2} />
          </Pressable>
        ) : (
          <View style={styles.backBtn} />
        )}
      </View>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView style={styles.flex} contentContainerStyle={styles.subpageContent} keyboardShouldPersistTaps="handled" scrollEventThrottle={16} onScroll={(e) => logFeedbackThrottled(`profile-subpage-${title}`, `操作 我的设置子页 滚动: ${title} y=${Math.round(e.nativeEvent.contentOffset.y)}`, 10000)}>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

// 设置开关行：整行可点（RN Switch 仅作指示，点按整行切换）。
// CR-20270102 禁用点击禁止静默：Pressable 不设 disabled（会吞点击），
// 禁用态由 accessibilityState.disabled 表达，点按走 onDisabledPress
// （调用方 toast+日志）；未传时至少落一条禁用点击日志，状态不变。
export function SettingSwitch({ label, desc, on, onToggle, disabled, suppressLog, onDisabledPress }: { label: string; desc?: string; on: boolean; onToggle: () => void; disabled?: boolean; suppressLog?: boolean; onDisabledPress?: () => void }) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <Pressable
      style={[styles.settingRow, disabled ? styles.settingRowDisabled : null]}
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled: !!disabled }}
      accessibilityLabel={label}
      onPress={() => {
        if (disabled) {
          if (onDisabledPress) onDisabledPress();
          else logFeedback(`操作 设置开关 ${label} 禁用点击不可操作`);
          return;
        }
        onToggle(); if (!suppressLog) logFeedback(`操作 设置开关 ${label}=${!on ? "开" : "关"}`);
      }}
    >
      <View style={styles.settingRowMain}>
        <Text style={styles.settingRowLabel}>{label}</Text>
        {desc ? <Text style={styles.settingRowDesc}>{desc}</Text> : null}
      </View>
      {/* 包D-3 单聚焦：内层 Switch 只作指示，整行是唯一可聚焦/可点路径，
          读屏不重复播报、两条切换路径不分叉 */}
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Switch
          value={on}
          disabled={disabled}
          trackColor={{ false: C.switchOff, true: C.purple }}
          thumbColor={C.onPurple}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        />
      </View>
    </Pressable>
  );
}

export function RadioRow({ label, checked, onPress, disabled, onDisabledPress }: { label: string; checked: boolean; onPress: () => void; disabled?: boolean; onDisabledPress?: () => void }) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <Pressable style={[styles.radioRow, disabled ? styles.settingRowDisabled : null]} accessibilityRole="radio" accessibilityState={{ checked, disabled: !!disabled }} accessibilityLabel={label} onPress={() => { if (disabled) { if (onDisabledPress) onDisabledPress(); else logDisabledPress("设置单选", label); return; } onPress(); logFeedback(`操作 设置 单选切换选择: ${label}`); }}>
      <Text style={styles.radioLabel}>{label}</Text>
      {checked ? <Feather name="check" size={14} color={C.onPurple} /> : null}
    </Pressable>
  );
}

// 菜单多彩色板（D1=A 保留原值入 token）：图标 -> menuTile* token 键，
const MENU_ICON_TOKENS: Record<string, keyof ThemeTokens> = { sliders: "menuTilePurple", star: "menuTileMagenta", globe: "menuTileCyan", radio: "menuTilePurple", film: "menuTileDeepPurple", package: "menuTileMagenta", shield: "menuTileSlate", wifi: "menuTileCyan", database: "menuTileBlue", info: "menuTilePurple", key: "menuTileSlate", unlock: "menuTileCyan", "external-link": "menuTileSlate", "refresh-cw": "menuTileCyan", "book-open": "menuTileMagenta", "help-circle": "menuTileCyan" };

// logPress 默认记通用点击；onPress 内已记专属日志的行（关于页三行）
// 传 false 去重，避免一次点击落两条
function MenuRow({ icon, label, badge, onPress, logPress = true, disabled, onDisabledPress }: { icon: string; label: string; badge?: string; onPress: () => void; logPress?: boolean; disabled?: boolean; onDisabledPress?: () => void }) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <Pressable style={[styles.menuRow, disabled ? styles.settingRowDisabled : null]} accessibilityState={{ disabled: !!disabled }} accessibilityLabel={label} onPress={() => { if (disabled) { if (onDisabledPress) onDisabledPress(); else logDisabledPress("我的设置菜单", label); return; } if (logPress) logFeedback(`操作 我的设置子页 打开点击: ${label}`); onPress(); }}>
      <View style={[styles.menuIconTile, { backgroundColor: C[MENU_ICON_TOKENS[icon] || "menuTilePurple"] }]}>
        <Feather name={icon as any} size={17} color={C.textOnMedia} />
      </View>
      <Text style={styles.menuLabel}>{label}</Text>
      {badge ? <Text style={styles.menuBadge} numberOfLines={1}>{badge}</Text> : null}
      <Feather name="chevron-right" size={17} color={C.muted} />
    </Pressable>
  );
}

// 我的主页：系统概览卡 + 常用/系统与维护菜单
export function ProfileHome({ ctx, onOpenPage }: { ctx: AppCtx; onOpenPage: (p: ProfilePageId) => void }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, videoSources, liveSources, myWatchlist, langSetting, networkProxy, lockHash, tvboxSubs } = ctx;
  // 水合未完成（品牌门兜底放行）时计数/状态未知：显 … 不下 0/未配置假结论
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const badge = (v: string) => (hydrated ? v : "…");
  const langBadge = langSetting === "system" ? t("langFollowSystem") : langSetting === "zh-CN" ? t("langZhCN") : langSetting === "zh-TW" ? t("langZhTW") : t("langEn");
  const networkBadge = networkProxy.general ? (networkProxy.hls ? t("proxyBoth") : t("generalProxyLabel")) : networkProxy.hls ? t("proxyHlsOnly") : t("notConfigured");
  // 包D-1 入口徽标：诊断开关+条数在我的页可见，订阅日志变化刷新
  const [feedbackBadge, setFeedbackBadge] = useState(() =>
    tf("feedbackBadge", { v0: t(isFeedbackEnabled() ? "enabledOn" : "enabledOff"), v1: getFeedbackLogs().length }),
  );
  useEffect(() => {
    const sync = () =>
      setFeedbackBadge(tf("feedbackBadge", { v0: t(isFeedbackEnabled() ? "enabledOn" : "enabledOff"), v1: getFeedbackLogs().length }));
    sync();
    const unsub = subscribeFeedback(sync);
    void loadFeedbackState().then(sync);
    return unsub;
  }, [t, tf]);
  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.profileContent} scrollEventThrottle={16} onScroll={(e) => logFeedbackThrottled("profile-home", `操作 我的 滚动: y=${Math.round(e.nativeEvent.contentOffset.y)}`, 10000)}>
      <View style={styles.profileHead}>
        <Text style={styles.profileTitle}>{t("profileTitle")}</Text>
        <Pressable style={styles.bellBtn} accessibilityLabel={t("notifications")} onPress={() => { logFeedback("操作 我的 通知提醒 打开点击"); ctx.openNotifications(); }}>
          <Feather name="bell" size={20} color={C.text2} />
        </Pressable>
      </View>
      <View style={styles.overviewCard}>
        <Text style={styles.overviewBadge}>{t("overviewBadge")}</Text>
        <Text style={styles.overviewTitle}>{t("overviewTitle")}</Text>
        <View style={styles.overviewChips}>
          <View style={styles.overviewChip}>
            <Text style={styles.overviewChipText}>
              {t("videoSourcesLabel")} {hydrated ? videoSources.length : "…"}
            </Text>
          </View>
          <View style={styles.overviewChip}>
            <Text style={styles.overviewChipText}>
              {t("liveSourcesLabel")} {hydrated ? liveSources.length : "…"}
            </Text>
          </View>
          <View style={styles.overviewChip}>
            <Text style={styles.overviewChipText}>
              {t("navWatchlist")} {hydrated ? myWatchlist.length : "…"}
            </Text>
          </View>
        </View>
      </View>
      <Text style={styles.profileSection}>{t("sectionCommon")}</Text>
      <View style={styles.menuCard}>
        <MenuRow icon="sliders" label={t("menuPlayback")} onPress={() => onOpenPage("playback")} />
        <MenuRow icon="star" label={t("menuRecommend")} onPress={() => onOpenPage("recommend")} />
        <MenuRow icon="globe" label={t("menuLanguage")} badge={badge(langBadge)} onPress={() => onOpenPage("language")} />
        <MenuRow icon="radio" label={t("menuLive")} badge={badge(`${liveSources.filter((s) => s.enabled).length}/${liveSources.length}`)} onPress={() => onOpenPage("liveSource")} />
        <MenuRow icon="film" label={t("menuVideo")} badge={badge(`${videoSources.filter((s) => s.enabled).length}/${videoSources.length}`)} onPress={() => onOpenPage("videoSource")} />
        <MenuRow icon="package" label={t("menuTvbox")} badge={badge(tf("badgeTvbox", { v0: tvboxSubs.length }))} onPress={() => onOpenPage("tvbox")} />
      </View>
      <Text style={styles.profileSection}>{t("sectionSystem")}</Text>
      <View style={styles.menuCard}>
        <MenuRow icon="shield" label={t("menuLock")} badge={badge(lockHash ? t("enabledOn") : t("enabledOff"))} onPress={() => onOpenPage("lock")} />
        <MenuRow icon="wifi" label={t("menuNetwork")} badge={badge(networkBadge)} onPress={() => onOpenPage("network")} />
        <MenuRow icon="database" label={t("menuData")} onPress={() => onOpenPage("data")} />
        <MenuRow icon="help-circle" label={t("menuFeedback")} badge={feedbackBadge} onPress={() => onOpenPage("feedback")} />
        <MenuRow icon="info" label={t("menuAbout")} badge={`Luna ${APP_VERSION}`} onPress={() => onOpenPage("about")} />
      </View>
    </ScrollView>
  );
}

// 播放与外观：连播/单集循环/字幕开关、主题三选（先存值，浅色渲染批次 5）、字幕 URL（最近 8 条）、自动跳过灰显
export function PlaybackPage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, autoPlay, setAutoPlay, loopSingle, setLoopSingle, subtitlesOn, setSubtitlesOn, themeMode, setThemeMode, subtitleUrl, setSubtitleUrl, recentSubtitleUrls, setRecentSubtitleUrls, showToast } = ctx;
  // 水合未完成（兜底期）偏好未知：写动作禁用，防拨动在水合完成时被存量覆盖丢失
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const guardHydrated = (label: string) => {
    if (hydrated) return true;
    logDisabledPress("播放与外观", label);
    showToast(t("loadFailedRetryLater"));
    return false;
  };
  const [draft, setDraft] = useState(subtitleUrl);
  useEffect(() => {
    setDraft(subtitleUrl);
  }, [subtitleUrl]);
  const saveSubtitleUrl = () => {
    if (!guardHydrated(t("save"))) return;
    const u = draft.trim();
    if (!u) {
      showToast(t("enterSubtitleUrl"));
      return;
    }
    if (!/\.(vtt|srt)(\?|#|$)/i.test(u)) {
      showToast(t("subtitleOnlyVttSrt"));
      return;
    }
    setSubtitleUrl(u);
    setRecentSubtitleUrls((prev) => [u, ...prev.filter((x) => x !== u)].slice(0, 8));
    logFeedback(`操作 播放与外观 设置 字幕URL 保存: ${u}`);
    showToast(t("subtitleSaved"));
  };
  return (
    <View>
      <View style={styles.card}>
        <SettingSwitch label={t("autoPlayNextLabel")} desc={t("autoPlayNextHint")} on={autoPlay} onToggle={() => setAutoPlay(!autoPlay)} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("autoPlayNextLabel"))} />
        <SettingSwitch label={t("loopSingleLabel")} desc={t("loopSingleHint")} on={loopSingle} onToggle={() => setLoopSingle(!loopSingle)} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("loopSingleLabel"))} />
        <SettingSwitch label={t("subtitleLabel")} desc={t("subtitleDesc")} on={subtitlesOn} onToggle={() => setSubtitlesOn(!subtitlesOn)} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("subtitleLabel"))} />
        {/* Q4：自动跳过未实现，隐藏占位入口 */}
      </View>
      <Text style={styles.subpageSection}>{t("themeLabel")}</Text>
      <View style={styles.card}>
        <RadioRow label={t("langFollowSystem")} checked={themeMode === "system"} onPress={() => setThemeMode("system")} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("langFollowSystem"))} />
        <RadioRow label={t("themeLight")} checked={themeMode === "light"} onPress={() => setThemeMode("light")} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("themeLight"))} />
        <RadioRow label={t("themeDark")} checked={themeMode === "dark"} onPress={() => setThemeMode("dark")} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("themeDark"))} />
      </View>
      <Text style={styles.subpageSection}>{t("subtitleUrlLabel")}</Text>
      <View style={[styles.card, styles.cardPad]}>
        <Text style={styles.settingRowDesc}>{t("subtitleUrlDesc")}</Text>
        <View style={styles.fieldRow}>
          <TextInput
            style={styles.textInput}
            value={draft}
            onChangeText={setDraft}
            placeholder="https://example.com/subtitle.vtt"
            placeholderTextColor={C.muted}
            accessibilityLabel={t("subtitleUrlLabel")}
            autoCapitalize="none"
            autoCorrect={false}
            // M1a partial 可编辑进本地草稿，保存仍走 guardHydrated 禁用守卫
          />
          <Pressable style={styles.fieldBtn} accessibilityLabel={t("save")} accessibilityState={{ disabled: !hydrated }} onPress={saveSubtitleUrl}>
            <Text style={styles.fieldBtnText}>{t("save")}</Text>
          </Pressable>
        </View>
        {recentSubtitleUrls.length > 0 ? (
          <View style={styles.recentList}>
            <Text style={styles.recentTitle}>{t("recentUsed")}</Text>
            {recentSubtitleUrls.map((u) => (
              <Pressable
                key={u}
                style={styles.recentItem}
                accessibilityLabel={u}
               
                accessibilityState={{ disabled: !hydrated }}
                onPress={() => {
                  if (!guardHydrated(u)) return;
                  // 点最近项立即生效（对齐参考版），同时回填草稿
                  logFeedback(`操作 播放与外观 设置 字幕最近项 点击: ${u}`);
                  setDraft(u);
                  setSubtitleUrl(u);
                  setRecentSubtitleUrls((prev) => [u, ...prev.filter((x) => x !== u)].slice(0, 8));
                  showToast(t("subtitleSaved"));
                }}
              >
                <Text style={styles.recentItemText} numberOfLines={1}>
                  {u}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

// 推荐与过滤：豆瓣推荐/接口/标签、成人过滤、QoS（广告过滤原生端不设开关）
export function RecommendPage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const {
    t,
    tf,
    lang,
    recommendOn,
    setRecommendOn,
    adultFilter,
    setAdultFilter,
    hideAdultSource,
    setHideAdultSource,
    doubanEndpoint,
    setDoubanEndpoint,
    doubanDisplayType,
    setDoubanDisplayType,
    doubanMovieTags,
    setDoubanMovieTags,
    doubanTvTags,
    setDoubanTvTags,
    qosEnabled,
    setQosEnabled,
    qosStats,
    setQosStats,
    showToast,
  } = ctx;
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const guardHydrated = (label: string) => {
    if (hydrated) return true;
    logDisabledPress("推荐与过滤", label);
    showToast(t("loadFailedRetryLater"));
    return false;
  };
  const [endpointDraft, setEndpointDraft] = useState(doubanEndpoint);
  const [newTag, setNewTag] = useState("");
  useEffect(() => {
    setEndpointDraft(doubanEndpoint);
  }, [doubanEndpoint]);
  const saveDoubanEndpoint = () => {
    if (!guardHydrated(t("save"))) return;
    const v = endpointDraft.trim();
    if (!v) {
      logFeedback(`操作 推荐与过滤 设置 豆瓣接口地址 保存恢复默认: ${DEFAULT_DOUBAN_ENDPOINT}`);
      setDoubanEndpoint(DEFAULT_DOUBAN_ENDPOINT);
      showToast(t("endpointRestored"));
      return;
    }
    if (!/^https?:\/\//i.test(v)) {
      showToast(t("endpointScheme"));
      return;
    }
    setDoubanEndpoint(v.replace(/\/+$/, ""));
    logFeedback(`操作 推荐与过滤 设置 豆瓣接口地址 保存: ${v.replace(/\/+$/, "")}`);
    showToast(t("endpointSavedToast"));
  };
  const currentTags = doubanDisplayType === "movie" ? doubanMovieTags : doubanTvTags;
  const addTag = () => {
    if (!guardHydrated(t("add"))) return;
    const tag = newTag.trim();
    if (!tag) return;
    if (doubanDisplayType === "movie") {
      if (doubanMovieTags.includes(tag)) return;
      setDoubanMovieTags([...doubanMovieTags, tag]);
    } else {
      if (doubanTvTags.includes(tag)) return;
      setDoubanTvTags([...doubanTvTags, tag]);
    }
    logFeedback(`操作 推荐与过滤 设置 豆瓣标签 添加: ${tag}`);
    setNewTag("");
  };
  const removeTag = (tag: string) => {
    if (!guardHydrated(tag)) return;
    logFeedback(`操作 推荐与过滤 设置 豆瓣标签 删除: ${tag}`);
    if (doubanDisplayType === "movie") setDoubanMovieTags(doubanMovieTags.filter((x) => x !== tag));
    else setDoubanTvTags(doubanTvTags.filter((x) => x !== tag));
  };
  return (
    <View>
      <View style={styles.card}>
        <SettingSwitch label={t("doubanEnable")} desc={t("doubanRowDesc")} on={recommendOn} onToggle={() => setRecommendOn(!recommendOn)} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("doubanEnable"))} />
        <SettingSwitch label={t("filterAdultContent")} desc={t("adultFilterFetchDesc")} on={adultFilter} onToggle={() => setAdultFilter(!adultFilter)} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("filterAdultContent"))} />
        <SettingSwitch label={t("hideAdultSources")} desc={t("hideAdultDesc")} on={hideAdultSource} onToggle={() => setHideAdultSource(!hideAdultSource)} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("hideAdultSources"))} />
      </View>
      <Text style={styles.subpageSection}>{t("doubanEndpointLabel")}</Text>
      <View style={[styles.card, styles.cardPad]}>
        <View style={styles.fieldRow}>
          <TextInput
            style={styles.textInput}
            value={endpointDraft}
            onChangeText={setEndpointDraft}
            placeholder={DEFAULT_DOUBAN_ENDPOINT}
            placeholderTextColor={C.muted}
            accessibilityLabel={t("doubanEndpoint")}
            autoCapitalize="none"
            autoCorrect={false}
            // M1a partial 可编辑进本地草稿，保存仍走 guardHydrated 禁用守卫
          />
          <Pressable style={styles.fieldBtn} accessibilityLabel={t("save")} accessibilityState={{ disabled: !hydrated }} onPress={saveDoubanEndpoint}>
            <Text style={styles.fieldBtnText}>{t("save")}</Text>
          </Pressable>
        </View>
        <View style={styles.segRow} accessibilityRole="radiogroup" accessibilityLabel={t("doubanDisplayType")}>
          <Pressable style={[styles.segBtn, doubanDisplayType === "movie" ? styles.segBtnOn : null]} accessibilityRole="radio" accessibilityState={{ checked: doubanDisplayType === "movie", disabled: !hydrated }} accessibilityLabel={t("catMovie")} onPress={() => { if (!guardHydrated(t("catMovie"))) return; logFeedback("操作 推荐与过滤 设置 豆瓣展示类型 切换: 电影 movie"); setDoubanDisplayType("movie"); }}>
            <Text style={[styles.segBtnText, doubanDisplayType === "movie" ? styles.segBtnTextOn : null]}>{t("catMovie")}</Text>
          </Pressable>
          <Pressable style={[styles.segBtn, doubanDisplayType === "tv" ? styles.segBtnOn : null]} accessibilityRole="radio" accessibilityState={{ checked: doubanDisplayType === "tv", disabled: !hydrated }} accessibilityLabel={t("catTv")} onPress={() => { if (!guardHydrated(t("catTv"))) return; logFeedback("操作 推荐与过滤 设置 豆瓣展示类型 切换: 电视剧 tv"); setDoubanDisplayType("tv"); }}>
            <Text style={[styles.segBtnText, doubanDisplayType === "tv" ? styles.segBtnTextOn : null]}>{t("catTv")}</Text>
          </Pressable>
        </View>
        <Text style={styles.recentTitle}>{tf("tagsOfType", { v0: t(doubanDisplayType === "movie" ? "catMovie" : "catTv") })}</Text>
        <View style={styles.tagWrap}>
          {currentTags.map((tag) => (
            <View key={tag} style={styles.tagChip}>
              <Text style={styles.tagChipText} numberOfLines={1}>{tagLabel(lang, tag)}</Text>
              <Pressable style={styles.tagDel} accessibilityLabel={tf("deleteTagAria", { v0: tagLabel(lang, tag) })} accessibilityState={{ disabled: !hydrated }} onPress={() => removeTag(tag)}>
                <Feather name="trash-2" size={14} color={C.muted} />
              </Pressable>
            </View>
          ))}
        </View>
        <View style={styles.fieldRow}>
          <TextInput
            style={styles.textInput}
            value={newTag}
            onChangeText={setNewTag}
            placeholder={t("newTag")}
            placeholderTextColor={C.muted}
            accessibilityLabel={t("newTag")}
            autoCapitalize="none"
            autoCorrect={false}
            // M1a partial 可编辑进本地草稿，保存仍走 guardHydrated 禁用守卫
          />
          <Pressable style={styles.fieldBtn} accessibilityLabel={t("add")} accessibilityState={{ disabled: !hydrated }} onPress={addTag}>
            <Text style={styles.fieldBtnText}>{t("add")}</Text>
          </Pressable>
        </View>
      </View>
      <Text style={styles.subpageSection}>{t("qosSection")}</Text>
      <View style={styles.card}>
        <SettingSwitch label={t("qosEnable")} desc={t("qosHint")} on={qosEnabled} onToggle={() => setQosEnabled(!qosEnabled)} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("qosEnable"))} />
        <View style={styles.qosStats}>
          <Text style={styles.qosLine}>
            {t("qosSessions")} {qosStats.sessions} {tf("qosAvgStartLine", { v0: qosStats.startCount > 0 ? `${Math.round(qosStats.startTotalMs / qosStats.startCount)}ms` : "0ms" })}
          </Text>
          <Text style={styles.qosLine}>
            {t("qosBuffer")} {tf("qosBufferLine", { v0: qosStats.bufferCount, v1: qosStats.bufferTotalMs, v2: qosStats.errors })}
          </Text>
          <Pressable
            style={styles.qosReset}
            accessibilityLabel={t("resetStats")}
           
            accessibilityState={{ disabled: !hydrated }}
            onPress={() => {
              if (!guardHydrated(t("resetStats"))) return;
              logFeedback("操作 推荐与过滤 设置 QoS统计 重置");
              setQosStats({ sessions: 0, startTotalMs: 0, startCount: 0, bufferCount: 0, bufferTotalMs: 0, errors: 0 });
              showToast(t("qosResetDone"));
            }}
          >
            <Text style={styles.qosResetText}>{t("resetStats")}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

// 语言页：4 选项单选，即时生效
export function LanguagePage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, langSetting, setLangSetting, showToast } = ctx;
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const guardHydrated = (label: string) => {
    if (hydrated) return true;
    logDisabledPress("语言", label);
    showToast(t("loadFailedRetryLater"));
    return false;
  };
  const opts: { id: LangSetting; label: string }[] = [
    { id: "system", label: t("langFollowSystem") },
    { id: "zh-CN", label: t("langZhCN") },
    { id: "zh-TW", label: t("langZhTW") },
    { id: "en", label: t("langEn") },
  ];
  return (
    <View>
      <View style={[styles.card, styles.cardPad]}>
        <Text style={styles.settingRowLabel}>{t("langTitle")}</Text>
        <Text style={styles.settingRowDesc}>{t("langDesc")}</Text>
      </View>
      <View style={styles.card}>
        {opts.map((opt) => (
          <RadioRow key={opt.id} label={opt.label} checked={langSetting === opt.id} onPress={() => setLangSetting(opt.id)} disabled={!hydrated} onDisabledPress={() => guardHydrated(opt.label)} />
        ))}
      </View>
    </View>
  );
}

// 访问保护：设置/修改/关闭密码（只存 cyrb53 哈希，连错 5 次锁 30 秒）
// Q19/H2：失败计数/锁定与主校验门共用 lockFail 落盘

export function LockPage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, lockHash, setLockHash, showToast } = ctx;
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const guardHydrated = (label: string) => {
    if (hydrated) return true;
    logDisabledPress("访问保护", label);
    showToast(t("loadFailedRetryLater"));
    return false;
  };
  const [showModal, setShowModal] = useState(false);
  const [mode, setMode] = useState<"set" | "change">("set");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showClose, setShowClose] = useState(false);
  const [, setFailCount] = useState(getLockFail().count);
  const [lockUntil, setLockUntil] = useState(getLockFail().until);
  useEffect(() => {
    void loadLockFail().then((st) => { setFailCount(st.count); setLockUntil(st.until); });
  }, []);

  const verifyCurrent = (): boolean => {
    const remain = Math.max(lockRemainingMs(), lockUntil - Date.now());
    if (remain > 0) {
      showToast(tf("lockTooMany", { v0: Math.ceil(remain / 1000) }));
      return false;
    }
    if (hashLockPassword(current) !== lockHash) {
      const { state, justLocked } = recordLockFail();
      setFailCount(state.count); setLockUntil(state.until);
      showToast(justLocked ? t("tooManyAttempts") : t("lockPwdWrong"));
      return false;
    }
    resetLockFail();
    setFailCount(0); setLockUntil(0);
    return true;
  };
  const openModal = (m: "set" | "change") => {
    if (!guardHydrated(m === "change" ? t("changePassword") : t("setPwdTitle"))) return;
    setMode(m);
    setNext("");
    setConfirm("");
    setCurrent("");
    setShowModal(true);
  };
  const savePassword = () => {
    if (!guardHydrated(t("save"))) return;
    if (mode === "change" && !verifyCurrent()) return;
    if (next.length < 4) {
      showToast(t("pwdMin4"));
      return;
    }
    if (next !== confirm) {
      showToast(t("lockPwdMismatch"));
      return;
    }
    setLockHash(hashLockPassword(next));
    logFeedback(mode === "change" ? "操作 访问保护 设置 修改密码 成功" : "操作 访问保护 设置 设置密码 成功");
    setShowModal(false);
    showToast(mode === "change" ? t("accessPwdChanged") : t("lockPwdSet"));
  };
  const closeProtection = () => {
    if (!guardHydrated(t("confirmClose"))) return;
    if (!verifyCurrent()) return;
    setLockHash(null);
    logFeedback("操作 访问保护 设置 关闭保护密码 成功");
    setShowClose(false);
    showToast(t("lockTurnedOff"));
  };

  return (
    <View>
      <View style={[styles.card, styles.cardPad]}>
        <Text style={styles.settingRowLabel}>{t("menuLock")}</Text>
        <Text style={styles.settingRowDesc}>{lockHash ? t("lockOnHint") : t("lockOffHint")}</Text>
      </View>
      <View style={styles.card}>
        {lockHash ? (
          <>
            <MenuRow icon="key" label={t("changePassword")} onPress={() => openModal("change")} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("changePassword"))} />
            <MenuRow
              icon="unlock"
              label={t("turnOffLock")}
             
              onPress={() => {
                if (!guardHydrated(t("turnOffLock"))) return;
                setCurrent("");
                setShowClose(true);
              }}
            />
          </>
        ) : (
          <MenuRow icon="key" label={t("setPwdTitle")} onPress={() => openModal("set")} disabled={!hydrated} onDisabledPress={() => guardHydrated(t("setPwdTitle"))} />
        )}
      </View>

      <Sheet visible={showModal} title={mode === "change" ? t("changeAccessPwd") : t("setPwdTitle")} closeLabel={t("close")} onClose={() => setShowModal(false)}>
        {mode === "change" ? (
          <TextInput style={styles.textInputFull} value={current} onChangeText={setCurrent} placeholder={t("lockCurrentPwd")} placeholderTextColor={C.muted} accessibilityLabel={t("lockCurrentPwd")} secureTextEntry />
        ) : null}
        <TextInput style={styles.textInputFull} value={next} onChangeText={setNext} placeholder={t("newPasswordMin")} placeholderTextColor={C.muted} accessibilityLabel={t("newPassword")} secureTextEntry />
        <TextInput style={styles.textInputFull} value={confirm} onChangeText={setConfirm} placeholder={t("newPwdAgain")} placeholderTextColor={C.muted} accessibilityLabel={t("confirmPwdPh")} secureTextEntry />
        <Text style={styles.sheetNote}>{t("pwdHashOnly")}</Text>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("save")} accessibilityState={{ disabled: !hydrated }} onPress={savePassword}>
          <Text style={styles.primaryBtnText}>{t("save")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={showClose} title={t("turnOffLock")} closeLabel={t("close")} onClose={() => setShowClose(false)}>
        <TextInput style={styles.textInputFull} value={current} onChangeText={setCurrent} placeholder={t("lockCurrentPwd")} placeholderTextColor={C.muted} accessibilityLabel={t("lockCurrentPwd")} secureTextEntry />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("confirmClose")} accessibilityState={{ disabled: !hydrated }} onPress={closeProtection}>
          <Text style={styles.primaryBtnText}>{t("confirmClose")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}

// 网络与代理：通用代理 / HLS 代理（草稿保存，变更需访问密码）+ 代理鉴权（需先设访问密码）
export function NetworkPage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, networkProxy, setNetworkProxy, lockHash, requireUnlock, showToast } = ctx;
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const guardHydrated = (label: string) => {
    if (hydrated) return true;
    logDisabledPress("网络与代理", label);
    showToast(t("loadFailedRetryLater"));
    return false;
  };
  const [generalInput, setGeneralInput] = useState(networkProxy.general);
  const [hlsInput, setHlsInput] = useState(networkProxy.hls);
  useEffect(() => {
    setGeneralInput(networkProxy.general);
    setHlsInput(networkProxy.hls);
  }, [networkProxy.general, networkProxy.hls]);
  const saveProxy = () => {
    if (!guardHydrated(t("saveProxy"))) return;
    const norm = (v: string) => v.trim().replace(/\/+$/, "");
    const general = norm(generalInput);
    const hls = norm(hlsInput);
    const valid = (v: string) => v === "" || /^https?:\/\/[^\s/]+(?::\d+)?(?:\/[^\s]*)?$/.test(v);
    if (!valid(general) || !valid(hls)) {
      showToast(t("proxyInvalid"), "error");
      return;
    }
    logFeedback(`操作 网络与代理 设置 代理 保存点击: 通用=${general || "未配置"} HLS=${hls || "未配置"}`);
    requireUnlock(() => {
      logFeedback(`操作 网络与代理 设置 代理 保存成功: 通用=${general || "未配置"} HLS=${hls || "未配置"}`);
      const next = { ...networkProxy, general, hls, ts: nextProxyTs() };
      setNetworkProxy(next);
      setGeneralInput(general);
      setHlsInput(hls);
      Keyboard.dismiss();
      // 保存即落盘再提示，避免 effect 未跑完就杀进程导致重进变空；
      // 双键任一写失败明确提示，不假报已保存（第四轮 Medium）
      const raw = serializeNetworkProxy(next);
      void Promise.all([safeSet(K_NETWORK_PROXY, raw), safeSet(K_NETWORK_PROXY_BACKUP, raw)]).then(([okMain, okBackup]) => {
        if (okMain && okBackup) showToast(t("proxySaved"), "success");
        else showToast(t("proxySaveFailed"), "error");
      });
    });
  };
  const toggleAuth = () => {
    if (!guardHydrated(t("proxyAuth"))) return;
    if (!lockHash) {
      showToast(t("setPwdFirst"));
      return;
    }
    setNetworkProxy({ ...networkProxy, auth: !networkProxy.auth });
  };
  return (
    <View>
      <View style={[styles.card, styles.cardPad]}>
        <Text style={styles.settingRowLabel}>{t("generalProxyLabel")}</Text>
        <Text style={styles.settingRowDesc}>{t("generalProxyHint")}</Text>
        <TextInput
          style={styles.textInputFull}
          value={generalInput}
          onChangeText={setGeneralInput}
          placeholder={t("generalProxyEx")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("generalProxyLabel")}
          autoCapitalize="none"
          autoCorrect={false}
          // M1a partial 可编辑进本地草稿，保存仍走 guardHydrated 禁用守卫
        />
        <Text style={[styles.settingRowLabel, styles.labelGap]}>{t("hlsProxyLabel")}</Text>
        <Text style={styles.settingRowDesc}>{t("hlsProxyHint")}</Text>
        <TextInput
          style={styles.textInputFull}
          value={hlsInput}
          onChangeText={setHlsInput}
          placeholder={t("hlsProxyPh")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("hlsProxyLabel")}
          autoCapitalize="none"
          autoCorrect={false}
          // M1a partial 可编辑进本地草稿，保存仍走 guardHydrated 禁用守卫
        />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("saveProxy")} accessibilityState={{ disabled: !hydrated }} onPress={saveProxy}>
          <Text style={styles.primaryBtnText}>{t("saveProxy")}</Text>
        </Pressable>
      </View>
      <View style={styles.card}>
        <SettingSwitch label={t("proxyAuth")} desc={t("proxyAuthDesc")} on={networkProxy.auth} onToggle={toggleAuth} disabled={!lockHash || !hydrated} onDisabledPress={() => { if (!guardHydrated(t("proxyAuth"))) return; logFeedback(`操作 网络与代理 ${t("proxyAuth")} 禁用点击不可操作：未设置访问密码暂不可操作`); showToast(t("setPwdFirst")); }} />
      </View>
    </View>
  );
}

// 关于与隐私：版本/作者/GitHub/检查更新/隐私说明
export function AboutPage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, showToast } = ctx;
  const [checking, setChecking] = useState(false);
  const [showPolicy, setShowPolicy] = useState(false);
  const checkForUpdate = async () => {
    if (checking) return;
    logFeedback("操作 关于与隐私 设置 检查更新 点击开始");
    setChecking(true);
    try {
      // 404=尚无 release、视为已是最新（正常结果），不记网络失败
      const res = await fetchWithTimeout(
        "https://api.github.com/repos/aimlueexi/luna-app/releases/latest",
        undefined,
        8000,
        { expectedStatuses: [404] },
      );
      if (res.status === 404) {
        showToast(t("updateLatest"));
        return;
      }
      if (!res.ok) throw new Error("HTTP " + res.status);
      const d = await res.json();
      const tag = String(d.tag_name || "").replace(/^v/i, "");
      if (tag && tag !== APP_VERSION) {
        showToast(tf("updateAvailable", { v0: tag }));
        if (d.html_url) void Linking.openURL(d.html_url);
      } else {
        showToast(t("updateLatest"));
      }
    } catch {
      showToast(t("updateCheckFailed"));
    } finally {
      setChecking(false);
    }
  };
  return (
    <View>
      <View style={styles.aboutCard}>
        <View style={styles.aboutMark}>
          <Feather name="play" size={26} color={C.onPurple} />
        </View>
        <Text style={styles.aboutName}>
          Luna <Text style={{ color: C.blue }}>TV</Text>
        </Text>
        <Text style={styles.aboutDesc}>{t("appDesc")}</Text>
      </View>
      <View style={styles.card}>
        <View style={styles.infoRow}>
          <Text style={styles.infoLabel}>{t("version")}</Text>
          <Text style={styles.infoValue}>Luna {APP_VERSION}</Text>
        </View>
        <View style={styles.infoRow}>
          <Text style={styles.infoLabel}>{t("author")}</Text>
          <Text style={styles.infoValue}>Lu</Text>
        </View>
        <MenuRow icon="external-link" label={t("githubRepo")} badge="aimlueexi/luna-app" logPress={false} onPress={() => { logFeedback("操作 关于与隐私 设置 GitHub 打开点击: aimlueexi/luna-app"); void Linking.openURL("https://github.com/aimlueexi/luna-app"); }} />
        <MenuRow icon="refresh-cw" label={checking ? t("checkingUpdate") : t("checkUpdate")} logPress={false} onPress={() => void checkForUpdate()} />
        <MenuRow icon="book-open" label={t("privacyServiceTitle")} logPress={false} onPress={() => { logFeedback("操作 关于与隐私 设置 隐私服务说明 打开查看"); setShowPolicy(true); }} />
      </View>
      <Sheet visible={showPolicy} title={t("privacyServiceTitle")} closeLabel={t("close")} onClose={() => setShowPolicy(false)}>
        <Text style={styles.policyText}>{t("disclaimerP1")}</Text>
        <Text style={styles.policyText}>{t("disclaimerP2")}</Text>
        <Text style={styles.policyText}>{t("disclaimerP3")}</Text>
      </Sheet>
    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
  flex: { flex: 1 },
  subpageLayer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.bg, zIndex: 30 },
  subpageHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, paddingBottom: 4 },
  backBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  backText: { color: C.text, fontSize: 20 },
  addText: { color: C.text, fontSize: 20 },
  subpageTitle: { color: C.text, fontSize: 17, fontWeight: "700" },
  subpageContent: { paddingHorizontal: 16, paddingBottom: 24 },
  profileContent: { paddingHorizontal: 16, paddingBottom: 24 },
  profileTitle: { color: C.text, fontSize: 20, fontWeight: "700", marginTop: 8, marginBottom: 12 },
  profileHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  bellBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  bellText: { fontSize: 17 },
  overviewCard: { backgroundColor: C.surface, borderRadius: 14, padding: 16 },
  overviewBadge: { color: C.accentText, fontSize: 13 },
  overviewTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginTop: 4 },
  overviewChips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  overviewChip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  overviewChipText: { color: C.text2, fontSize: 13 },
  profileSection: { color: C.muted, fontSize: 13, marginTop: 18, marginBottom: 8 },
  menuCard: { backgroundColor: C.surface, borderRadius: 14, overflow: "hidden" },
  menuRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, minHeight: 52, gap: 10 },
  menuIconTile: { width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  menuLabel: { color: C.text, fontSize: 15, flex: 1 },
  menuBadge: { color: C.muted, fontSize: 13 },
  menuArrow: { color: C.muted, fontSize: 17 },
  card: { backgroundColor: C.surface, borderRadius: 14, overflow: "hidden", marginBottom: 4 },
  cardPad: { padding: 14 },
  settingRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 12, minHeight: 52, gap: 10 },
  settingRowDisabled: { opacity: 0.55 },
  settingRowMain: { flex: 1 },
  settingRowLabel: { color: C.text, fontSize: 15 },
  settingRowDesc: { color: C.muted, fontSize: 13, marginTop: 3, lineHeight: 17 },
  labelGap: { marginTop: 14 },
  subpageSection: { color: C.muted, fontSize: 13, marginTop: 16, marginBottom: 8 },
  radioRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, minHeight: 52 },
  radioLabel: { color: C.text, fontSize: 15 },
  radioCheck: { color: C.purpleBright, fontSize: 15, fontWeight: "700" },
  fieldRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  textInput: { flex: 1, backgroundColor: C.surface2, borderRadius: 14, color: C.text, fontSize: 14, paddingHorizontal: 12, paddingVertical: 10, minHeight: 44 },
  textInputFull: { backgroundColor: C.surface2, borderRadius: 14, color: C.text, fontSize: 14, paddingHorizontal: 12, paddingVertical: 10, marginTop: 10, minHeight: 44 },
  fieldBtn: { backgroundColor: C.purple, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 11, minHeight: 44, justifyContent: "center" },
  fieldBtnText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  recentList: { marginTop: 12 },
  recentTitle: { color: C.muted, fontSize: 13, marginBottom: 6, marginTop: 10 },
  recentItem: { paddingVertical: 8 },
  recentItemText: { color: C.text2, fontSize: 13 },
  segRow: { flexDirection: "row", gap: 8, marginTop: 12 },
  segBtn: { flex: 1, backgroundColor: C.surface2, borderRadius: 999, paddingVertical: 9, alignItems: "center" },
  segBtnOn: { backgroundColor: C.selected },
  segBtnText: { color: C.text2, fontSize: 13 },
  segBtnTextOn: { color: C.selectedText },
  tagWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tagChip: { flexDirection: "row", alignItems: "center", backgroundColor: C.surface2, borderRadius: 999, paddingLeft: 10, paddingRight: 4, paddingVertical: 4, maxWidth: "88%" },
  tagChipText: { color: C.text2, fontSize: 13, flexShrink: 1 },
  tagDel: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  tagDelText: { color: C.muted, fontSize: 11 },
  qosStats: { paddingHorizontal: 14, paddingBottom: 12 },
  qosLine: { color: C.text2, fontSize: 13, marginTop: 4 },
  qosReset: { alignSelf: "flex-start", marginTop: 10, backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  qosResetText: { color: C.purpleBright, fontSize: 13 },
  primaryBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 20, paddingVertical: 12, marginTop: 16, minHeight: 44, justifyContent: "center", alignItems: "center" },
  primaryBtnText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  sheetNote: { color: C.muted, fontSize: 13, marginTop: 10 },
  aboutCard: { alignItems: "center", paddingVertical: 20 },
  aboutMark: { width: 64, height: 64, borderRadius: 32, backgroundColor: C.purple, alignItems: "center", justifyContent: "center" },
  aboutMarkText: { color: C.onPurple, fontSize: 26 },
  aboutName: { color: C.text, fontSize: 20, fontWeight: "700", marginTop: 12 },
  aboutDesc: { color: C.muted, fontSize: 13, textAlign: "center", marginTop: 8, paddingHorizontal: 24, lineHeight: 19 },
  infoRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, minHeight: 52 },
  infoLabel: { color: C.text, fontSize: 15 },
  infoValue: { color: C.muted, fontSize: 13 },
  policyText: { color: C.text2, fontSize: 13, lineHeight: 20, marginBottom: 10 },
});
