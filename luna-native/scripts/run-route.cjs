#!/usr/bin/env node
// 功能地图路线跑法：解析 docs/feature-map.md（单一事实源），按路线跑 A 类 jest 用例。
// 用法: node scripts/run-route.cjs <home|category|search|detail|play|watchlist|mine|settings|all> [--list]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MAP = path.join(ROOT, 'docs', 'feature-map.md');
const TESTS = path.join(ROOT, '__tests__');
const ROUTES = { R1: 'home', R2: 'category', R3: 'search', R4: 'detail', R5: 'play', R6: 'watchlist', R7: 'mine', R8: 'settings' };

function parseMap() {
  const lines = fs.readFileSync(MAP, 'utf8').split('\n');
  const routes = [];
  let cur = null;
  for (const line of lines) {
    const h = line.match(/^## (R\d) (.+)$/);
    if (h && ROUTES[h[1]]) { cur = { id: h[1], name: ROUTES[h[1]], title: h[2], points: [] }; routes.push(cur); continue; }
    if (/^## /.test(line)) { cur = null; continue; }
    if (!cur) continue;
    const row = line.match(/^\| ([\d.]+) \| (.+?) \| ([A-C+]+) \| (.+?) \|$/);
    if (row) cur.points.push({ no: row[1], desc: row[2], kind: row[3], evidence: row[4] });
  }
  return routes;
}

function expandEvidence(evidence) {
  const files = [];
  const all = fs.readdirSync(TESTS);
  for (const m of evidence.matchAll(/[\w*-]+\.test\.tsx?/g)) {
    const pat = m[0];
    if (pat.includes('*')) {
      const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
      files.push(...all.filter(f => re.test(f)));
    } else if (all.includes(pat)) files.push(pat);
    else console.error(`警告: 地图引用不存在的用例 ${pat}`);
  }
  return [...new Set(files)];
}

const arg = process.argv[2];
const listOnly = process.argv.includes('--list');
const routes = parseMap();
const names = routes.map(r => r.name);
if (!arg || (arg !== 'all' && !names.includes(arg))) {
  console.error(`用法: node scripts/run-route.cjs <${[...names, 'all'].join('|')}> [--list]`);
  process.exit(2);
}
const selected = arg === 'all' ? routes : routes.filter(r => r.name === arg);
let exitCode = 0;

for (const r of selected) {
  console.log(`\n=== ${r.id} ${r.name} ${r.title} ===`);
  const aFiles = new Set();
  for (const p of r.points) {
    if (p.kind.includes('A')) expandEvidence(p.evidence).forEach(f => aFiles.add(f));
  }
  let result = '未跑';
  if (listOnly) result = `干跑 ${aFiles.size} 文件`;
  else if (aFiles.size) {
    const res = spawnSync('npx', ['jest', ...[...aFiles].map(f => `__tests__/${f}`)], { cwd: ROOT, stdio: 'inherit' });
    result = res.status === 0 ? '通过' : '失败';
    if (res.status !== 0) exitCode = res.status || 1;
  }
  console.log(`| 路线 | 检查点 | 跑法 | 结果 |`);
  for (const p of r.points) {
    const res = p.kind.includes('A') ? result + (p.kind.includes('C') ? '（C未验证）' : '') : '未验证';
    console.log(`| ${r.name} | ${p.no} ${p.desc} | ${p.kind} | ${res} |`);
  }
}
process.exit(exitCode);
