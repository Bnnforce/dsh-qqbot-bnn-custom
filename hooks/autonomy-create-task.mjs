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
// ★ 2026-12-07 修：统一服务解析入口（带 globalThis llm 桥兜底）。
//   原来直接 kernel?.get?.('llm') —— hook 的 ctx 属于 qqbot 子 fiber，
//   拿不到 dsh-llm 那条 fiber 上的服务 ⇒ 恒 undefined ⇒ 每次 no-route。
import { svcOf } from '../lib/pure/svc.mjs';
import { buildPersonaValuesOnly } from '../lib/pure/persona-prompt.mjs';
import {
  loadDirections, readLedger, pickDirection, renderDirectionsBrief, recordRun,
} from '../lib/io/autonomy-directions.mjs';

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
  // ★★ 2026-12-08：每一步失败都留痕。
  //   原来全是 catch { /* ignore */ } —— 只看到 no-route，不知道是哪一环断的。
  //
  //   可能断在三个地方：
  //     ① distiller.js import 失败（路径不对 / 文件不存）
  //     ② resolveDefaultRoute 返回 undefined（拿不到 provider）
  //     ③ llm.list() 兜底也失败
  const spec = 'file://' + dshHome() + '/plugins/dsh-bnnbotbox/lib/memory/distiller.js';
  try {
    const mod = await import(spec);
    const r = await mod.resolveDefaultRoute?.(llm);
    if (r) {
      diag('route-ok', { src: 'distiller', provider: r.provider, model: r.model });
      return r;
    }
    diag('route-null', { src: 'distiller', hasFn: typeof mod.resolveDefaultRoute });
  } catch (e) {
    diag('route-import-fail', { spec, err: String(e?.message ?? e).slice(0, 140) });
  }
  try {
    const list = await llm.list?.();
    if (Array.isArray(list) && list.length) {
      const r = { provider: list[0].provider, model: list[0].model || list[0].id };
      diag('route-ok', { src: 'llm.list', provider: r.provider, model: r.model });
      return r;
    }
    diag('route-list-empty', {
      isArray: Array.isArray(list),
      len: Array.isArray(list) ? list.length : String(typeof list),
    });
  } catch (e) {
    diag('route-list-fail', { err: String(e?.message ?? e).slice(0, 140) });
  }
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

/**
 * 组装方向卡上下文（挑卡 + 渲染）。
 *
 * ★ 2026-12-02 新增：以前 askForPlan 只给「现状 + 一堆要求」，
 *   模型没有「可以往哪走」的抓手，实测容易给出平庸改动（改注释、挪空行）。
 *   现在把方向卡塞进 prompt：一张完整正文 + 其余标题，让她照着方向出方案。
 *
 * 任何异常都降级为空（方向系统坏了不该阻塞创作）。
 *
 * ⚠️ 这里是**创作**任务，默认只挑 create 类的卡（造新功能/新玩法/借鉴/群聊洞察）。
 *   不限制的话 priority 最高的「日常维护」会一直被选中 ——
 *   于是每 12 小时的创作窗口全被体检占了，永远造不出新东西。
 *
 * @param {object} [opts]
 * @param {string[]} [opts.kinds] 优先匹配的方向 kind（默认 ['create']）
 * @returns {{brief:string, picked:object|null, pinned:object|null}}
 */
function buildDirectionContext(opts = {}) {
  const empty = { brief: '', picked: null, pinned: null };
  try {
    const { cards } = loadDirections();
    if (!cards.length) return empty;
    const ledger = readLedger();
    const pinnedRaw = ledger?.items?.__pinned;
    const pinned = pinnedRaw && pinnedRaw.id
      ? { id: String(pinnedRaw.id), title: String(pinnedRaw.title || '') }
      : null;
    const kinds = Array.isArray(opts?.kinds) ? opts.kinds : ['create'];

    let picked = null;
    if (pinned) picked = cards.find((c) => c.id === pinned.id) || null;
    if (!picked) picked = pickDirection({ cards, ledger, kinds });
    const brief = renderDirectionsBrief({ cards, suggested: picked });
    return { brief, picked, pinned };
  } catch (e) {
    diag('directions-fail', { err: e instanceof Error ? e.message.slice(0, 100) : String(e).slice(0, 100) });
    return empty;
  }
}

