/**
 * autonomy-create-task — 自主创作调度入口（2026-12-01）
 *
 * 主人原话：「我想要一个在我不在的时候自己独立完整项目更新和维护的功能」
 *
 * 它每 12 小时跑一次：
 *   ① 看现状：健康度、最近改了什么、有没有失败记录
 *   ② 想主意：问 LLM「现在最值得改的一件事」
 *   ③ 出方案：LLM 给出具体文件改动
 *   ④ 落地：applyPlan() —— 快照 → 写 → 验证 → 失败自动回滚
 *   ⑤ 记账：连续失败自动降级只读
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerWithFallback } from './zz-central-scheduler.mjs';
import { EXT_DATA, WORKSPACE_ROOT } from '../lib/pack-paths.mjs';
import { homedir } from 'node:os';

/** DSH 配置根（DSH_HOME 已含 .dsh；fallback 时才拼）。 */
function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}
import { appendLogRotating } from '../lib/log-rotate.mjs';
import { readFailureState } from '../lib/io/autonomy-engine.mjs';
import { applyPlan, validatePlan } from '../lib/io/autonomy-create.mjs';

export const name = 'autonomy-create-task';

const LOG_FILE = join(EXT_DATA, 'autonomy-create-task.log');
const STATE_FILE = join(EXT_DATA, 'autonomy-create-state.json');

function diag(event, data = {}) {
  try {
    appendLogRotating(LOG_FILE, JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n', 256 * 1024);
  } catch { /* ignore */ }
}

/** 解析默认 LLM 路由（与 self-create-task 同款）。 */
async function resolveRoute(llm) {
  try {
    const mod = await import('file://' + dshHome() + '/plugins/dsh-bnnbotbox/lib/memory/distiller.js');
    const r = await mod.resolveDefaultRoute?.(llm);
    if (r) return r;
  } catch { /* ignore */ }
  try {
    const list = await llm.list?.();
    if (Array.isArray(list) && list.length) {
      return { provider: list[0].provider, model: list[0].model || list[0].id };
    }
  } catch { /* ignore */ }
  return null;
}

/** 收集给 LLM 的现状素材。 */
function gatherContext() {
  const parts = [];
  const st = readFailureState(STATE_FILE);
  if (st.consecutiveFails > 0) {
    parts.push('## 上次失败（连续 ' + st.consecutiveFails + ' 次）');
    parts.push(st.lastError || '(没记原因)');
    parts.push('');
  }
  try {
    const logPath = join(EXT_DATA, 'autonomy-create.log');
    if (existsSync(logPath)) {
      const lines = readFileSync(logPath, 'utf8').trim().split('\n').slice(-8);
      if (lines.length) {
        parts.push('## 最近试过的事');
        parts.push(lines.join('\n').slice(0, 1200));
        parts.push('');
      }
    }
  } catch { /* ignore */ }
  try {
    const hPath = join(EXT_DATA, 'autonomy-maintain.log');
    if (existsSync(hPath)) {
      const lines = readFileSync(hPath, 'utf8').trim().split('\n').slice(-3);
      if (lines.length) {
        parts.push('## 最近体检');
        parts.push(lines.join('\n').slice(0, 600));
        parts.push('');
      }
    }
  } catch { /* ignore */ }
  return parts.join('\n');
}

/** 问 LLM 要一个改动方案。 */
async function askForPlan(kernel) {
  const llm = kernel?.get?.('llm');
  if (!llm || typeof llm.stream !== 'function') { diag('no-llm'); return null; }
  const route = await resolveRoute(llm);
  if (!route) { diag('no-route'); return null; }

  const ws = WORKSPACE_ROOT;
  const pack = join(ws, 'Bot', 'dshqqbot', 'extension-packs', 'bnn-custom');

  const prompt = [
    '你是这个项目的主人之一，现在要独立做一次自我改进。',
    '',
    '## 项目位置',
    '扩展包：' + pack,
    '工作区：' + ws,
    '',
    '## 现状',
    gatherContext() || '（一切正常）',
    '',
    '## 你的任务',
    '找出**一件具体、可执行、风险低**的改进，然后给出确切的文件改动。',
    '',
    '要求：',
    '- 最多改 3 个文件',
    '- 每个改动必须给出**完整文件内容**（不是 diff）',
    '- 不要改：autonomy-verify.mjs、autonomy-engine.mjs、00-安全规则.md',
    '- 优选：修 bug、补注释、优化明显的性能问题、补测试',
    '- **不要**做「重构」「换架构」这种大改',
    '',
    '## 输出格式（严格 JSON，不要 markdown 代码块）',
    '{',
    '  "reason": "为什么改这个（一句话）",',
    '  "changes": [',
    '    { "path": "绝对路径", "content": "完整文件内容" }',
    '  ]',
    '}',
    '',
    '如果没有值得改的，输出 {"reason":"","changes":[]}',
  ].join('\n');

  try {
    let out = '';
    const stream = llm.stream({ ...route, messages: [{ role: 'user', content: prompt }] });
    for await (const chunk of stream) {
      const t = chunk?.text ?? chunk?.delta?.content ?? '';
      if (t) out += t;
    }
    const s = String(out).trim();
    const cleaned = s.replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, '').trim();
    const m = /\{[\s\S]*\}/.exec(cleaned);
    if (!m) { diag('no-json', { head: s.slice(0, 100) }); return null; }
    const j = JSON.parse(m[0]);
    const changes = Array.isArray(j?.changes) ? j.changes : [];
    for (const c of changes) {
      if (c && typeof c.path === 'string' && !c.path.startsWith('/')) {
        c.path = join(pack, c.path);
      }
    }
    return { changes, reason: String(j?.reason || '') };
  } catch (e) {
    diag('llm-error', { err: e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120) });
    return null;
  }
}

/** 跑一轮创作。 */
async function runOnce(env, opts = {}) {
  const t0 = Date.now();
  const st = readFailureState(STATE_FILE);
  if (st.readonly) {
    diag('skip-readonly', { fails: st.consecutiveFails });
    return { ok: false, skipped: 'readonly', reason: st.lastError };
  }
  const kernel = env?.kernel ?? env?.ctx ?? env?.caps?.kernel;
  const plan = await askForPlan(kernel);
  if (!plan) return { ok: false, reason: '没拿到方案', ms: Date.now() - t0 };
  if (!plan.changes.length) {
    diag('nothing-to-do', { reason: plan.reason });
    return { ok: true, changed: 0, reason: plan.reason, ms: Date.now() - t0 };
  }
  const v = validatePlan(plan.changes);
  if (!v.ok) {
    diag('plan-rejected', { reason: v.reason, why: plan.reason });
    return { ok: false, reason: v.reason, ms: Date.now() - t0 };
  }
  const r = await applyPlan({ changes: plan.changes, verifyLevel: 'normal', dryRun: opts.dryRun });
  diag('applied', { ok: r.ok, files: r.written?.length || 0, reason: String(plan.reason).slice(0, 100) });
  return { ...r, reason: plan.reason, ms: Date.now() - t0 };
}

export async function run(env) {
  try {
    const r = await runOnce(env, {});
    diag('boot', { ok: r.ok, changed: r.written?.length || 0 });
  } catch (e) {
    diag('boot-error', { err: e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120) });
  }
  registerWithFallback('autonomy-create', () => runOnce(env, {}), {
    env,
    fallbackMs: 12 * 3600_000,
    label: 'autonomy-create',
    meta: { id: 'ext-autonomy-create' },
  });
}

export { runOnce, askForPlan, gatherContext };
export default { name, run, runOnce, askForPlan, gatherContext };
