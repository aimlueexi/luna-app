import { describe, expect, it } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
const root = path.join(__dirname, "..");
const appJson = JSON.parse(fs.readFileSync(path.join(root, "app.json"), "utf8"));

// #50 日志 IllegalStateException: setPictureInPictureParams 当前 Activity 不支持 PiP。
// 根因：Player 以 isPictureInPictureSupported()（设备能力）开 allowsPictureInPicture，
// 但 expo-video 插件未传 supportsPictureInPicture，AndroidManifest 无声明，两边不一致。
describe("PiP 配置对齐（#50）", () => {
  it("expo-video 插件声明 supportsPictureInPicture=true，生成 manifest 声明", () => {
    const plugins = appJson.expo.plugins || [];
    const video = plugins.find((p: unknown) => p === "expo-video" || (Array.isArray(p) && p[0] === "expo-video"));
    expect(Array.isArray(video)).toBe(true);
    expect(video[1]?.supportsPictureInPicture).toBe(true);
  });
});
