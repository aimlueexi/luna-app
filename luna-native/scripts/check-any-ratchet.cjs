#!/usr/bin/env node
// any 棘轮（2026-12-26 lint 批）：AST 精确计数 App.tsx+src 的 any 关键字，
// 与 scripts/any-baseline.json 对比：总数与单文件数只许降不许升，新增拦截。
// 用法: node scripts/check-any-ratchet.cjs [--update]（--update 仅当总数不高于基线时下调基线）
// 替代写法提示：新代码用 unknown + 类型守卫，或写具体类型，不要新增 any。
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(__dirname, 'any-baseline.json');

function countAny(file) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let c = 0;
  (function visit(n) {
    if (n.kind === ts.SyntaxKind.AnyKeyword) c += 1;
    ts.forEachChild(n, visit);
  })(sf);
  return c;
}

function scan() {
  const found = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/.test(e.name)) found.push(rel);
    }
  })('src');
  const files = ['App.tsx', ...found].sort();
  const perFile = {};
  let total = 0;
  for (const f of files) {
    const c = countAny(f);
    if (c > 0) perFile[f] = c;
    total += c;
  }
  return { total, perFile };
}

const cur = scan();
if (process.argv.includes('--update')) {
  if (!fs.existsSync(BASELINE)) {
    console.error('BLOCKED: any-baseline.json 缺失，拒绝 --update 重建基线（防删基线洗白）。替代：从版本库恢复基线文件。');
    process.exit(1);
  }
  const old = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  if (old) {
    const raised = Object.entries(cur.perFile).filter(([f, c]) => c > (old.perFile[f] || 0));
    if (cur.total > old.total || raised.length) {
      console.error(`BLOCKED: any 高于基线（总数 ${cur.total}/${old.total}，单文件上升 ${raised.map(([f, c]) => `${f}:${c}>${old.perFile[f] || 0}`).join(', ')}），禁止上调基线。替代：unknown + 类型守卫。`);
      process.exit(1);
    }
  }
  fs.writeFileSync(BASELINE, JSON.stringify(cur, null, 2) + '\n');
  console.log(`any 基线已更新: total=${cur.total}`);
  process.exit(0);
}

if (!fs.existsSync(BASELINE)) {
  console.error('BLOCKED: any-baseline.json 缺失。替代：从版本库恢复基线文件，不要删除。');
  process.exit(1);
}
const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
const violations = [];
if (cur.total > base.total) violations.push(`总数 ${cur.total} > 基线 ${base.total}`);
for (const [f, c] of Object.entries(cur.perFile)) {
  if (c > (base.perFile[f] || 0)) violations.push(`${f}: ${c} > 基线 ${base.perFile[f] || 0}`);
}
if (violations.length) {
  console.error(`BLOCKED: 新增 any 被棘轮拦截\n${violations.join('\n')}\n替代写法：unknown + 类型守卫，或具体类型。存量 any 只许顺手减少，减少后跑 --update 下调基线。`);
  process.exit(1);
}
console.log(`PASS: any total=${cur.total}（基线 ${base.total}，只降不升）`);
