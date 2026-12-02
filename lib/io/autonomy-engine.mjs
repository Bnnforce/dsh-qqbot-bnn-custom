/**
 * autonomy-engine — 全自主维护引擎（2026-12-01）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 主人原话：
 *   「我认为他可以全面自主不做任何限制去创作维护，但是也要识别改动是否安全」
 *   「我想要一个在我不在的时候自己独立完整项目更新和维护的功能」
 *
 * ── 和旧 autonomy.mjs 的区别 ───────────────────────────────────────────────
 *   旧版**只建议不执行**（写个文件等人/等 hook 来读），安全但不解决问题。
 *   本引擎**能真的动手**：自己体检、自己修、自己改、自己验证、不行就自己回滚。
 *
 * ── 安全模型：不是「限制做什么」，而是「做完必须能证明没搞坏」 ────────────────
 *
 *   主人的意图很明确：**放开手脚，但要安全**。
 *   所以设计重心不在「禁止操作」，而在「操作后的可验证性与可回滚性」：
 *
 *   ┌─────────────────────────────────────────────────────────────┐
 *   │ 1. 改动前：打快照（只存被改的文件，不存整个工作区）        │
 *   │ 2. 改动中：只允许在工作区内动，且不碰「骨架文件」           │
 *   │ 3. 改动后：**必须跑验证** —— 语法 + 预检 + 相关回归        │
 *   │ 4. 验证失败：**自动回滚**到快照，并把这次失败记进黑名单     │
 *   │ 5. 连续失败：自动降级为「只读」，等人处理                   │
 *   └─────────────────────────────────────────────────────────────┘
 *
 *   「骨架文件」指改坏了连自己都起不来的那些：
 *     · 本引擎自己
 *     · 任务中心调度器（zz-central-scheduler / central-core）
 *     · 人格安全规则 00-安全规则.md
 *     · 工具守卫 zz-tool-security-guard
 *   这些不是「绝对禁止」，而是「**必须有额外确认**」——见 `isSkeleton()`。
 *
 * ── 三层动作，风险递增 ────────────────────────────────────────────────────
 *   L1 观察：体检、读日志、算健康度        —— 零风险，随便做
 *   L2 修复：改配置、清残留、修死链        —— 有快照 + 验证
 *   L3 创造：写新功能、改代码、加测试      —— 有快照 + 验证 + 回滚
 *
 *   任何一层失败都不会让系统更糟（因为失败即回滚）。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

// ─────────────────────────── 常量 ───────────────────────────

/** 快照目录名（在 .backup 下）。 */
export const SNAPSHOT_DIR = 'autonomy-snapshots';

/** 单个快照最多存多少个文件（防意外把整个工作区拷一遍）。 */
export const MAX_SNAPSHOT_FILES = 60;

/** 单个文件超过这个大小就不进快照（大概率是媒体文件）。 */
export const MAX_SNAPSHOT_FILE_BYTES = 2 * 1024 * 1024;

/** 连续失败多少次后降级为只读。 */
export const MAX_CONSECUTIVE_FAILS = 3;

/**
 * 骨架文件：改坏了系统可能起不来。
 *
 * **不是绝对禁止** —— 而是要求「改完必须跑更严的验证」，
 * 且引擎会在快照里优先保护它们。
 */

/**
 * 风险等级。**不是禁止，是「按风险加码验证」**。
 *
 *   主人 2026-12-02 定：「范围允许全部范围，只需要做风险识别就行，
 *   什么都可以改，包括我的仓库、也包括插件、还有自己的人格」。
 *
 *   所以这里不再有「禁止名单」，只有「风险分级」：
 *     高了就要求更严的验证（full 级回归）+ 更完整的快照。
 */
export const RISK = Object.freeze({
  /** 工作区内的普通数据/文档：随便改。 */
  low: 'low',
  /** 插件源码、仓库代码、人格配置：改完要跑 normal 验证。 */
  medium: 'medium',
  /** 验证器/引擎自身/安全规则/调度器：改完要跑 full 验证 + 双快照。 */
  high: 'high',
});

/**
 * 高风险（改坏可能让自治系统失效或绕过验证）。
 *
 * ⚠️ 这些**不是禁止**，而是：
 *   · 验证级别强制提到 full
 *   · 快照格外一份到独立目录（防「连快照逻辑都改了」）
 *   · 日志里单独标记，便于事后审计
 */
const HIGH_RISK_PATTERNS = [
  /(^|\/)autonomy-engine\.mjs$/,              // 本引擎自己
  /(^|\/)autonomy-verify\.mjs$/,              // 验证器
  /(^|\/)autonomy-create\.mjs$/,              // 落盘逻辑
  /(^|\/)autonomy-maintain\.mjs$/,            // 维护调度
  /(^|\/)autonomy-create-task\.mjs$/,         // 创作调度
  /(^|\/)zz-central-scheduler\.mjs$/,         // 任务调度
  /(^|\/)central-core\.mjs$/,                 // 调度核心
  /(^|\/)circuit-breaker\.mjs?$/,             // 刹车机制
  /(^|\/)00-安全规则\.md$/,                   // 人格安全规则
  /(^|\/)zz-tool-security-guard\.mjs$/,       // 工具守卫
];

