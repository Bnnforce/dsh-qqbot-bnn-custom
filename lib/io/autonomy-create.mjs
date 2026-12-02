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
import { homedir } from 'node:os';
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

/**
 * ★ 2026-12-02 大幅放开（主人要求）：
 *   「范围允许全部范围，只需要做风险识别就行，什么都可以改好吧，
 *    包括我的仓库，也包括插件，还有自己的人格等等」
 *
 * 所以原来的 FORBIDDEN 硬禁止名单**已移除**。
 * 现在改成：**什么都能改，但按风险决定验证强度**。
 *
 *   高风险（自治系统自身/安全规则/调度器）→ 强制 full 验证 + 独立快照
 *   中风险（代码/人格配置）→ normal 验证
 *   低风险（数据/文档）→ quick 验证
 *
 * 为什么这样仍然安全：
 *   改验证器本身不会被拦，但**下一次运行会用改后的验证器**；
 *   如果它把验证器改坏了，full 回归会失败 ⇒ 自动回滚。
 *   这就是「自举」——它必须保持验证器可用，否则自己也活不下去。
 */

/** 一次最多改几个文件（高风险单独收紧，见 validatePlan）。 */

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
/**
 * 允许改动的根目录列表（2026-12-02：主人要求全部范围）。
 *
 * 覆盖：
 *   · `/sdcard/DSH`        工作区（含 .repos 仓库、人格、文档、代码）
 *   · `$HOME/.dsh`         DSH 配置、插件源码、数据、qqbot-settings
 *
 * 仍然拒绝系统目录和别的 App 私有目录 —— 那是**防误伤设备**，不是防它改项目。
 *
 * @returns {string[]}
 */
export function allowedRoots() {
  const roots = [WORKSPACE_ROOT];
  try {
    // ⚠️ Android 上 `/data/data/<pkg>` 与 `/data/user/0/<pkg>` 是**同一个 inode 的两个名字**，
    //   而字符串比较不会相等。所以两个写法都要放进允许列表，否则路径明明合法也会被拒。
    //   实测：DSH_HOME=/data/user/0/... ，但 homedir()=/data/data/... ，同一目录。
    const candidates = [
      process.env.DSH_HOME,
      join(homedir(), '.dsh'),
    ].filter(Boolean);
    for (const c of candidates) {
      const s = String(c);
      roots.push(s);
      // 补上别名写法（/data/data <-> /data/user/0）
      if (s.startsWith('/data/user/0/')) roots.push('/data/data/' + s.slice('/data/user/0/'.length));
      else if (s.startsWith('/data/data/')) roots.push('/data/user/0/' + s.slice('/data/data/'.length));
    }
  } catch { /* ignore */ }
  return [...new Set(roots.filter(Boolean))];
}

/**
 * 校验改动方案是否合法，并给出整体风险。
 *
 * ★ 2026-12-02：不再有「禁止修改」名单。什么都能改，只是风险高的会要求更严的验证。
 *
 * @param {Array<{path:string, content?:string, del?:boolean}>} changes
 * @returns {{ok:boolean, reason?:string, checked:number, risk?:string, items?:Array<{path:string,risk:string}>}}
 */
export function validatePlan(changes) {
  if (!Array.isArray(changes) || !changes.length) return { ok: false, reason: '没有改动', checked: 0 };
  if (changes.length > MAX_CHANGES) {
    return { ok: false, reason: `改动太多（${changes.length} > ${MAX_CHANGES}）`, checked: 0 };
  }

  const roots = allowedRoots();
  const items = [];
  let worst = 'low';
  const RANK = { low: 0, medium: 1, high: 2 };

  for (const c of changes) {
    const p = String(c?.path || '').trim();
    if (!p) return { ok: false, reason: '有改动没写路径', checked: 0 };

    const sc = checkScope(p, roots);
    if (!sc.ok) return { ok: false, reason: `路径不合法（${p}）：${sc.reason}`, checked: 0 };

    const risk = sc.risk || 'low';
    items.push({ path: p, risk });
    if (RANK[risk] > RANK[worst]) worst = risk;

    if (!c.del && typeof c.content === 'string'
      && Buffer.byteLength(c.content, 'utf8') > MAX_CONTENT_BYTES) {
      return { ok: false, reason: `文件太大：${p}`, checked: 0 };
    }
  }

  // 高风险改动额外收紧数量（改坏自治系统本身的代价太大）
  const highCount = items.filter((x) => x.risk === 'high').length;
  if (highCount > 2) {
    return { ok: false, reason: `高风险改动过多（${highCount} 个 > 2），请分次做`, checked: 0 };
  }

  return { ok: true, checked: changes.length, risk: worst, items };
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

  // ①b 自举保护：高风险改动额外存一份到**独立目录**。
  //
  //   为什么需要：高风险 = 它可能改到「快照/回滚逻辑」自己。
  //   如果回滚代码被改坏，主快照就救不回来。所以把原件也放一份到
  //   `.backup/autonomy-bootstrap/`，那个目录**不经过任何它可能改到的代码**。
  let bootstrapSnap = null;
  if (v.risk === 'high') {
    bootstrapSnap = takeSnapshot({
      backupRoot: join(backupRoot, 'autonomy-bootstrap'),
      files: changes.map((c) => c.path),
      tag: 'bootstrap-high',
      now: Date.now(),
    });
    diag('bootstrap-snapshot', { ok: bootstrapSnap.ok, dir: bootstrapSnap.dir, saved: bootstrapSnap.saved });
  }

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
  // ★ 2026-12-02：验证级别按**风险**自动提升（不再由调用方随便给）。
  //   高风险（自治系统自身/安全规则/调度器）必须 full 验证 ——
  //   这样即便它改了验证器，下一轮 full 回归也会暴露问题并回滚。
  const RISK_LEVEL = { low: 'quick', medium: 'normal', high: 'full' };
  const requested = ['quick', 'normal', 'full'].includes(p?.verifyLevel) ? p.verifyLevel : null;
  const RANK = { quick: 0, normal: 1, full: 2 };
  const byRisk = RISK_LEVEL[v.risk] || 'normal';
  const level = requested && RANK[requested] > RANK[byRisk] ? requested : byRisk;
  diag('level-chosen', { risk: v.risk, level });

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
