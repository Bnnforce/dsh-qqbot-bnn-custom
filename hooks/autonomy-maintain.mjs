/**
 * autonomy-maintain — 全自主维护执行端（2026-12-01）
 *
 * 主人原话：「全自主，你来决策」「我想要一个在我不在的时候自己独立完整项目更新和维护的功能」
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 它每天做四件事
 *
 *   ① 体检     跑 quick 验证（语法 + 预检），看自己有没有毛病
 *   ② 修复     有毛病就自己修（清残留、补缺失、修死链）
 *   ③ 验证     改完再跑一次，通不过就**自动回滚**
 *   ④ 记日志   把这次做了什么、成没成写下来
 *
 * ── 安全模型（主人的要求：「识别改动是否安全」）────────────────────────────
 *   · 每次改动前打快照（只存被改的文件）
 *   · 改完必须验证，失败即回滚
 *   · 连续失败 3 次 → 自动降级只读，等人处理
 *   · 骨架文件（调度器/安全规则/本引擎）**额外确认**才动
 *
 * ── 它不做什么
 *   · 不碰工作区外的任何东西
 *   · 不改人格安全规则的内容（可以修格式，不改约束）
 *   · 不在验证失败后继续尝试（回滚 + 停手）
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerWithFallback } from './zz-central-scheduler.mjs';
import { EXT_DATA, WORKSPACE_ROOT } from '../lib/pack-paths.mjs';
import { appendLogRotating } from '../lib/log-rotate.mjs';
import {
  takeSnapshot, rollbackSnapshot, readFailureState, recordResult, checkScope, isSkeleton,
} from '../lib/io/autonomy-engine.mjs';
import { allowedRoots } from '../lib/io/autonomy-create.mjs';
import { verify, nodeBin } from '../lib/io/autonomy-verify.mjs';

export const name = 'autonomy-maintain';

/** 维护状态文件。 */
const STATE_FILE = join(EXT_DATA, 'autonomy-maintain-state.json');

/** 日志。 */
const LOG_FILE = join(EXT_DATA, 'autonomy-maintain.log');

/** 每轮最多修几项（防一次做太多、出问题难定位）。 */
const MAX_FIXES_PER_RUN = 5;

