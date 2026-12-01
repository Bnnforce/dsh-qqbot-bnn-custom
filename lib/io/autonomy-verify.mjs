/**
 * autonomy-verify — 改完之后的验证器（2026-12-01）
 *
 * 主人要求：「放开手脚，但要识别改动是否安全」。
 *
 * 所以本模块不是「检查你允不允许改」，而是「改完证明没搞坏」。
 *
 * ── 三级验证（越往后越慢，按改动范围选择）────────────────────────────────
 *
 *   quick（秒级）：语法检查 —— 改完 .mjs/.js 必跑
 *   normal（十秒级）：+ 预检（扩展装载/任务中心/人格完整性）
 *   full（分钟级）：+ 全量回归（135 个 mock）
 *
 * ── 失败即回滚 ────────────────────────────────────────────────────────────
 *   任何一级失败 ⇒ 调用方应当立刻 rollbackSnapshot()。
 *   本模块只负责「跑验证 + 给结论」，不自己回滚（回滚决策在上层）。
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EXT_ROOT } from '../pack-paths.mjs';

/**
 * ★★ 2026-12-01 真机坑：**不能用 `process.execPath` 当 node 路径**。
 *
 *   在 Termux/Android 上，`process.execPath` 返回的是
 *   `/apex/com.android.runtime/bin/linker64`（系统动态链接器），
 *   不是 node 本体 —— 拿它跑 `--check` 会报
 *   `error: expected absolute path: "--check"`，而且**退出码还是 0**。
 *
 *   所以必须显式找 node 可执行文件。顺序：
 *     ① 环境变量 BNN_NODE_BIN（可覆盖）
 *     ② PATH 里的 node（/data/data/.../files/usr/bin/node）
 *     ③ 硬编码常见位置
 *     ④ 最后才退回 process.execPath（桌面平台它是对的）
 */
export function nodeBin() {
  const env = String(process.env.BNN_NODE_BIN || '').trim();
  if (env && existsSync(env)) return env;
  const candidates = [
    join(process.env.PREFIX || '', 'bin', 'node'),
    '/data/data/com.dsharnessmobile.shell/files/usr/bin/node',
    '/data/data/com.termux/files/usr/bin/node',
    '/usr/bin/node',
    '/usr/local/bin/node',
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (existsSync(c)) return c; } catch { /* 下一个 */ }
  }
  return process.execPath;
}

/** 各级别的超时（毫秒）。 */
export const TIMEOUTS = Object.freeze({
  quick: 60_000,
  normal: 120_000,
  full: 300_000,
});

/**
 * 跑一个命令，返回 {ok, code, out, ms}。**永不 reject**。
 *
 * @param {string} file
 * @param {string[]} args
 * @param {number} timeoutMs
 * @param {string} [cwd]
 * @returns {Promise<{ok:boolean, code:number, out:string, ms:number}>}
 */
function run(file, args, timeoutMs, cwd) {
  return new Promise((resolveP) => {
    const t0 = Date.now();
    try {
      execFile(file, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, cwd }, (err, stdout, stderr) => {
        const code = err && typeof err.code === 'number' ? err.code : (err ? 1 : 0);
        const out = (String(stdout || '') + (stderr ? '\n[stderr]\n' + stderr : '')).trim();
        resolveP({ ok: code === 0, code, out: out.slice(-2000), ms: Date.now() - t0 });
      });
    } catch (e) {
      resolveP({ ok: false, code: -1, out: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 });
    }
  });
}

/**
 * 语法检查单个文件（用 node --check）。
 * @param {string} file
 * @returns {Promise<{ok:boolean, out:string, ms:number}>}
 */
export async function checkSyntax(file) {
  if (!existsSync(file)) return { ok: false, out: '文件不存在', ms: 0 };
  const r = await run(nodeBin(), ['--check', file], 30_000);
  return { ok: r.ok, out: r.out, ms: r.ms };
}

/**
 * 跑指定级别的验证。
 *
 * @param {object} p
 * @param {'quick'|'normal'|'full'} p.level
 * @param {string} p.workspaceRoot
 * @param {string[]} [p.changedFiles] 改动的文件（quick 级别只查这些）
 * @returns {Promise<{ok:boolean, level:string, stages:Array<{name:string,ok:boolean,ms:number,out:string}>, summary:string}>}
 */
export async function verify(p) {
  const level = ['quick', 'normal', 'full'].includes(p?.level) ? p.level : 'quick';
  const ws = String(p?.workspaceRoot || '').trim();
  const stages = [];

  // ① 语法：quick 查改动文件，normal/full 查全包
  //
  // ★ 2026-12-01：**不能**用 join(ws,'Bot','dshqqbot','extension-packs','bnn-custom') 拼。
  //   那是硬编码目录层级，一旦包被移动（或跑在镜像副本里）就断，
  //   预检会报「内置树仍引用 extension-packs（跨树依赖）」。
  //   改用 EXT_ROOT —— 本文件所在包的真实根，永远正确。
  const packDir = EXT_ROOT;
  if (level === 'quick') {
    const files = (Array.isArray(p?.changedFiles) ? p.changedFiles : [])
      .filter((f) => /\.(mjs|cjs|js)$/i.test(f));
    if (files.length) {
      let allOk = true;
      let totalMs = 0;
      const bad = [];
      for (const f of files) {
        const r = await checkSyntax(f);
        totalMs += r.ms;
        if (!r.ok) { allOk = false; bad.push(f + ': ' + r.out.slice(0, 100)); }
      }
      stages.push({ name: '语法检查(' + files.length + '个改动文件)', ok: allOk, ms: totalMs, out: bad.join(' | ') });
    } else {
      stages.push({ name: '语法检查', ok: true, ms: 0, out: '没有需要检查的代码文件' });
    }
  } else {
    const script = join(packDir, 'scripts', 'check-syntax.mjs');
    if (existsSync(script)) {
      const r = await run(nodeBin(), [script], TIMEOUTS.quick, packDir);
      stages.push({ name: '语法检查(全包)', ok: r.ok, ms: r.ms, out: r.out });
    }
  }

  // ② 预检（normal/full）
  if (level !== 'quick') {
    const pre = join(ws, 'Bot', 'scripts', 'qqbot-preflight.mjs');
    if (existsSync(pre)) {
      const r = await run(nodeBin(), [pre], TIMEOUTS.normal, join(ws, 'Bot'));
      // preflight 输出「结果：N 个错误」，0 才算通过
      const m = /结果：(\d+) 个错误/.exec(r.out);
      const errs = m ? Number(m[1]) : -1;
      stages.push({ name: 'qqbot 预检', ok: r.ok && errs === 0, ms: r.ms, out: r.out.slice(-600) });
    }
  }

  // ③ 全量回归（只有 full）
  if (level === 'full') {
    const all = join(ws, 'Bot', '维护', '05-工具', 'run-all-checks.mjs');
    if (existsSync(all)) {
      const r = await run(nodeBin(), [all], TIMEOUTS.full, ws);
      stages.push({ name: '全量回归', ok: r.ok, ms: r.ms, out: r.out.slice(-1000) });
    }
  }

  const ok = stages.every((s) => s.ok);
  const bad = stages.filter((s) => !s.ok);
  const summary = ok
    ? '全部通过（' + stages.map((s) => s.name).join(' / ') + '）'
    : '失败 ' + bad.length + ' 项：' + bad.map((s) => s.name).join('、');
  return { ok, level, stages, summary };
}

export default { TIMEOUTS, checkSyntax, verify };
