// 数据与配置（移植自 luna-prototype 批次 4）：
// 导入三路（选文件自动导入 / URL / 粘贴）兼容 Luna v2 / TVBox / 外部配置三种格式；
// accessPasswordHash/Salt 绝不导入。导出 v2 JSON 用系统分享。分类清除与恢复出厂走校验门。

import { useMemo, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Pressable, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import {
  canBeDefaultSource,
  ensureDefaultSource,
  extractTvboxSources,
  extractVideoSources,
  fetchWithTimeout,
  isHttpsApi,
  isHttpApi,
  resolveWatchlistItems,
  mapImportedVideo,
  normalizeQuality,
  normalizeUrlKey,
  isHttpUrl,
  parseImportJson,
  sanitizeSearchHistory,
  identityTitleKey,
  type VideoItem,
  type VideoSource,
} from "./data";
import { pickTextFile } from "./files";
import { logFeedback, resetFeedbackState } from "./feedbackLog";
import { Sheet } from "./Sheet";
import type { AppCtx } from "./ctx";
import type { ThemeTokens } from "./theme";
import { sanitizeWatchlistEntries } from "./storage";


const newId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// 追剧 id 归一：与 importedVideoId/item.id 方案一致（数字 id → cms-*，已带前缀的原样保留），
// 避免 Luna 导出（live.favorites 里存 myWatchlist ids）再导入时前缀重复或与 pool 条目 id 不对
const normWatchId = (raw: any): string => {
  if (typeof raw !== "string") return "";
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith("cms-") || s.startsWith("imported-") || s.startsWith("douban-")) return s;
  return /^\d+$/.test(s) ? `cms-${s}` : s;
};

// 导入默认源口径（CR-20261219 v2，ensureDefaultSource 在 data.ts）：
// 已有有效默认（启用 https 非成人非测试）不被导入 isDefault 覆盖，导入源
// 降为非默认保留；无有效默认才采纳导入的 https 默认（http/成人/停用/测试
// 不采纳），仍无有效默认时补首个可为默认的 https 源。代理一律不导入（见下）。

// ---- 导出 v2 ----

export function buildExportJson(ctx: AppCtx) {
  // favorites 写追剧全量条目（导入影片 + 历史中能找到的追剧），不再只写导入部分，
  // 避免再导入时追剧只剩字符串 ID、清单不渲染。找不到条目的 ID 仍在 live.favorites 保留。
  const favById = new Map<string, any>();
  ctx.importedItems.forEach((x: any) => favById.set(x.id, x));
  ctx.watchHistory.forEach((x: any) => {
    if (ctx.myWatchlist.includes(x.id) && !favById.has(x.id)) favById.set(x.id, x);
  });
  const entryById = new Map((ctx.watchlistEntries || []).map((e) => [e.id, e]));
  const watchlistEntries = ctx.myWatchlist.map((id) => entryById.get(id) || { id, snapshotEpisodes: 0, addedAt: 0 });
  // favorites 条目带快照/原源；找不到条目的 id 只保留在
  // live.favorites/watchlistEntries，不写空标题 favorites
  // （整改轮3：空标题条目再导入会生成无名收藏污染清单）
  watchlistEntries.forEach((e) => {
    const item = favById.get(e.id);
    if (item) favById.set(e.id, { ...item, snapshotEpisodes: e.snapshotEpisodes, addedAt: e.addedAt, sourceApi: e.sourceApi, lastKnownEpisodes: e.lastKnownEpisodes, lastHasUpdate: e.lastHasUpdate });
  });
  return {
    version: 2,
    watchlistEntries,
    // 视频源放顶层 sources，live.sources 写真正的直播源（旧版误写视频源，直播源导不出去）
    sources: ctx.videoSources,
    favorites: [...favById.values()],
    history: ctx.watchHistory,
    searchHistory: ctx.searchHistory,
    tvboxSubscriptions: ctx.tvboxSubs,
    live: {
      sources: ctx.liveSources,
      favorites: ctx.myWatchlist,
      watchlistEntries,
      recent: ctx.watchHistory.map((x) => x.id),
      liveFavorites: ctx.liveFavorites,
      liveRecent: ctx.liveRecent,
    },
    exportedAt: new Date().toISOString(),
    settings: {
      themeMode: ctx.themeMode,
      appLocale: ctx.langSetting,
      autoPlayNext: ctx.autoPlay,
      loopPlayback: ctx.loopSingle,
      autoSkipSegments: ctx.autoSkip,
      subtitleEnabled: ctx.subtitlesOn,
      quality: ctx.quality,
      playbackSpeed: ctx.speed,
      defaultSubtitleUrl: ctx.subtitleUrl,
      recentSubtitleUrls: ctx.recentSubtitleUrls,
      adultFilterEnabled: ctx.adultFilter,
      hideAdultSource: ctx.hideAdultSource,
      doubanHotEnabled: ctx.recommendOn,
      doubanHotEndpoint: ctx.doubanEndpoint,
      doubanDisplayType: ctx.doubanDisplayType,
      doubanMovieTags: ctx.doubanMovieTags,
      doubanTvTags: ctx.doubanTvTags,
      adFilterEnabled: ctx.adFilter,
      adRules: ctx.filterRules,
      proxyBaseUrl: ctx.networkProxy.general,
      hlsProxyBaseUrl: ctx.networkProxy.hls,
      proxyAuthEnabled: ctx.networkProxy.auth,
      qosEnabled: ctx.qosEnabled,
    },
  };
}

// ---- 导入兼容（Luna v2 / TVBox / 外部配置）----

export type ImportResult = { ok: boolean; video: number; live: number; fav: number; hist: number; rejectedHttp: number };