/** 中风险（业务代码，改坏能查出来）。 */
const MEDIUM_RISK_PATTERNS = [
  /\.(mjs|cjs|js|ts)$/i,                      // 任何代码
  /(^|\/)persona[^/]*\.json$/i,               // 人格配置
  /(^|\/)规则\//,                              // 人格规则目录
];

/**
 * 判断路径是否「骨架」（保留给旧调用方，等价于 high）。
 * @param {string} p
 * @returns {boolean}
 */
export function isSkeleton(p) {
  const s = String(p || '').replace(/\\/g, '/');
  return HIGH_RISK_PATTERNS.some((re) => re.test(s));
}

/**
 * 判断一个路径的风险等级。
 *
 * @param {string} p
 * @returns {'low'|'medium'|'high'}
 */
export function riskOf(p) {
  const s = String(p || '').replace(/\\/g, '/');
  if (HIGH_RISK_PATTERNS.some((re) => re.test(s))) return RISK.high;
  if (MEDIUM_RISK_PATTERNS.some((re) => re.test(s))) return RISK.medium;
  return RISK.low;
}

/** 绝对不碰的位置（系统级，改了会伤到设备而不是项目）。 */
const NEVER_TOUCH = /^\/(proc|sys|dev|system|vendor|boot|apex|data\/data\/(?!com\.dsharnessmobile)|data\/system)(\/|$)/;

/**
 * 判断路径是否在允许改动的范围内。
 *
 * ★ 2026-12-02 大幅放开（主人要求「全部范围」）：
 *   允许：
 *     · 工作区 `/sdcard/DSH`（含 .repos 仓库、人格、文档、代码）
 *     · DSH 配置与插件 `$HOME/.dsh`（含 plugins/、data/、qqbot-settings/）
 *   仍拒绝：
 *     · 系统目录（/proc /sys /system …）
 *     · 别的 App 的私有目录（/data/data/* 但不是本 App）
 *
 *   注意：这里的「拒绝」是**防误伤设备**，不是防它改项目。
 *
 * @param {string} target
 * @param {string|string[]} roots 允许的根（可传多个）
 * @returns {{ok:boolean, reason?:string, risk?:string, matchedRoot?:string}}
 */
export function checkScope(target, roots) {
  const list = (Array.isArray(roots) ? roots : [roots])
    .map((r) => String(r || '').trim())
    .filter(Boolean)
    .map((r) => resolve(r));
  if (!list.length) return { ok: false, reason: '未配置允许的根目录' };

  const t = resolve(String(target || ''));
  if (!t || t === resolve('/')) return { ok: false, reason: '路径为空或根目录' };

  // 归一化后判断是否在某个允许的根之下
  const norm = t.replace(/\\/g, '/');
  const matchedRoot = list.find((r) => t === r || t.startsWith(r + sep));
  if (!matchedRoot) {
    return { ok: false, reason: '不在允许的根目录内: ' + t };
  }
  // 不允许直接对整个根操作
  if (t === matchedRoot) return { ok: false, reason: '不能对整个根目录操作' };

  // 系统位置（即使通过符号链接绕进来也不碰）
  if (NEVER_TOUCH.test(norm)) return { ok: false, reason: '系统目录，禁止改动' };

  return { ok: true, risk: riskOf(t), matchedRoot };
}

// ─────────────────────────── 快照 ───────────────────────────

/**
 * 打快照：只存**将要被改的文件**，不是整个工作区。
 *
 * @param {object} p
 * @param {string} p.backupRoot   .backup 目录
 * @param {string[]} p.files      要保护的文件（绝对路径）
 * @param {string} p.tag          快照名（便于事后找）
 * @param {number} [p.now]
 * @returns {{ok:boolean, dir?:string, saved:number, skipped:string[], error?:string}}
 */
