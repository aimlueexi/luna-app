import { describe, expect, it } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
const root = path.join(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
describe("图标统一守卫", () => {
  it("全 App 只用 Feather，不混 Ionicons", () => {
    for (const f of ["App.tsx", "src/PosterCard.tsx", "src/Profile.tsx", "src/Player.tsx", "src/Hub.tsx", "src/Detail.tsx"]) {
      expect(read(f)).not.toContain("Ionicons");
    }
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