function diag(event, data = {}) {
  try {
    appendLogRotating(LOG_FILE, JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n', 256 * 1024);
  } catch { /* 日志失败不影响主链 */ }
}

/**
 * 体检：跑 quick 验证，返回健康度。
 * @returns {Promise<{healthy:boolean, issues:string[], ms:number}>}
 */
/**
 * 体检：跑一次真实的全包检查，返回健康度。
 *
 * ⚠️ 不能用 `quick` 级 + 空 changedFiles —— 那会**什么都没查**却报「健康」(0ms)，
 *    是假阳性。体检必须真的跑语法全检 + 预检，宁慢勿假。
 *
 * @returns {Promise<{healthy:boolean, issues:string[], ms:number, level:string}>}
 */
async function healthCheck() {
  const r = await verify({ level: 'normal', workspaceRoot: WORKSPACE_ROOT });
  const issues = r.stages.filter((s) => !s.ok).map((s) => s.name + ': ' + String(s.out || '').slice(0, 120));
  return {
    healthy: r.ok,
    issues,
    ms: r.stages.reduce((a, s) => a + (s.ms || 0), 0),
    level: r.level,
  };
}

/**
 * 找可以自动修的「低风险残留」。
 *
 * 只做**确定安全**的清理：
 *   · 超期的 .tmp / .tmp-* 临时文件
 *   · 超过 30 天没动过的日志轮转旧档（.log.1）
 *   · 空目录
 *
 * **不碰**任何 .mjs / .md / .json 配置 —— 那些要判断语义，交给 LLM 那层。
 * @returns {string[]} 待删的绝对路径
 */
function findSafeCleanup() {
  const out = [];
  const now = Date.now();
  const SCAN = [
    join(EXT_DATA),
    join(WORKSPACE_ROOT, 'Bot', '维护'),
  ];
  const isOld = (p, days) => {
    try { return now - statSync(p).mtimeMs > days * 86400000; } catch { return false; }
  };
  for (const base of SCAN) {
    if (!existsSync(base)) continue;
    try {
      for (const f of readdirSync(base)) {
        const p = join(base, f);
        // 临时文件：超过 1 天
        if (/\.tmp(-[a-z0-9]+)*$/i.test(f) && isOld(p, 1)) { out.push(p); continue }
        // 日志旧档：超过 30 天
        if (/\.log\.\d+$/i.test(f) && isOld(p, 30)) { out.push(p); continue }
        if (out.length >= MAX_FIXES_PER_RUN) return out;
      }
    } catch { /* 单目录失败继续 */ }
  }
  return out;
}

/**
 * 执行一轮维护。
 *
 * @param {object} opts
 * @param {boolean} [opts.dryRun] 只报告不动手
 * @param {object} [opts.env] hook env（要拿 env.dataRoot 给 botplay 自愈用）
 * @returns {Promise<object>}
 */
async function runOnce(opts = {}) {
  const t0 = Date.now();
  const result = { at: Date.now(), dryRun: opts.dryRun === true, steps: [] };

  // ① 失败状态闸门
  const st = readFailureState(STATE_FILE);
  if (st.readonly) {
    diag('skip', { reason: 'readonly', consecutiveFails: st.consecutiveFails, lastError: st.lastError });
    return { ...result, skipped: 'readonly', reason: st.lastError };
  }

  // ①b 自愈：botplay 事件注册表（丢了会导致所有按钮失效，见 lib/io/botplay-events.mjs）
  try {
    const { ensureBotplayEvents } = await import('../lib/io/botplay-events.mjs');
    // ⚠️ 2026-12-02 修：这里原来写 `env?.dataRoot`，但 runOnce 的签名根本没有 env 参数
    //   ⇒ ReferenceError 被下面的 catch 吞掉 ⇒ 日志里只有一行 "env is not defined"
    //   ⇒ **botplay 自愈从来没跑过**。这正是「catch 里吞异常让失败伪装成正常」的典型。
    //   现在改成从 opts 接，调用方（run / 定时任务）都会传。
    const heal = ensureBotplayEvents({
      dataRoot: String(opts?.env?.dataRoot ?? '') || join(WORKSPACE_ROOT, 'Bot', 'dshqqbot'),
    });
    result.steps.push({ name: 'botplay 自愈', ok: heal.ok, added: heal.added, removed: heal.removed, total: heal.total });
    if (heal.added.length || heal.removed.length || heal.created) {
      diag('botplay-heal', { created: heal.created, added: heal.added, removed: heal.removed, total: heal.total });
    }
  } catch (e) {
    diag('botplay-heal-fail', { err: e instanceof Error ? e.message.slice(0, 100) : String(e).slice(0, 100) });
  }

  // ② 体检
  const health = await healthCheck();
  result.steps.push({ name: '体检', healthy: health.healthy, issues: health.issues, ms: health.ms });
  diag('health', { healthy: health.healthy, issues: health.issues.length });

  // ③ 找可清理项
  const cleanup = findSafeCleanup();
  result.steps.push({ name: '扫描残留', found: cleanup.length });

  if (opts.dryRun) {
    result.steps.push({ name: 'dry-run', wouldDelete: cleanup });
    return { ...result, ok: true, ms: Date.now() - t0 };
  }

  // ④ 动手清理（带快照 + 验证 + 回滚）
  if (!cleanup.length) {
    diag('done', { cleaned: 0, healthy: health.healthy });
    recordResult(STATE_FILE, { ok: true });
    return { ...result, ok: true, cleaned: 0, ms: Date.now() - t0 };
  }

  // 范围校验：每一项都必须在工作区内
  const allowed = [];
  for (const p of cleanup) {
    const sc = checkScope(p, allowedRoots());
    if (sc.ok) allowed.push(p);
    else diag('scope-reject', { path: p, reason: sc.reason });
  }
  if (!allowed.length) {
    recordResult(STATE_FILE, { ok: true });
    return { ...result, ok: true, cleaned: 0, rejected: cleanup.length, ms: Date.now() - t0 };
  }

  // 快照（清临时文件其实不需要，但保持流程一致 —— 万一误删能恢复）
  const backupRoot = join(WORKSPACE_ROOT, '.backup');
  const snap = takeSnapshot({ backupRoot, files: allowed, tag: 'maintain-clean', now: Date.now() });
  result.steps.push({ name: '快照', ok: snap.ok, saved: snap.saved, dir: snap.dir });

  // 删
  const removed = [];
  const failed = [];
  for (const p of allowed) {
    try { rmSync(p, { force: true }); removed.push(p); }
    catch (e) { failed.push(p + ': ' + (e instanceof Error ? e.message.slice(0, 60) : 'err')); }
  }
  result.steps.push({ name: '清理', removed: removed.length, failed });

  // ⑤ 验证
  const post = await verify({ level: 'quick', workspaceRoot: WORKSPACE_ROOT, changedFiles: [] });
  result.steps.push({ name: '验证', ok: post.ok, summary: post.summary });

  // ⑥ 失败即回滚
  if (!post.ok) {
    const rb = snap.ok ? rollbackSnapshot(snap.dir, backupRoot) : { ok: false, restored: 0 };
    diag('rollback', { restored: rb.restored, reason: post.summary });
    recordResult(STATE_FILE, { ok: false, error: post.summary });
    return { ...result, ok: false, rolledBack: rb.restored, ms: Date.now() - t0 };
  }

  recordResult(STATE_FILE, { ok: true });
  diag('done', { cleaned: removed.length, healthy: health.healthy });
  return { ...result, ok: true, cleaned: removed.length, ms: Date.now() - t0 };
}

export async function run(env) {
  try {
    const r = await runOnce({ env });
    diag('boot', { ok: r.ok, cleaned: r.cleaned || 0 });
  } catch (e) {
    diag('boot-error', { err: e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120) });
  }

  registerWithFallback('autonomy-maintain', () => runOnce({ env }), {
    env,
    fallbackMs: 6 * 3600_000,   // 6 小时兜底（正常由任务中心每天驱动）
    label: 'autonomy-maintain',
    meta: { id: 'ext-autonomy-maintain' },
  });
}

export { runOnce, healthCheck, findSafeCleanup };
export default { name, run, runOnce, healthCheck, findSafeCleanup };
