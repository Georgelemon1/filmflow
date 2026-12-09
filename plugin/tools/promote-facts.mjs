// 把「事实层」提升成第 1 道工序（替换「设计故事」），其余设定节点留在它下游。
//
// 用户 2026-10-22：
//   「事实层是成品，因为里面包括一个故事本身的所有信息，所以什么人物、认知层、世界观等等等等，
//     全都在它的下游，就是说事实层应该把"设计故事"这四个字位置替换掉。」
//
// 做法（每部片）：
//   1. 找到第 1 道工序里 title 以「事实层」开头的子节点
//   2. 把它的 md/files/out/doctrine/kind 搬到工序自己身上，title 也换成它的
//   3. 从 children 里摘掉它；把原本依赖它的节点改依赖工序本身（k1）
//   4. 重算编号（工序 1..N，子节点 1.1 / 1.2 …）；key 一律不动
//
// 用法：
//   node tools/promote-facts.mjs --root "E:\filmflow\测试2" --dry
//   node tools/promote-facts.mjs --root "E:\filmflow\测试2"

import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const getArg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : '';
};
const root = getArg('--root');
const dry = argv.includes('--dry');
if (!root) {
  console.error('用法：node tools/promote-facts.mjs --root <片子目录> [--dry]');
  process.exit(2);
}

const declPath = join(root, '.film', 'project.json');
const decl = JSON.parse(readFileSync(declPath, 'utf8'));

const relabel = (list, prefix) => {
  list.forEach((n, i) => {
    n.no = prefix ? prefix + '.' + (i + 1) : String(i + 1);
    if (Array.isArray(n.children)) relabel(n.children, n.no);
  });
};

const stage = (decl.stages || [])[0];
if (!stage) {
  console.error('这部片没有工序');
  process.exit(1);
}
const kids = Array.isArray(stage.children) ? stage.children : [];
const facts = kids.find((c) => /^事实层/.test(String(c.title || '')));
if (!facts) {
  console.log('第 1 道工序里没有「事实层」子节点，跳过：' + root);
  process.exit(0);
}
if (/^事实层/.test(String(stage.title || ''))) {
  console.log('第 1 道工序已经是「事实层」了，跳过：' + root);
  process.exit(0);
}

// ---- 搬家 ----
const before = JSON.stringify(decl);
stage.title = String(facts.title || '事实层');
stage.doctrine = facts.doctrine ?? stage.doctrine;
stage.kind = 'aggregate';
for (const k of ['md', 'files', 'out', 'checks']) {
  if (Array.isArray(facts[k]) && facts[k].length) stage[k] = facts[k];
}
// 事实层的上游是它自己的子节点（人物/世界观…），搬到工序上以后不该保留这种"自己依赖自己人"
stage.dependsOn = [];

// 从 children 摘掉它
stage.children = kids.filter((c) => c !== facts);

// 依赖重定向：原本依赖 事实层 的，改依赖工序本身
const oldKey = String(facts.key || '');
const oldNo = String(facts.no || '');
const fixDeps = (n) => {
  if (Array.isArray(n.dependsOn)) {
    n.dependsOn = n.dependsOn
      .map((d) => (String(d) === oldKey || String(d) === oldNo ? String(stage.key) : d))
      .filter((d, i, a) => a.indexOf(d) === i && String(d) !== String(n.key));
    if (!n.dependsOn.length) delete n.dependsOn;
  }
  for (const c of n.children || []) fixDeps(c);
};
fixDeps(stage);
for (const s of decl.stages) fixDeps(s);

// 重编号
relabel(decl.stages, '');

const after = JSON.stringify(decl);
console.log('=== ' + root + ' ===');
console.log('  工序 1: ' + stage.title + '  key=' + stage.key + '  md=' + JSON.stringify(stage.md || []));
console.log('  下游: ' + stage.children.map((c) => c.no + ' ' + c.title).join(' | '));
console.log('  变化: ' + (before === after ? '无（已经是目标形态）' : '有'));

if (dry) {
  console.log('  --dry：没有写入');
  process.exit(0);
}
if (before === after) process.exit(0);

const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', 'T').slice(0, 19);
const bakDir = join(root, '.film', 'backups');
mkdirSync(bakDir, { recursive: true });
const bak = join(bakDir, stamp + '-.film__project.json');
copyFileSync(declPath, bak);
writeFileSync(declPath, JSON.stringify(decl, null, 2) + '\n', 'utf8');
console.log('  已写入；备份 ' + bak);
