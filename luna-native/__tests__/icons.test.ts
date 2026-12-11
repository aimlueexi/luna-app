import { describe, expect, it } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
const root = path.join(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
describe("图标统一守卫", () => {
  it("除底栏外只用 Feather，不混 Ionicons（底栏例外：Lu 2026-12-11 基线填充/outline 成对）", () => {
    for (const f of ["src/PosterCard.tsx", "src/Profile.tsx", "src/Player.tsx", "src/Hub.tsx", "src/Detail.tsx"]) {
      expect(read(f)).not.toContain("Ionicons");
    }
    // App.tsx 的 Ionicons 仅限底部导航 testID 约定处
    const app = read("App.tsx");
    expect(app).toContain("bottom-tab-icon-");
    expect(app.match(/<Ionicons/g)).toHaveLength(1);
    // Ionicons 字符串总次数锁定：import + 注释 + 图标名类型(glyphMap×2) + JSX = 5，防别处偷加
    expect(app.match(/Ionicons/g)).toHaveLength(5);
  });
  it("底栏分类用 compass、菜单图标语义修正", () => {
    expect(read("App.tsx")).toContain('icon: "compass"');
    const p = read("src/Profile.tsx");
    for (const ic of ['icon="sliders"', 'icon="star"', 'icon="package"', 'icon="database"', 'icon="shield"']) {
      expect(p).toContain(ic);
    }
  });
  it("播放器画中画不用 layout", () => {
    expect(read("src/Player.tsx")).not.toContain('name="layout"');
  });
});
