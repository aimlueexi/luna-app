import { describe, expect, it } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
const root = path.join(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const appJson = JSON.parse(read("app.json"));
const expo = appJson.expo;
const android = expo.android || {};
const adaptiveIcon = android.adaptiveIcon || {};

const ASSET_LIMIT_BYTES = 97 * 1024;
const assets = {
  icon: "./assets/luna-app-icon.png",
  foreground: "./assets/adaptive-foreground.png",
  monochrome: "./assets/adaptive-monochrome.png",
};

const readPngSize = (rel: string): { width: number; height: number } => {
  const buf = fs.readFileSync(path.join(root, rel));
  // PNG 签名 8 字节 + IHDR 长度/类型 8 字节，宽高位于偏移 16（宽）和 20（高），大端读取
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
};

describe("app 图标配置与资产", () => {
  it("expo.icon === ./assets/luna-app-icon.png", () => {
    expect(expo.icon).toBe("./assets/luna-app-icon.png");
  });

  it("android.adaptiveIcon 前景图与背景色", () => {
    expect(adaptiveIcon.foregroundImage).toBe("./assets/adaptive-foreground.png");
    expect(adaptiveIcon.backgroundColor).toBe("#0B0F2A");
  });

  it("adaptiveIcon.monochromeImage === ./assets/adaptive-monochrome.png", () => {
    expect(adaptiveIcon.monochromeImage).toBe("./assets/adaptive-monochrome.png");
  });

  it("三个图标资产均存在且各自小于 97KB", () => {
    for (const [name, rel] of Object.entries(assets)) {
      const abs = path.join(root, rel);
      expect(fs.existsSync(abs)).toBe(true);
      const size = fs.statSync(abs).size;
      expect(size).toBeLessThan(ASSET_LIMIT_BYTES);
    }
  });

  it("三个图标资产 PNG 宽高均为 640（读 IHDR：偏移 16-24 大端宽高）", () => {
    for (const [name, rel] of Object.entries(assets)) {
      const { width, height } = readPngSize(rel);
      expect({ asset: name, width, height }).toEqual({ asset: name, width: 640, height: 640 });
    }
  });

  it("android.adaptiveIcon.backgroundColor 符合 #RRGGBB 格式", () => {
    expect(adaptiveIcon.backgroundColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
  });
});
