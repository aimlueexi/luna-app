// 共享 fetch mock 工厂：各 suite 只写自己的 URL 分流规则，
// 代理 URL 解包、响应对象构造、安装到 globalThis 统一在此，避免手抄重复。
import { jest } from "@jest/globals";

/** 通用代理形态 {proxy}/proxy?url=<encoded> 解包为真实目标 URL；直连原样返回 */
export function unwrapProxyUrl(url: unknown): string {
  const raw = String(url);
  return raw.includes("/proxy?url=") ? decodeURIComponent(raw.split("/proxy?url=")[1]) : raw;
}

/** JSON 响应桩（ok/status 可调，text 恒空串，与旧手抄形态一致） */
export function jsonRes(body: any, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => "" };
}

/**
 * 验可播真实流桩（CR-20261231 口径）：清单首行 #EXTM3U+子行，
 * 分片非空 TS 同步字节（0x47 0x40…）。旧 mock 只回清单+空分片
 * 会被判 segment-empty unknown、只回 404 会被判 unplayable，
 * 均非被测行为本身；需要坏流的用例仍在各自 rule 里显式回
 * 404/HTML/空体，不经此 helper。
 */
export const M3U8_PLAYLIST = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6,\nseg1.ts\n";
export const TS_SEGMENT_TEXT = "\x47\x40\x00\x10" + "\x00".repeat(184);
export function playableStreamRes(u: string) {
  if (/\.m3u8($|\?)/.test(u)) return textRes(M3U8_PLAYLIST);
  if (/\.ts($|\?)/.test(u)) return textRes(TS_SEGMENT_TEXT, 206);
  return null;
}

/** 文本响应桩（m3u8/m3u/EPG 等） */
export function textRes(text: string, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => ({}), text: async () => text };
}

/**
 * 按 URL 分流规则造 fetch mock：rule 收到解包后的 URL，
 * 可返回响应桩、抛错（模拟离线）或返回 Promise（模拟延迟）。
 */
export function makeFetchMock(rule: (u: string) => any) {
  return jest.fn(async (url: string) => rule(unwrapProxyUrl(url)));
}

/** 安装为全局 fetch 并清调用记录（beforeEach 用） */
export function installFetch(mock: ReturnType<typeof makeFetchMock>) {
  (globalThis as any).fetch = mock;
  mock.mockClear();
  return mock;
}

/** 确定性 flush：推进假定时器并排空微任务，替代固定真实 sleep 等待异步落定 */
export async function flushAsync(ms = 0) {
  const { act } = require("@testing-library/react-native");
  const { jest: j } = require("@jest/globals");
  await act(async () => {
    if (ms > 0) j.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
}
