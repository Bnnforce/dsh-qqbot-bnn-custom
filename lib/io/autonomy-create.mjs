/**
 * autonomy-create — 全自主创作（L3 层，2026-12-01）
 *
 * 主人原话：「全面自主不做任何限制去创作维护」「识别改动是否安全」
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 它能做什么
 *
 *   让模型自己决定「往哪改、怎么改」，然后：
 *     ① 模型给出改动方案（改哪些文件、改成什么）
 *     ② 引擎校验方案合法性（路径在工作区、数量不超限、不碰禁改项）
 *     ③ 打快照
 *     ④ 落盘
 *     ⑤ 跑验证
 *     ⑥ 验证失败 → 自动回滚，并把这次失败记进「试过不行」清单
 *
 * ── 为什么这比人工改更安全 ─────────────────────────────────────────────────
 *   人改代码：改完忘了跑测试，出错要等群里崩了才发现。
 *   它改代码：**每次都必须过验证**，过不了自动回滚。
 *   失败成本是「一次回滚」，不是「线上事故」。
 *
 * ── 硬边界（不是限制自由，是防止把自己搞死）────────────────────────────────
 *   · 一次最多改 5 个文件（改多了出问题难定位）
 *   · 不碰工作区外
 *   · 不改验证器与引擎自身（否则等于能绕过考试）
 *   · 不改人格安全规则的内容
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXT_DATA, WORKSPACE_ROOT } from '../pack-paths.mjs';
import { appendLogRotating } from '../log-rotate.mjs';
import { takeSnapshot, rollbackSnapshot, checkScope, readFailureState } from './autonomy-engine.mjs';
import { verify } from './autonomy-verify.mjs';

export const name = 'autonomy-create';

const LOG_FILE = join(EXT_DATA, 'autonomy-create.log');
const STATE_FILE = join(EXT_DATA, 'autonomy-create-state.json');

/** 一次最多改几个文件。 */
export const MAX_CHANGES = 5;

/** 单个文件内容上限（防模型吐超大内容）。 */
export const MAX_CONTENT_BYTES = 200 * 1024;

/** 连续失败多少次降级为只读。 */
export const MAX_FAILS = 3;

/** 硬禁改路径（改了就能绕过验证 / 移除安全约束）。 */
const FORBIDDEN = [
  /autonomy-verify\.mjs$/,
  /autonomy-engine\.mjs$/,
  /00-安全规则\.md$/,
];

function diag(event, data = {}) {
  try {
    appendLogRotating(LOG_FILE, JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n', 256 * 1024);
  } catch { /* ignore */ }
}

function writeState(next) {
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch { /* ignore */ }
}

/**
 * 校验改动方案是否合法。
 * @param {Array<{path:string, content?:string, del?:boolean}>} changes
 * @returns {{ok:boolean, reason?:string, checked:number}}
 */
export function validatePlan(changes) {
  if (!Array.isArray(changes) || !changes.length) return { ok: false, reason: '没有改动', checked: 0 };
  if (changes.length > MAX_CHANGES) {
    return { ok: false, reason: `改动太多（${changes.length} > ${MAX_CHANGES}）`, checked: 0 };
  }
  for (const c of changes) {
    const p = String(c?.path || '').trim();
    if (!p) return { ok: false, reason: '有改动没写路径', checked: 0 };
    const sc = checkScope(p, WORKSPACE_ROOT);
    if (!sc.ok) return { ok: false, reason: `路径不合法（${p}）：${sc.reason}`, checked: 0 };
    if (FORBIDDEN.some((re) => re.test(p))) return { ok: false, reason: `禁止修改：${p}`, checked: 0 };
    if (!c.del && typeof c.content === 'string'
      && Buffer.byteLength(c.content, 'utf8') > MAX_CONTENT_BYTES) {
      return { ok: false, reason: `文件太大：${p}`, checked: 0 };
    }
  }
  return { ok: true, checked: changes.length };
}

/**
 * 执行改动方案：快照 → 落盘 → 验证 → 失败回滚。
 *
 * @param {object} p
 * @param {Array<{path:string, content?:string, del?:boolean}>} p.changes
 * @param {'quick'|'normal'|'full'} [p.verifyLevel]
 * @param {boolean} [p.dryRun]
 * @returns {Promise<object>}
 */
export async function applyPlan(p) {
  const t0 = Date.now();
  const changes = Array.isArray(p?.changes) ? p.changes : [];

  const v = validatePlan(changes);
  if (!v.ok) {
    diag('plan-rejected', { reason: v.reason });
    return { ok: false, reason: v.reason, ms: Date.now() - t0 };
  }

  const st = readFailureState(STATE_FILE);
  if (st.readonly) {
    diag('skip-readonly', { fails: st.consecutiveFails });
    return { ok: false, reason: '连续失败过多，已降级只读', ms: Date.now() - t0 };
  }

  if (p?.dryRun) return { ok: true, dryRun: true, checked: v.checked, ms: Date.now() - t0 };

  // ① 快照
  const backupRoot = join(WORKSPACE_ROOT, '.backup');
  const snap = takeSnapshot({
    backupRoot,
    files: changes.map((c) => c.path),
    tag: 'autonomy-create',
    now: Date.now(),
  });

  // ② 落盘
  const written = [];
  const errors = [];
  for (const c of changes) {
    try {
      const file = String(c.path);
      if (c.del) {
        if (existsSync(file)) { rmSync(file, { force: true }); written.push(file + ' (删除)'); }
        continue;
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, String(c.content ?? ''), 'utf8');
      written.push(file);
    } catch (e) {
      errors.push(c.path + ': ' + (e instanceof Error ? e.message.slice(0, 60) : 'err'));
    }
  }

  if (errors.length) {
    if (snap.ok) rollbackSnapshot(snap.dir, backupRoot);
    diag('write-failed', { errors });
    return { ok: false, reason: '落盘失败（已回滚）', errors, ms: Date.now() - t0 };
  }

  // ③ 验证
  const level = ['quick', 'normal', 'full'].includes(p?.verifyLevel) ? p.verifyLevel : 'normal';
  const post = await verify({
    level,
    workspaceRoot: WORKSPACE_ROOT,
    changedFiles: changes.map((c) => c.path),
  });

  // ④ 失败即回滚
  if (!post.ok) {
    const rb = snap.ok ? rollbackSnapshot(snap.dir, backupRoot) : { ok: false, restored: 0 };
    const fails = st.consecutiveFails + 1;
    writeState({ consecutiveFails: fails, readonly: fails >= MAX_FAILS, lastError: post.summary, lastAt: Date.now() });
    diag('verify-failed', { restored: rb.restored, summary: post.summary });
    return {
      ok: false,
      reason: '验证失败（已回滚）',
      rolledBack: rb.restored,
      summary: post.summary,
      stages: post.stages,
      ms: Date.now() - t0,
    };
  }

  // ⑤ 成功
  writeState({ consecutiveFails: 0, readonly: false, lastError: '', lastAt: Date.now() });
  diag('applied', { files: written.length, level });
  return { ok: true, written, level, summary: post.summary, ms: Date.now() - t0 };
}

export default { name, MAX_CHANGES, MAX_CONTENT_BYTES, MAX_FAILS, validatePlan, applyPlan };
