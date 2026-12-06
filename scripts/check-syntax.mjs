#!/usr/bin/env node
/**
 * check-syntax.mjs — 本包所有 .mjs 的语法自检
 *
 * 用法：node scripts/check-syntax.mjs
 * 退出码：0 = 全通过；1 = 有语法错误
 *
 * 为什么单独写一个（而不是 `node --check $(find ...)`）：
 *   · shell 展开在 Windows / 文件名含空格时会坏；
 *   · 本仓库要求「克隆下来就能自检」，不能依赖外部脚本。
 */
import { readdirSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.pnpm-store']);

/**
 * 用哪个可执行文件来跑 `--check`。
 *
 * ⚠️ 不能用 `process.execPath`：
 *   在 Android/Termux 上它是 `/apex/com.android.runtime/bin/linker64`（动态链接器），
 *   不是 node 本体 ⇒ 传 `--check` 会被当成脚本路径，报
 *   `error: expected absolute path: "--check"`。
 *   用 `process.argv0`（真实 node 路径）并兜底。
 */
const NODE_BIN = (() => {
  const a0 = String(process.argv0 || '');
  if (a0 && /node/i.test(a0)) return a0;
  const ep = String(process.execPath || '');
  if (ep && /node/i.test(ep)) return ep;
  return 'node';
})();

/** 递归收集 .mjs */
function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(join(dir, e.name), out);
    } else if (e.isFile() && e.name.endsWith('.mjs')) {
      out.push(join(dir, e.name));
    }
  }
  return out;
}

/**
 * 主流程（导出成函数，便于测试和复用）。
 *
 * ★ 2026-12-06 修（结构缺陷）：
 *   原来这段代码**直接写在模块顶层**，且末尾调 `process.exit()`。
 *   后果：任何 `import('./scripts/check-syntax.mjs')` 都会**把宿主进程直接杀掉**
 *   （实测：全量 import 扫描时，282 个模块跑到这个文件，进程当场 exit 0，
 *    后面的检测全部丢失，看起来像「只输出了一行检查结果」）。
 *   现在收进函数 + 用 main 判断保护，被 import 时零副作用。
 *
 * @returns {{ total: number, bad: Array<{file: string, msg: string}> }}
 */
export function checkSyntax() {
  const files = walk(ROOT);
  const bad = [];

  for (const f of files) {
    try {
      execFileSync(NODE_BIN, ['--check', f], { stdio: 'pipe' });
    } catch (err) {
      bad.push({ file: relative(ROOT, f), msg: String(err?.stderr ?? err?.message ?? '').slice(0, 300) });
    }
  }
  return { total: files.length, bad };
}

/**
 * 是否是「直接运行」（而不是被 import）。
 *
 * Node 24 有 `import.meta.main`；更老的版本用 argv[1] 对比。
 */
function isMain() {
  try {
    if (typeof import.meta.main === 'boolean') return import.meta.main;
  } catch { /* ignore */ }
  try {
    const entry = String(process.argv?.[1] ?? '');
    return entry ? fileURLToPath(import.meta.url) === entry : false;
  } catch { return false; }
}

// 只在**直接运行**时执行（被 import 时零副作用，不会 process.exit）
if (isMain()) {
  const { total, bad } = checkSyntax();
  console.log(`检查 ${total} 个 .mjs`);
  if (bad.length === 0) {
    console.log('✅ 语法全部通过');
    process.exit(0);
  }
  console.log(`❌ ${bad.length} 个文件有语法错误：`);
  for (const b of bad) console.log(`\n  ${b.file}\n  ${b.msg}`);
  process.exit(1);
}
