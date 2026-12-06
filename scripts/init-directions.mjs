#!/usr/bin/env node
/**
 * init-directions — 把出厂方向卡铺到工作区（2026-12-02）
 *
 * 为什么要有这一步：
 *   出厂卡在扩展包里（`templates/自主方向/`），而**她能改的**是工作区那份
 *   （`{WORKSPACE_ROOT}/自主/方向/`）。不铺的话，她只能读到模板，
 *   改了也会被下次升级覆盖 —— 那不是「给她方向」，是「给她看别人的方向」。
 *
 * 幂等：**已存在的文件一律不覆盖**（她可能已经改过）。
 *   要覆盖请显式 --force（慎用，会冲掉她的修改）。
 *
 * 用法：
 *   node scripts/init-directions.mjs               # 铺到 {WORKSPACE_ROOT}/自主/方向/
 *   node scripts/init-directions.mjs --dry-run     # 只看会做什么
 *   node scripts/init-directions.mjs --force       # 连已存在的也覆盖
 *   node scripts/init-directions.mjs --prune       # 删掉「用户区有、出厂已没有」的卡（默认不做）
 *
 * 退出码：0 = 正常（含「什么都不用做」）；1 = 读不到模板源
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { WORKSPACE_ROOT } from '../lib/pack-paths.mjs';
import { directionsDir, seedDir } from '../lib/io/autonomy-directions.mjs';

/* __MAIN_GUARD__
 * 2026-12-06：原来整段逻辑写在模块顶层 ⇒ 任何 import() 都会执行副作用
 * （init-* 会真的复制文件；test/* 会跑测试并 process.exit）。
 * 现在包进 main()，只在本文件被直接运行时调用。
 */
const __isMain = (() => {
  try { if (typeof import.meta.main === 'boolean') return import.meta.main; } catch { /* ignore */ }
  try {
    const a = String(process.argv?.[1] ?? '');
    const b = decodeURIComponent(new URL(import.meta.url).pathname);
    return a ? (a === b || a.endsWith(b.split('/').pop())) : false;
  } catch { return false; }
})();

async function main() {

  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const force = args.has('--force');
  const prune = args.has('--prune');

  const SRC = seedDir();
  const DEST = directionsDir();

  if (!existsSync(SRC)) {
    console.error('❌ 找不到出厂方向卡目录：' + SRC);
    process.exit(1);
  }

  console.log('出厂卡：' + SRC);
  console.log('目标：  ' + DEST + (dryRun ? '（dry-run，不写盘）' : ''));
  console.log('');

  /** 收集源目录下的 .md（不递归，方向卡是平的）。 */
  function mdFiles(dir) {
    try {
      return readdirSync(dir)
        .filter((f) => f.endsWith('.md'))
        .filter((f) => {
          try { return statSync(join(dir, f)).isFile(); } catch { return false; }
        })
        .sort();
    } catch { return []; }
  }

  const srcFiles = mdFiles(SRC);
  if (!srcFiles.length) {
    console.error('❌ 出厂卡目录是空的：' + SRC);
    process.exit(1);
  }

  let copied = 0;
  let skipped = 0;
  let pruned = 0;

  for (const name of srcFiles) {
    const src = join(SRC, name);
    const dst = join(DEST, name);
    if (existsSync(dst) && !force) {
      skipped += 1;
      console.log('  跳过（已存在，可能是她自己改过的） ' + relative(WORKSPACE_ROOT, dst));
      continue;
    }
    console.log('  ' + (existsSync(dst) ? '覆盖' : '铺入') + ' ' + relative(WORKSPACE_ROOT, dst));
    if (!dryRun) {
      mkdirSync(DEST, { recursive: true });
      copyFileSync(src, dst);
    }
    copied += 1;
  }

  // 可选：清掉用户区里「出厂已经没有」的卡。
  // 默认**不删** —— 那些可能是她自己写的，比出厂卡更值钱。
  if (prune && existsSync(DEST)) {
    const srcSet = new Set(srcFiles);
    for (const name of mdFiles(DEST)) {
      if (srcSet.has(name)) continue;
      const p = join(DEST, name);
      console.log('  删除（出厂已无此卡） ' + relative(WORKSPACE_ROOT, p));
      if (!dryRun) {
        try { unlinkSync(p); pruned += 1; } catch { /* ignore */ }
      } else pruned += 1;
    }
  }

  console.log('');
  console.log(`铺入 ${copied} 张 / 跳过 ${skipped} 张${pruned ? ' / 清理 ' + pruned + ' 张' : ''}`);
  if (copied === 0 && skipped > 0) console.log('（全部已存在。要覆盖用 --force，但会冲掉她自己的修改）');


}

if (__isMain) { await main(); }