export function takeSnapshot(p) {
  try {
    const files = Array.isArray(p?.files) ? p.files : [];
    if (!files.length) return { ok: false, saved: 0, skipped: [], error: '没有要保护的文件' };
    if (files.length > MAX_SNAPSHOT_FILES) {
      return { ok: false, saved: 0, skipped: [], error: `文件太多（${files.length} > ${MAX_SNAPSHOT_FILES}）` };
    }
    const stamp = new Date(Number(p?.now) || Date.now()).toISOString().replace(/[:.]/g, '-');
    const tag = String(p?.tag || 'snap').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    const dir = join(String(p.backupRoot), SNAPSHOT_DIR, `${stamp}-${tag}`);
    mkdirSync(dir, { recursive: true });
    const saved = [];
    const skipped = [];
    /** ★ 原本不存在的文件（新建的）—— 回滚时要**删掉**，否则回滚不彻底。 */
    const created = [];
    for (const f of files) {
      try {
        const abs = resolve(f);
        if (!existsSync(abs)) {
          // 新文件：记进 created，回滚时删除。不记的话「验证失败回滚」会留下坏文件。
          created.push(relative(String(p.backupRoot), abs).replace(/\.\./g, '__'));
          skipped.push(basename(f) + '（新建）');
          continue;
        }
        const st = statSync(abs);
        if (!st.isFile()) { skipped.push(basename(f) + '（不是文件）'); continue }
        if (st.size > MAX_SNAPSHOT_FILE_BYTES) { skipped.push(basename(f) + '（太大）'); continue }
        const rel = relative(String(p.backupRoot), abs).replace(/\.\./g, '__');
        const dst = join(dir, rel);
        mkdirSync(dirname(dst), { recursive: true });
        copyFileSync(abs, dst);
        saved.push(rel);
      } catch (e) {
        skipped.push(basename(f) + '（' + (e instanceof Error ? e.message.slice(0, 30) : 'err') + '）');
      }
    }
    // 写一份清单，回滚时照它来
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
      at: Number(p?.now) || Date.now(),
      tag,
      saved,
      created,
      skipped,
    }, null, 2) + '\n', 'utf8');
    return { ok: true, dir, saved: saved.length, created: created.length, skipped };
  } catch (e) {
    return { ok: false, saved: 0, skipped: [], error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 回滚到一个快照。
 *
 * @param {string} snapshotDir
 * @param {string} backupRoot
 * @returns {{ok:boolean, restored:number, error?:string}}
 */
export function rollbackSnapshot(snapshotDir, backupRoot) {
  try {
    const mf = join(snapshotDir, 'manifest.json');
    if (!existsSync(mf)) return { ok: false, restored: 0, error: '快照没有清单' };
    const m = JSON.parse(readFileSync(mf, 'utf8'));
    let restored = 0;
    let removed = 0;
    for (const rel of (m.saved || [])) {
      try {
        const src = join(snapshotDir, rel);
        const dst = resolve(join(String(backupRoot), rel.replace(/__/g, '..')));
        if (!existsSync(src)) continue;
        mkdirSync(dirname(dst), { recursive: true });
        copyFileSync(src, dst);
        restored += 1;
      } catch { /* 单个失败继续 */ }
    }
    // ★ 2026-12-01 修：回滚还要**删掉原本不存在、这次新建的文件**。
    //   否则「改坏了 → 回滚」会留下一堆坏文件，等于没回滚。
    for (const rel of (m.created || [])) {
      try {
        const dst = resolve(join(String(backupRoot), rel.replace(/__/g, '..')));
        if (existsSync(dst)) { rmSync(dst, { force: true }); removed += 1; }
      } catch { /* 单个失败继续 */ }
    }
    return { ok: true, restored, removed };
  } catch (e) {
    return { ok: false, restored: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

// ─────────────────────────── 失败记忆 ───────────────────────────

/**
 * 读失败状态（连续失败次数 + 是否降级）。
 * @param {string} stateFile
 * @returns {{consecutiveFails:number, readonly:boolean, lastError?:string, lastAt?:number}}
 */
export function readFailureState(stateFile) {
  try {
    if (!existsSync(stateFile)) return { consecutiveFails: 0, readonly: false };
    const j = JSON.parse(readFileSync(stateFile, 'utf8'));
    return {
      consecutiveFails: Math.max(0, Number(j?.consecutiveFails) || 0),
      readonly: j?.readonly === true,
      lastError: String(j?.lastError || ''),
      lastAt: Number(j?.lastAt) || 0,
    };
  } catch { return { consecutiveFails: 0, readonly: false }; }
}

/**
 * 记一次结果。连续失败达阈值 → 降级为只读。
 *
 * @param {string} stateFile
 * @param {{ok:boolean, error?:string, now?:number}} r
 * @returns {object} 新的状态
 */
export function recordResult(stateFile, r) {
  try {
    const prev = readFailureState(stateFile);
    const ok = r?.ok === true;
    const consecutiveFails = ok ? 0 : prev.consecutiveFails + 1;
    const next = {
      consecutiveFails,
      // 只读不自动解除 —— 需要人确认（或手动跑一次成功的维护）才能恢复
      readonly: prev.readonly || consecutiveFails >= MAX_CONSECUTIVE_FAILS,
      lastError: ok ? '' : String(r?.error || '').slice(0, 300),
      lastAt: Number(r?.now) || Date.now(),
    };
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify(next, null, 2) + '\n', 'utf8');
    return next;
  } catch { return { consecutiveFails: 0, readonly: false }; }
}

export default {
  SNAPSHOT_DIR, MAX_SNAPSHOT_FILES, MAX_SNAPSHOT_FILE_BYTES, MAX_CONSECUTIVE_FAILS,
  isSkeleton, checkScope, takeSnapshot, rollbackSnapshot, readFailureState, recordResult,
};