export function applyImportedConfig(ctx: AppCtx, parsed: any): ImportResult {
  const counts = { video: 0, live: 0, fav: 0, hist: 0, rejectedHttp: 0 };
  const isLuna = typeof parsed?.version === "number";
  const hasTopSources = Array.isArray(parsed?.sources);
  const st = parsed?.settings;
  if ((isLuna || hasTopSources) && st && typeof st === "object") {
    const theme = st.themeMode ?? st.appThemeMode;
    if (theme === "system" || theme === "light" || theme === "dark") ctx.setThemeMode(theme);
    const locale = st.appLocale ?? st.language;
    if (typeof locale === "string") {
      // system 保留跟随系统（对齐参考版，不落成简体）
      if (locale === "system") ctx.setLangSetting("system");
      else if (locale === "zh-CN" || locale === "zh" || locale === "zh-Hans") ctx.setLangSetting("zh-CN");
      else if (locale === "zh-TW" || locale === "zh-Hant") ctx.setLangSetting("zh-TW");
      else if (locale === "en" || locale === "en-US") ctx.setLangSetting("en");
    }
    if (typeof st.autoPlayNext === "boolean") ctx.setAutoPlay(st.autoPlayNext);
    if (typeof st.loopPlayback === "boolean") ctx.setLoopSingle(st.loopPlayback);
    if (typeof st.autoSkipSegments === "boolean") ctx.setAutoSkip(st.autoSkipSegments);
    if (typeof st.subtitleEnabled === "boolean") ctx.setSubtitlesOn(st.subtitleEnabled);
    if (typeof st.quality === "string" && st.quality) ctx.setQuality(normalizeQuality(st.quality));
    if (typeof st.playbackSpeed === "number" && st.playbackSpeed > 0) ctx.setSpeed(st.playbackSpeed);
    if (typeof st.defaultSubtitleUrl === "string" && st.defaultSubtitleUrl) ctx.setSubtitleUrl(st.defaultSubtitleUrl);
    if (Array.isArray(st.recentSubtitleUrls) && st.recentSubtitleUrls.length > 0) {
      ctx.setRecentSubtitleUrls(st.recentSubtitleUrls.filter((x: any) => typeof x === "string").slice(0, 8));
    }
    if (typeof st.doubanHotEndpoint === "string" && st.doubanHotEndpoint) ctx.setDoubanEndpoint(st.doubanHotEndpoint);
    if (st.doubanDisplayType === "movie" || st.doubanDisplayType === "tv") ctx.setDoubanDisplayType(st.doubanDisplayType);
    const mergeTags = (cur: string[], inc: any) => [...new Set([...cur, ...(Array.isArray(inc) ? inc.filter((x: any) => typeof x === "string").map((x: string) => x.trim()).filter(Boolean) : [])])];
    if (Array.isArray(st.doubanMovieTags)) ctx.setDoubanMovieTags(mergeTags(ctx.doubanMovieTags, st.doubanMovieTags));
    if (Array.isArray(st.doubanTvTags)) ctx.setDoubanTvTags(mergeTags(ctx.doubanTvTags, st.doubanTvTags));
    if (typeof st.adultFilterEnabled === "boolean") ctx.setAdultFilter(st.adultFilterEnabled);
    if (typeof st.hideAdultSource === "boolean") ctx.setHideAdultSource(st.hideAdultSource);
    else if (typeof st.hideBuiltInAdultSources === "boolean") ctx.setHideAdultSource(st.hideBuiltInAdultSources);
    if (typeof st.doubanHotEnabled === "boolean") ctx.setRecommendOn(st.doubanHotEnabled);
    if (typeof st.adFilterEnabled === "boolean") ctx.setAdFilter(st.adFilterEnabled);
    else if (typeof st.hlsAdFilterEnabled === "boolean") ctx.setAdFilter(st.hlsAdFilterEnabled);
    if (Array.isArray(st.adRules)) {
      const rules = st.adRules
        .map((r: any) => {
          if (typeof r === "string") return r ? { content: r, type: "域名", enabled: true } : null;
          if (r && typeof r.content === "string" && r.content) return { content: r.content, type: typeof r.type === "string" && r.type ? r.type : "域名", enabled: r.enabled !== false };
          return null;
        })
        .filter((r: any): r is { content: string; type: string; enabled: boolean } => r !== null);
      if (rules.length > 0) ctx.setFilterRules(rules);
    }
    if (Array.isArray(st.adFilters)) {
      const rules: { content: string; type: string; enabled: boolean }[] = [];
      st.adFilters.forEach((f: any) => {
        if (!f || typeof f !== "object") return;
        const pattern = f.pattern ?? f.value ?? f.content;
        if (typeof pattern !== "string" || !pattern) return;
        const type = f.type === "urlPattern" ? "URL 规则" : f.type === "keyword" ? "关键词" : "域名";
        rules.push({ content: pattern, type, enabled: f.enabled !== false });
      });
      if (rules.length > 0) ctx.setFilterRules(rules);
    }
    // 导入代理策略：原生端直连不需要代理，导入文件里的 proxyBaseUrl/hlsProxyBaseUrl/
    // proxyAuthEnabled 一律忽略（浏览器版配置常带 mutse 通用代理，带入会让全部请求绕代理变慢）。
    // 用户确需代理时在「网络与代理」手动填写。
    if (typeof st.qosEnabled === "boolean") ctx.setQosEnabled(st.qosEnabled);
    // accessPasswordHash / accessPasswordSalt 与本机哈希算法不兼容，绝不导入
  }

  // 搜索历史合并：同词取 searchedAt 新者
  if (Array.isArray(parsed?.searchHistory)) {
    const map = new Map<string, { keyword: string; searchedAt: number }>();
    [...ctx.searchHistory, ...parsed.searchHistory].forEach((x: any) => {
      if (x && typeof x.keyword === "string" && x.keyword) {
        const at = typeof x.searchedAt === "number" ? x.searchedAt : 0;
        const k = identityTitleKey(x.keyword);
        const old = map.get(k);
        if (!old || at > old.searchedAt) map.set(k, { keyword: x.keyword.trim(), searchedAt: at });
      }
    });
    ctx.setSearchHistory(sanitizeSearchHistory([...map.values()].sort((a, b) => b.searchedAt - a.searchedAt)));
  }

  // TVBox 订阅记录合并（按 URL）
  if (Array.isArray(parsed?.tvboxSubscriptions)) {
    const known = new Set(ctx.tvboxSubs.map((s) => normalizeUrlKey(s.url)));
    const merged = [...ctx.tvboxSubs];
    parsed.tvboxSubscriptions.forEach((s: any) => {
      if (s && isHttpUrl(s.url) && !known.has(normalizeUrlKey(s.url))) {
        known.add(normalizeUrlKey(s.url));
        merged.push({ id: typeof s.id === "string" ? s.id : `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, url: s.url, name: typeof s.name === "string" && s.name ? s.name : s.url, addedAt: typeof s.addedAt === "string" ? s.addedAt : new Date().toISOString() });
      }
    });
    ctx.setTvboxSubs(merged);
  }

  // 视频源/直播源合并累加器：多段合并（Luna/外部配置段 + TVBox 段）共用同一数组，最后统一落盘，
  // 避免后一段用旧 state 重建数组覆盖前一段的结果
  // 条目克隆：合并/默认归一只改副本，不原地改 ctx 现有源对象
  const mergedVideo: VideoSource[] = ctx.videoSources.map((s) => ({ ...s }));
  const knownVideo = new Set(ctx.videoSources.map((s) => normalizeUrlKey(s.api)));
  let videoChanged = false;
  // 导入默认保护：以导入前现有有效默认为准；导入带 isDefault 只在无有效
  // 现有默认且导入源可为默认时采纳（首个采纳者胜），其余降为非默认保留。
  const hadValidDefault = mergedVideo.some((s) => s.isDefault && canBeDefaultSource(s));
  let importedClaimedDefault = false;
  const rejectedHttpKeys = new Set<string>();
  // 抑制仅当无任何显式视频容器（live.sources 被 extract 当视频源扫描时）；
  // 有显式容器时同址 http 是真视频源，照常计拒绝（终审 Low）
  const hasExplicitVideoContainer = ["videoSources", "sources", "sites", "list", "vodSources", "apiSources", "api_site"].some(
    (k) => parsed?.[k] && typeof parsed[k] === "object" && Object.keys(parsed[k]).length > 0,
  );
  const liveImportKeys = new Set<string>(
    (!hasExplicitVideoContainer && Array.isArray(parsed?.live?.sources) ? parsed.live.sources : [])
      .map((x: any) => (typeof x?.m3u === "string" ? x.m3u.trim() : typeof x?.url === "string" ? x.url.trim() : ""))
      .filter((u: string) => isHttpUrl(u))
      .map((u: string) => normalizeUrlKey(u)),
  );
  let adoptedImportedDefault = false;
  const addImportedVideo = (it: any) => {
    // http 视频源导入拒绝（CR-20261219-import-http-reject）：明文直连被系统
    // 拦截必成死源，逐源拒绝计数、不落账不设默认；存量 http 源不删。
    if (isHttpApi(it.api)) {
      // live.sources 条目双重解释：同址已作直播源导入的不计视频拒绝（L4）
      if (liveImportKeys.has(normalizeUrlKey(it.api))) return;
      // 同一源经 extract 段与 TVBox 段重复进入只计一次（按 api 去重）
      const rk = normalizeUrlKey(it.api);
      if (!rejectedHttpKeys.has(rk)) {
        rejectedHttpKeys.add(rk);
        counts.rejectedHttp += 1;
      }
      return;
    }
    const existing = mergedVideo.find((s) => normalizeUrlKey(s.api) === normalizeUrlKey(it.api));
    if (existing) {
      if (it.isDefault) {
        importedClaimedDefault = true;
        // 重复源带默认标记：无有效现有默认时采纳到已有同址源上
        if (!hadValidDefault && !adoptedImportedDefault && canBeDefaultSource(existing)) {
          mergedVideo.forEach((m) => (m.isDefault = false));
          existing.isDefault = true;
          adoptedImportedDefault = true;
          videoChanged = true;
        }
      }
      return;
    }
    knownVideo.add(normalizeUrlKey(it.api));
    const candidate: VideoSource = { id: newId("video"), name: it.name, api: it.api, enabled: it.enabled, isDefault: false, isAdult: it.isAdult, detailUrl: it.detailUrl };
    if (it.isDefault) {
      importedClaimedDefault = true;
      if (!hadValidDefault && !adoptedImportedDefault && canBeDefaultSource(candidate)) {
        mergedVideo.forEach((m) => (m.isDefault = false));
        candidate.isDefault = true;
        adoptedImportedDefault = true;
      }
    }
    mergedVideo.push(candidate);
    videoChanged = true;
    counts.video += 1;
  };
  // 收尾归一：导入带默认标记或存量 http 默认时清无效 flag 并补 https 默认；
  // 无关导入不静默改既有成人/测试等手动默认（normalizeInvalid=false）
  const finalizeVideoDefault = () => {
    const normalizeInvalid = importedClaimedDefault || mergedVideo.some((s) => s.isDefault && !isHttpsApi(s.api));
    if (ensureDefaultSource(mergedVideo, normalizeInvalid)) videoChanged = true;
  };
  const mergedLive = [...ctx.liveSources];
  const knownLive = new Set(ctx.liveSources.map((s) => normalizeUrlKey(s.m3u)));
  let liveChanged = false;

  // 视频源合并（按 api 去重；默认口径见 addImportedVideo，不静默改现有默认）
  const found = extractVideoSources(parsed);
  if (found.length > 0) found.forEach(addImportedVideo);

  // live.sources 里的直播源（外部配置与 Luna 新导出同形：带 m3u/url 的项；旧 Luna 导出
  // 把视频源误写在这里，那些项没有 m3u/url，会被自然跳过，视频源由 extractVideoSources 收）
  if (Array.isArray(parsed?.live?.sources)) {
    parsed.live.sources.forEach((s: any) => {
      const m3u = typeof s?.m3u === "string" ? s.m3u.trim() : typeof s?.url === "string" ? s.url.trim() : "";
      if (!isHttpUrl(m3u) || knownLive.has(normalizeUrlKey(m3u))) return;
      knownLive.add(normalizeUrlKey(m3u));
      mergedLive.push({ id: newId("live"), name: typeof s.name === "string" && s.name ? s.name : ctx.t("unnamedLiveSource"), m3u, epg: isHttpUrl(s.epg) ? s.epg.trim() : "", enabled: s.enabled !== false });
      liveChanged = true;
      counts.live += 1;
    });
  }

  // 字符串追剧 ID 收集（live.favorites 字符串列表 + 顶层 favorites 里的字符串），
  // 稍后与现有追剧合并，并为缺条目的 ID 补解析影片信息（见下方 resolveStringFavorites）
  const stringFavIds: string[] = [];
  // live.favorites：字符串 ID 列表 → 追剧 ID；对象列表 → 直播收藏
  const mapLiveChan = (x: any) => ({ name: typeof x?.name === "string" && x.name ? x.name : ctx.t("unnamedLiveSource"), m3u: typeof x?.m3u === "string" && x.m3u ? x.m3u.trim() : typeof x?.url === "string" ? x.url.trim() : "", logo: typeof x?.logo === "string" ? x.logo : "", group: typeof x?.group === "string" ? x.group : "" });
  const mergeLiveChans = (cur: any[], inc: any[], cap: number) => {
    const seen = new Set<string>(); const out: any[] = [];
    [...inc, ...cur].forEach((x: any) => { const c = mapLiveChan(x); const k = normalizeUrlKey(c.m3u); if (!isHttpUrl(c.m3u) || seen.has(k)) return; seen.add(k); out.push(c); });
    return out.slice(0, cap);
  };
  if (Array.isArray(parsed?.live?.favorites) && parsed.live.favorites.length > 0) {
    const favs = parsed.live.favorites;
    favs.forEach((x: any) => { if (typeof x === "string") { const id = normWatchId(x); if (id) stringFavIds.push(id); } });
    const chans = favs.filter((x: any) => x && typeof x === "object");
    if (chans.length > 0) ctx.setLiveFavorites(mergeLiveChans(ctx.liveFavorites, chans, 50));
  }
  if (Array.isArray(parsed?.live?.recent) && parsed.live.recent.length > 0) {
    const chans = parsed.live.recent.filter((x: any) => x && typeof x === "object");
    if (chans.length > 0) ctx.setLiveRecent(mergeLiveChans(ctx.liveRecent, chans, 14));
  }
  if (Array.isArray(parsed?.live?.liveFavorites) && parsed.live.liveFavorites.length > 0) ctx.setLiveFavorites(mergeLiveChans(ctx.liveFavorites, parsed.live.liveFavorites, 50));
  if (Array.isArray(parsed?.live?.liveRecent) && parsed.live.liveRecent.length > 0) ctx.setLiveRecent(mergeLiveChans(ctx.liveRecent, parsed.live.liveRecent, 14));

  // 顶层 favorites（影片对象）→ 导入影片库 + 追剧 ID（逐项过滤，混合数组不整批忽略；追剧追加不前插，对齐参考版）
  if (Array.isArray(parsed?.favorites) && parsed.favorites.length > 0) {
    parsed.favorites.forEach((x: any) => {
      if (typeof x === "string") {
        const id = normWatchId(x);
        if (id) stringFavIds.push(id);
      }
    });
    const mapped: VideoItem[] = parsed.favorites
      .filter((x: any) => x && typeof x === "object" && typeof x.title === "string")
      .map((v: any) => mapImportedVideo(v))
      .filter((v: VideoItem | null): v is VideoItem => v !== null);
    if (mapped.length > 0) {
      const byId = new Map(ctx.importedItems.map((x) => [x.id, x]));
      mapped.forEach((v) => byId.set(v.id, v));
      ctx.setImportedItems([...byId.values()].slice(-200));
      const ids = [...new Set(mapped.map((v) => v.id))].filter((id) => !ctx.myWatchlist.includes(id) && !stringFavIds.includes(id));
      if (ids.length > 0) {
        ctx.setMyWatchlist((prev) => [...prev, ...ids.filter((id) => !prev.includes(id))]);
        counts.fav += ids.length;
      }
    }
  }

  // 字符串追剧合并 + 补条目：ID 并入追剧；缺影片条目的 cms-<数字> ID 用当前取数源
  // 按 ids 查详情补齐（查不到的保留 ID，角标/清单口径一致、只是不渲染）
  if (stringFavIds.length > 0) {
    const uniq = [...new Set(stringFavIds)];
    const fresh = uniq.filter((id) => !ctx.myWatchlist.includes(id));
    if (fresh.length > 0) {
      ctx.setMyWatchlist((prev) => [...prev, ...fresh.filter((id) => !prev.includes(id))]);
      counts.fav += fresh.length;
    }
    const knownIds = new Set(ctx.importedItems.map((x: any) => x.id));
    const missing = uniq.filter((id) => /^cms-\d+$/.test(id) && !knownIds.has(id));
    if (missing.length > 0) {
      void (async () => {
        // 多源依次解析（默认/常规源优先），任一命中补条目
        const resolved = await resolveWatchlistItems(missing, mergedVideo);
        if (resolved.length > 0) {
          ctx.setImportedItems((prev) => {
            const byId = new Map(prev.map((x: any) => [x.id, x]));
            resolved.forEach((v) => byId.set(v.id, v));
            return [...byId.values()].slice(-200);
          });
        }
      })();
    }
  }

  // 追剧快照/原源导入：顶层/live watchlistEntries + favorites 对象携带字段；
  // 与现有 entry 合并（现有快照非 0 不被导入 0 覆盖），新 id 同步建 entry
  {
    const rawEntries = [
      ...(Array.isArray(parsed?.watchlistEntries) ? parsed.watchlistEntries : []),
      ...(Array.isArray(parsed?.live?.watchlistEntries) ? parsed.live.watchlistEntries : []),
      ...(Array.isArray(parsed?.favorites) ? parsed.favorites.filter((x: Record<string, unknown>) => x && typeof x === "object" && (x.snapshotEpisodes !== undefined || x.sourceApi)) : []),
    ].map((x: Record<string, unknown>) => ({ ...x, id: normWatchId(typeof x?.id === "string" ? x.id : "") || x?.id }));
    const importedEntries = sanitizeWatchlistEntries(rawEntries);
    if (importedEntries.length > 0 && ctx.setWatchlistEntries) {
      const importedById = new Map(importedEntries.map((e) => [e.id, e]));
      ctx.setWatchlistEntries((prev) => {
        const byId = new Map(prev.map((e) => [e.id, e]));
        importedEntries.forEach((e) => {
          const old = byId.get(e.id);
          if (!old) byId.set(e.id, e);
          else byId.set(e.id, {
            ...e, ...old,
            snapshotEpisodes: old.snapshotEpisodes > 0 ? old.snapshotEpisodes : e.snapshotEpisodes,
            sourceApi: old.sourceApi || e.sourceApi,
            lastKnownEpisodes: old.lastKnownEpisodes ?? e.lastKnownEpisodes,
            lastHasUpdate: old.lastHasUpdate ?? e.lastHasUpdate,
          });
        });
        void importedById;
        return [...byId.values()];
      });
      const freshIds = importedEntries.map((e) => e.id).filter((id) => !ctx.myWatchlist.includes(id) && !stringFavIds.includes(id));
      // 仅当导出同时带 favorites 清单时才补 id，纯 entry 段不擅自加追剧
      const hasFavList = Array.isArray(parsed?.live?.favorites) || Array.isArray(parsed?.favorites);
      if (hasFavList && freshIds.length > 0) {
        ctx.setMyWatchlist((prev) => [...prev, ...freshIds.filter((id) => !prev.includes(id))]);
        counts.fav += freshIds.length;
      }
    }
  }

  // 顶层 history（{video, watchedAt, lastPositionSeconds} 三层嵌套）→ 观看历史（对齐参考版：只认嵌套 video，
  // progress 归 0，timeLeft 记集数，watchedAt 更晚者胜，合并顺序不重排）
  if (Array.isArray(parsed?.history) && parsed.history.length > 0) {
    // Q3：兼容嵌套 {video,...} 与自导出扁平条目，往返不丢
    const recs = parsed.history.filter((x: any) => x && typeof x === "object" && ((x.video && typeof x.video === "object" && typeof x.video.title === "string") || typeof x.title === "string"));
    if (recs.length > 0) {
      const merged = [...ctx.watchHistory];
      const byId = new Map(merged.map((x) => [x.id, x]));
      recs.forEach((entry: any) => {
        const flat = !entry.video;
        const mapped = mapImportedVideo(flat ? entry : entry.video);
        if (!mapped) return;
        const watchedAt = typeof entry.watchedAt === "number" ? entry.watchedAt : Date.parse(entry.watchedAt);
        const rec: any = {
          ...mapped,
          progress: flat && typeof entry.progress === "number" ? Math.max(0, Math.min(100, entry.progress)) : 0,
          lastPositionSeconds: typeof entry.lastPositionSeconds === "number" ? entry.lastPositionSeconds : 0,
          currentEpisode: mapped.currentEpisode,
          timeLeft: flat && typeof entry.timeLeft === "string" && entry.timeLeft ? entry.timeLeft : ctx.tf("epTitle", { v0: mapped.currentEpisode || 1 }),
          ...(flat ? {
            id: typeof entry.id === "string" && /^(cms-|douban-|imported-)/.test(entry.id) ? entry.id : mapped.id,
            category: typeof entry.category === "string" && entry.category ? entry.category : mapped.category,
            currentUpdate: typeof entry.currentUpdate === "string" ? entry.currentUpdate : mapped.currentUpdate,
            episodes: typeof entry.episodes === "number" && entry.episodes > 0 ? entry.episodes : mapped.episodes,
            currentEpisode: typeof entry.currentEpisode === "number" && entry.currentEpisode > 0 ? entry.currentEpisode : mapped.currentEpisode,
            episodeUrls: Array.isArray(entry.episodeUrls) ? entry.episodeUrls.filter((u: any) => typeof u === "string") : mapped.episodeUrls,
            cmsId: entry.cmsId, cmsSourceApi: entry.cmsSourceApi, cmsSourceName: entry.cmsSourceName,
          } : {}),
        };
        if (!Number.isNaN(watchedAt)) rec.watchedAt = watchedAt;
        const ex = byId.get(rec.id);
        if (!ex) {
          byId.set(rec.id, rec);
          merged.push(rec);
          counts.hist += 1;
        } else if (typeof rec.watchedAt === "number" && typeof ex.watchedAt === "number" && rec.watchedAt > ex.watchedAt) {
          merged[merged.findIndex((m) => m.id === rec.id)] = rec;
          byId.set(rec.id, rec);
        }
      });
      ctx.setWatchHistory(merged);
    }
  }

  // TVBox 形状（sites/lives）：并入同一累加器，不覆盖前段合并结果；字段完整带入
  const tvbox = extractTvboxSources(parsed);
  if (tvbox.video.length > 0 || tvbox.live.length > 0) {
    tvbox.video.forEach((it: any) => addImportedVideo(it));
    tvbox.live.forEach((it) => {
      if (knownLive.has(normalizeUrlKey(it.m3u))) return;
      knownLive.add(normalizeUrlKey(it.m3u));
      mergedLive.push({ id: newId("live"), name: it.name, m3u: it.m3u, epg: it.epg, enabled: it.enabled });
      liveChanged = true;
      counts.live += 1;
    });
    finalizeVideoDefault();
    if (videoChanged) ctx.setVideoSources(mergedVideo);
    if (liveChanged) ctx.setLiveSources(mergedLive);
    return { ok: true, ...counts };
  }

  finalizeVideoDefault();
  if (videoChanged) ctx.setVideoSources(mergedVideo);
  if (liveChanged) ctx.setLiveSources(mergedLive);

  const ok =
    found.length > 0 ||
    counts.rejectedHttp > 0 ||
    counts.live > 0 ||
    Array.isArray(parsed?.searchHistory) ||
    Array.isArray(parsed?.favorites) ||
    Array.isArray(parsed?.history) ||
    !!st ||
    (isLuna && !hasTopSources);
  return { ok, ...counts };
}

// ---- 数据与配置页 ----

export function DataPage({ ctx, onFactoryReset }: { ctx: AppCtx; onFactoryReset: () => void }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, showToast, watchHistory, myWatchlist, searchHistory, requireUnlock } = ctx;
  // 兜底期/partial（任一键失败）存量未知：导入/导出/清除/恢复出厂
  // 全禁用，防覆盖或误删未水合数据（M新2：ctx.ready 在 partial 时
  // 为 true，须以 ctx.hydrated（phase===ready）为准，同 Profile）
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  // M1 禁用点击禁止静默：Pressable 不设 disabled 吞点击，禁用态由
  // accessibilityState.disabled 表达，点按 toast+日志、状态不变
  const guardHydrated = (label: string) => {
    if (hydrated) return true;
    logFeedback(`操作 数据与配置 ${label} 禁用点击不可操作：数据加载失败或未完成（partial/unknown）暂不可操作`);
    showToast(t("loadFailedRetryLater"));
    return false;
  };
  const [showImport, setShowImport] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [paste, setPaste] = useState("");
  const [url, setUrl] = useState("");
  const [clearTarget, setClearTarget] = useState<"watch" | "favorites" | "search" | null>(null);
  const [factoryOpen, setFactoryOpen] = useState(false);
  // M4 同类：异步导入（URL/选文件）回来时用最新 ctx 合并，防旧快照覆盖
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const importFromText = (rawText: string, via = "粘贴") => {
    if (!guardHydrated(t("importConfig"))) return;
    const raw = rawText.trim();
    if (!raw) {
      showToast(t("pasteJsonFirst"));
      return;
    }
    try {
      const parsed = parseImportJson(raw);
      const r = applyImportedConfig(ctxRef.current, parsed);
      if (!r.ok) {
        showToast(t("unknownConfigFormat"), "error");
        return;
      }
      logFeedback(`操作 数据与配置 导入${via}: 视频源${r.video}个 直播源${r.live}个 收藏${r.fav}个 历史${r.hist}个 拒绝http源${r.rejectedHttp}个`);
      setPaste("");
      setShowImport(false);
      // 导入计数反馈（对齐参考版）
      const favPart = r.fav > 0 ? tf("favCountSuffix", { v0: r.fav }) : "";
      const histPart = r.hist > 0 ? tf("histCountSuffix", { v0: r.hist }) : "";
      if (r.rejectedHttp > 0 && r.video === 0) {
        const extra = (r.live > 0 ? tf("liveSuffix", { v0: r.live }) : "") + favPart + histPart;
        showToast(tf("httpImportRejected", { v0: r.rejectedHttp }) + extra, "error");
      } else if (r.rejectedHttp > 0) {
        showToast(tf("importedWithHttpRejected", { v0: r.video, v1: r.rejectedHttp }) + (r.live > 0 ? tf("liveSuffix", { v0: r.live }) : "") + favPart + histPart, "error");
      } else if (r.video > 0 || r.live > 0) {
        showToast(tf("importedVideoLive", { v0: r.video, v1: (r.live > 0 ? tf("liveSuffix", { v0: r.live }) : "") + favPart + histPart }), "success");
      } else if (r.fav > 0 || r.hist > 0) {
        showToast((favPart + histPart).replace(/^ · /, ""), "success");
      } else {
        showToast(t("configImported"), "success");
      }
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }), "error");
    }
  };

  const importFromUrl = async () => {
    if (!guardHydrated(t("importFromUrl"))) return;
    const u = url.trim();
    if (!u) {
      showToast(t("enterConfigUrl"));
      return;
    }
    try {
      const res = await fetchWithTimeout(u);
      if (!res.ok) {
        showToast(t("importUrlFail"));
        return;
      }
      importFromText(await res.text(), `URL链接 ${u}`);
      setUrl("");
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("cannotReadLink") }));
    }
  };

  const pickFile = async () => {
    if (!guardHydrated(t("chooseFileImport"))) return;
    try {
      const txt = await pickTextFile();
      if (txt === null) return;
      setPaste(txt);
      importFromText(txt, "选文件");
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  const shareExport = async () => {
    if (!guardHydrated(t("saveFile"))) return;
    logFeedback("操作 数据与配置 导出 保存文件 点击");
    try {
      await Share.share({ message: JSON.stringify(buildExportJson(ctx), null, 2) });
      setShowExport(false);
    } catch {
      showToast(t("exportFailed"));
    }
  };

  const doClear = (kind: "watch" | "favorites" | "search") => {
    if (!guardHydrated(t("confirmClear"))) return;
    logFeedback(kind === "watch" ? `操作 数据与配置 清除观看记录 确认: ${ctx.watchHistory.length}条` : kind === "favorites" ? `操作 数据与配置 清除追剧 确认: ${ctx.myWatchlist.length}部` : `操作 数据与配置 清除搜索历史 确认: ${ctx.searchHistory.length}条`);
    if (kind === "watch") {
      const backup = ctx.watchHistory;
      ctx.setWatchHistory([]);
      showToast(t("watchRecordsCleared"), "info", { label: t("undoAction"), onPress: () => { logFeedback("操作 数据与配置 撤销清除观看记录 undo"); ctx.setWatchHistory((prev) => { const seen = new Set(prev.map((x: any) => x.id)); return [...backup.filter((x: any) => !seen.has(x.id)), ...prev]; }); } });
    } else if (kind === "favorites") {
      const backup = ctx.myWatchlist;
      const backupEntries = ctx.watchlistEntries || [];
      ctx.setMyWatchlist([]);
      ctx.setWatchlistEntries?.([]);
      showToast(t("watchlistCleared"), "info", { label: t("undoAction"), onPress: () => { logFeedback("操作 数据与配置 撤销清除追剧 undo"); ctx.setMyWatchlist((prev) => [...backup.filter((id) => !prev.includes(id)), ...prev]); ctx.setWatchlistEntries?.((prev) => { const seen = new Set(prev.map((e) => e.id)); return [...backupEntries.filter((e) => !seen.has(e.id)), ...prev]; }); } });
    } else {
      const backup = ctx.searchHistory;
      ctx.setSearchHistory([]);
      showToast(t("searchHistCleared"), "info", { label: t("undoAction"), onPress: () => { logFeedback("操作 数据与配置 撤销清除搜索历史 undo"); ctx.setSearchHistory((prev) => { const seen = new Set(prev.map((x) => x.keyword.trim().toLowerCase())); return sanitizeSearchHistory([...backup.filter((x) => !seen.has(x.keyword.trim().toLowerCase())), ...prev]); }); } });
    }
    setClearTarget(null);
  };

  const doFactoryReset = async () => {
    if (!guardHydrated(t("confirmFactoryReset"))) return;
    // 先清诊断日志模块状态（作废防抖旧写），再清全部 luna- 存储
    await resetFeedbackState();
    try {
      const keys = await AsyncStorage.getAllKeys();
      const lunaKeys = keys.filter((k) => k.startsWith("luna-"));
      if (lunaKeys.length > 0) await AsyncStorage.multiRemove(lunaKeys);
    } catch {
      /* 存储不可用时继续重置内存状态 */
    }
    onFactoryReset();
    setFactoryOpen(false);
    showToast(t("factoryResetDone"));
  };

  const exportJson = JSON.stringify(buildExportJson(ctx), null, 2);
  const clearLabel = clearTarget === "watch" ? t("confirmClearWatch") : clearTarget === "favorites" ? t("confirmClearWatchlist") : t("confirmClearSearchHist");

  return (
    <View>
      <Text style={styles.subpageSection}>{t("configMgmt")}</Text>
      <View style={styles.card}>
        <Pressable style={styles.menuRow} accessibilityLabel={t("importConfig")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("importConfig"))) return; logFeedback("操作 数据与配置 导入配置 打开点击"); setShowImport(true); }}>
          <Text style={styles.menuRowLabel}>{t("importConfig")}</Text>
          <Feather name="chevron-right" size={17} color={C.muted} />
        </Pressable>
        <Pressable style={styles.menuRow} accessibilityLabel={t("exportConfigBtn")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("exportConfigBtn"))) return; logFeedback("操作 数据与配置 导出配置 打开点击"); setShowExport(true); }}>
          <Text style={styles.menuRowLabel}>{t("exportConfigBtn")}</Text>
          <Feather name="chevron-right" size={17} color={C.muted} />
        </Pressable>
      </View>
      <Text style={styles.subpageSection}>{t("dataMgmt")}</Text>
      <View style={styles.card}>
        <Pressable style={styles.menuRow} accessibilityLabel={t("clearWatchRecords")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("clearWatchRecords"))) return; logFeedback("操作 数据与配置 清除观看记录 点击待确认"); requireUnlock(() => setClearTarget("watch")); }}>
          <Text style={styles.menuRowLabel}>{t("clearWatchRecords")}</Text>
          <Text style={styles.menuRowValue}>{hydrated ? tf("countRecords", { v0: watchHistory.length }) : "…"}</Text>
          <Feather name="chevron-right" size={17} color={C.muted} />
        </Pressable>
        <Pressable style={styles.menuRow} accessibilityLabel={t("clearWatchlistAction")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("clearWatchlistAction"))) return; logFeedback("操作 数据与配置 清除追剧 点击待确认"); requireUnlock(() => setClearTarget("favorites")); }}>
          <Text style={styles.menuRowLabel}>{t("clearWatchlistAction")}</Text>
          <Text style={styles.menuRowValue}>{hydrated ? tf("countTitlesBadge", { v0: myWatchlist.length }) : "…"}</Text>
          <Feather name="chevron-right" size={17} color={C.muted} />
        </Pressable>
        <Pressable style={styles.menuRow} accessibilityLabel={t("clearSearchHistory")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("clearSearchHistory"))) return; logFeedback("操作 数据与配置 清除搜索历史 点击待确认"); requireUnlock(() => setClearTarget("search")); }}>
          <Text style={styles.menuRowLabel}>{t("clearSearchHistory")}</Text>
          <Text style={styles.menuRowValue}>{hydrated ? tf("countRecords", { v0: searchHistory.length }) : "…"}</Text>
          <Feather name="chevron-right" size={17} color={C.muted} />
        </Pressable>
      </View>
      <Pressable style={styles.dangerBtn} accessibilityLabel={t("factoryReset")} accessibilityState={{ disabled: !hydrated }} onPress={() => { if (!guardHydrated(t("factoryReset"))) return; logFeedback("操作 数据与配置 恢复出厂 点击待确认"); requireUnlock(() => setFactoryOpen(true)); }}>
        <Text style={styles.dangerBtnText}>{t("factoryReset")}</Text>
      </Pressable>

      <Sheet visible={showImport} title={t("importConfig")} closeLabel={t("close")} onClose={() => setShowImport(false)}>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("chooseFileImport")} accessibilityState={{ disabled: !hydrated }} onPress={() => void pickFile()}>
                    <Text style={styles.primaryBtnText}>{t("chooseFileImport")}</Text>
        </Pressable>
        <View style={styles.fieldRow}>
          <TextInput style={styles.textInput} value={url} onChangeText={setUrl} placeholder={t("configUrl")} placeholderTextColor={C.muted} accessibilityLabel={t("configUrl")} autoCapitalize="none" autoCorrect={false} editable={hydrated} />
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

      <Sheet visible={showExport} title={t("exportConfigBtn")} closeLabel={t("close")} onClose={() => setShowExport(false)}>
        <Text style={styles.confirmText}>{t("exportJsonPreview")}</Text>
        <Text style={styles.exportPreview} selectable>
          {exportJson}
        </Text>
        <Pressable
          style={styles.primaryBtn}
          accessibilityLabel={t("copyJson")}
         
          accessibilityState={{ disabled: !hydrated }}
          onPress={() => {
            if (!guardHydrated(t("copyJson"))) return;
            logFeedback("操作 数据与配置 导出 复制JSON 点击");
            void Clipboard.setStringAsync(exportJson)
              .then(() => showToast(t("copied"), "success"))
              .catch(() => showToast(t("copyFailed"), "error"));
          }}
        >
          <Text style={styles.primaryBtnText}>{t("copyJson")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("saveFile")} accessibilityState={{ disabled: !hydrated }} onPress={() => void shareExport()}>
          <Text style={styles.ghostBtnText}>{t("saveFile")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={clearTarget !== null} title={t("clearData")} closeLabel={t("close")} onClose={() => setClearTarget(null)}>
        <Text style={styles.confirmText}>{clearLabel}</Text>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("confirmClear")} accessibilityState={{ disabled: !hydrated }} onPress={() => clearTarget && doClear(clearTarget)}>
                    <Text style={styles.primaryBtnText}>{t("confirmClear")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("cancel")} onPress={() => { logFeedback("操作 数据与配置 清除 取消"); setClearTarget(null); }}>
          <Text style={styles.ghostBtnText}>{t("cancel")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={factoryOpen} title={t("factoryReset")} closeLabel={t("close")} onClose={() => setFactoryOpen(false)}>
        <Text style={styles.confirmText}>{t("factoryResetConfirm")}</Text>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("confirmFactoryReset")} accessibilityState={{ disabled: !hydrated }} onPress={() => void doFactoryReset()}>
                    <Text style={styles.primaryBtnText}>{t("confirmFactoryReset")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("cancel")} onPress={() => { logFeedback("操作 数据与配置 恢复出厂 取消"); setFactoryOpen(false); }}>
          <Text style={styles.ghostBtnText}>{t("cancel")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}

export const DEFAULT_FILTER_RULES = [
  { content: "doubleclick", type: "域名", enabled: true },
  { content: "googlesyndication", type: "域名", enabled: true },
  { content: "adservice", type: "域名", enabled: true },
  { content: "ad-", type: "URL 规则", enabled: true },
];

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
  subpageSection: { color: C.muted, fontSize: 13, marginTop: 16, marginBottom: 8 },
  card: { backgroundColor: C.surface, borderRadius: 14, overflow: "hidden" },
  menuRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, minHeight: 52, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border },
  menuRowLabel: { color: C.text, fontSize: 15, flex: 1 },
  menuRowValue: { color: C.muted, fontSize: 13 },
  dangerBtn: { backgroundColor: C.dangerTint, borderRadius: 999, paddingVertical: 13, marginTop: 20, minHeight: 44, alignItems: "center", justifyContent: "center" },
  dangerBtnText: { color: C.red, fontSize: 14, fontWeight: "600" },
  primaryBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 20, paddingVertical: 12, marginTop: 12, minHeight: 44, justifyContent: "center", alignItems: "center" },
  primaryBtnText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  ghostBtn: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, marginTop: 10, minHeight: 44, justifyContent: "center", alignItems: "center" },
  ghostBtnText: { color: C.text2, fontSize: 14, fontWeight: "600" },
  textInput: { flex: 1, backgroundColor: C.surface2, borderRadius: 14, color: C.text, fontSize: 14, paddingHorizontal: 12, paddingVertical: 10, minHeight: 44 },
  textInputFull: { backgroundColor: C.surface2, borderRadius: 14, color: C.text, fontSize: 14, paddingHorizontal: 12, paddingVertical: 10, marginTop: 10, minHeight: 44 },
  textArea: { minHeight: 96, textAlignVertical: "top" },
  fieldRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  fieldBtn: { backgroundColor: C.purple, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 11, minHeight: 44, justifyContent: "center" },
  fieldBtnText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  confirmText: { color: C.text2, fontSize: 14, lineHeight: 20 },
  exportPreview: { color: C.muted, fontSize: 11, marginTop: 8, backgroundColor: C.surface2, borderRadius: 8, padding: 10 },
});
