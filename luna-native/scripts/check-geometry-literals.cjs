// 静态守卫（L9/Shift Left）：拦几何字面量锚定回归——慢态 chip/
// 字幕/缓冲层不得写死 bottom/top 百分比锚定，须走 playerGeometry
// 实测公式。历史坏样本（2026-12-25 旧写法）自测必须被拦住。
// 用法：node scripts/check-geometry-literals.cjs [--self-test]
const fs = require("fs");
const path = require("path");

const RULES = [
  { name: "bufferingWrapPortrait 旧竖屏 pill", re: /bufferingWrapPortrait/ },
  { name: "写死 bottom 锚定底栏高(86/94/108)", re: /bottom:\s*(86|94|108)\b/ },
  { name: "top 50% + marginTop 写死偏移", re: /top:\s*["']50%["'][\s\S]{0,80}marginTop:\s*52/ },
  { name: "慢 chip 高写死 52（定版 44）", re: /slowChip:[\s\S]{0,240}minHeight:\s*52/ },
  { name: "chip 守卫旧公式（与中心无关）", re: /zoneH\s*-\s*chipBottom\s*-\s*52\s*>=\s*topbarH\s*\+\s*38/ },
];

function checkText(text) {
  return RULES.filter((r) => r.re.test(text)).map((r) => r.name);
}

if (process.argv.includes("--self-test")) {
  const badSamples = [
    "bufferingWrapPortrait: { bottom: 94 }",
    'wrap: { top: "50%", marginTop: 52 }',
    "slowChip: { position: 'absolute', minHeight: 52 }",
    "const v = zoneH - chipBottom - 52 >= topbarH + 38 + 8;",
    "subtitleWrap: { bottom: 108 }",
  ];
  let failed = 0;
  for (const sample of badSamples) {
    const hits = checkText(sample);
    if (hits.length === 0) {
      console.error(`SELF-TEST FAIL 历史坏样本未被拦: ${sample}`);
      failed += 1;
    } else {
      console.log(`SELF-TEST BLOCKED ${hits.join(",")} <- ${sample}`);
    }
  }
  if (failed > 0) process.exit(1);
  console.log("SELF-TEST PASS 全部历史坏样本被拦");
}

const root = path.join(__dirname, "..");
const files = ["App.tsx", "src/Player.tsx", "src/PlaybackFailure.tsx", "src/landscapeLayout.ts", "src/Detail.tsx"];
let bad = 0;
for (const rel of files) {
  const text = fs.readFileSync(path.join(root, rel), "utf8");
  for (const name of checkText(text)) {
    console.error(`BLOCKED ${rel}: ${name}（改走 playerGeometry 实测公式，禁止字面量锚定）`);
    bad += 1;
  }
}
if (bad > 0) process.exit(1);
console.log("PASS 几何字面量锚定守卫：现行源码干净");