/** 问 LLM 要一个改动方案。 */
async function askForPlan(kernel, dirs, env) {
  // ★ 2026-12-07：svcOf 会依次试 kernel/caps/ctx，最后回落到插件的 globalThis 桥。
  //   只写 kernel?.get?.('llm') 的话，qqbot 子 fiber 上永远拿不到。
  const llm = svcOf(kernel, 'llm') ?? svcOf(env?.ctx, 'llm');
  if (!llm || typeof llm.stream !== 'function') { diag('no-llm'); return null; }
  const route = await resolveRoute(llm);
  if (!route) { diag('no-route'); return null; }

  const ws = WORKSPACE_ROOT;
  const pack = join(ws, 'Bot', 'dshqqbot', 'extension-packs', 'bnn-custom');

  // ★ 2026-12-02：方向卡进 prompt。没有方向卡时给一句提示，不阻塞。
  const dirBlock = dirs?.brief
    ? dirs.brief
    : '（方向卡目录是空的。可以跑 node scripts/init-directions.mjs 铺出厂卡，或者这次先按下面的现状自己找。）';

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
    dirBlock,
    '',
    '## 你的任务',
    '按上面某个方向，找出**一件具体、可执行**的改进，然后给出确切的文件改动。',
    '方向卡只是候选，你也可以判定今天都不合适 —— 那就返回空 changes。',
    '',
    '要求：',
    '- 最多改 3 个文件',
    '- 每个改动必须给出**完整文件内容**（不是 diff）',
    '- 不要改：autonomy-verify.mjs、autonomy-engine.mjs、00-安全规则.md',
    '- 优选：修 bug、优化明显的性能问题、补测试、补缺失的自愈',
    '- **不要**做「重构」「换架构」这种大改',
    // 2026-12-09 修：原路径 docs/自主造物手册.md 不存在，实际在 Bot/自我/我的造物手册.md
    '- 动手前想一遍 Bot/自我/我的造物手册.md 的「评估五维」：价值/风险/成本/可逆性/可验证性',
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
    // ★★ 2026-12-08 修（主人口述「自主造物说出来的话过于 AI 了」）：
    //
    //   这里原来是**连 system 都没传** —— llm.stream 只给了 messages。
    //   模型拿不到任何角色设定，就是一个白板助手在改代码。
    //
    //   这条路径和 self-create-task 是**两套独立的自主造物实现**
    //   （一个走 autonomy-create，一个走 self-create），所以两处都得改。
    //
    //   输出必须是 JSON ⇒ 只注入价值观，不注入说话风格。
    const stream = llm.stream({
      ...route,
      system: [
        buildPersonaValuesOnly(),
        '',
        '## 输出要求',
        '只输出 JSON，不要任何解释。宁可返回空 changes 数组，也不要为了改而改。',
      ].filter(Boolean).join('\n'),
      messages: [{ role: 'user', content: prompt }],
    });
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
  const dirs = buildDirectionContext();
  const plan = await askForPlan(kernel, dirs, env);
  if (!plan) {
    // ★★ 2026-12-07 修「静默失败」：
    //   原来这里返回 { ok:false, ... }（**对象**），而执行器三态约定里
    //   真正记 fail 的只有字符串 'fail'；返回对象会被当成 ok。
    //   结果：no-route / no-llm 连续 6 次，任务中心全记 ok，看着"一切正常"。
    //   现在返回 'fail'，让 journal 如实记账。
    diag('no-plan', { ms: Date.now() - t0 });
    return 'fail';
  }
  if (!plan.changes.length) {
    diag('nothing-to-do', { reason: plan.reason, direction: dirs.picked?.id || '' });
    // 她判定「今天不做」也是一种有效结论 —— 记一次，让冷却往前走，
    // 免得每 12 小时都重复挑同一张卡。
    if (dirs.picked) { try { recordRun(dirs.picked.id, { result: 'skipped' }); } catch { /* ignore */ } }
    return { ok: true, changed: 0, reason: plan.reason, ms: Date.now() - t0 };
  }
  const v = validatePlan(plan.changes);
  if (!v.ok) {
    diag('plan-rejected', { reason: v.reason, why: plan.reason });
    // ★ 2026-12-07：方案被拒是真失败，让任务中心看见
    return 'fail';
  }
  const r = await applyPlan({ changes: plan.changes, verifyLevel: 'normal', dryRun: opts.dryRun });
  diag('applied', {
    ok: r.ok,
    files: r.written?.length || 0,
    direction: dirs.picked?.id || '',
    reason: String(plan.reason).slice(0, 100),
  });
  // 成功或失败都记一笔（失败也要记，否则她会一直重试同一张卡）
  if (dirs.picked) {
    try { recordRun(dirs.picked.id, { result: r.ok ? 'ok' : 'fail' }); } catch { /* ignore */ }
  }
  return { ...r, reason: plan.reason, direction: dirs.picked?.id || '', ms: Date.now() - t0 };
}

export async function run(env) {
  try {
    const r = await runOnce(env, {});
    // ★ 2026-12-07：runOnce 现在可能返回字符串 'fail'（给任务中心记账用），
    //   这里要兼容两种形态，否则 r.ok 读成 undefined、日志失真。
    if (typeof r === 'string') diag('boot', { ok: r !== 'fail', changed: 0, outcome: r });
    else diag('boot', { ok: r.ok, changed: r.written?.length || 0 });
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

export { runOnce, askForPlan, gatherContext, buildDirectionContext };
export default { name, run, runOnce, askForPlan, gatherContext, buildDirectionContext };
