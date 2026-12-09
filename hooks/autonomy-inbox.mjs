/**
 * autonomy-inbox — 消费 realme 的自主建议（2026-12-01）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 主人原话：「以后我不维护了也可以按照规范主动创造维护」
 *
 * ── 为什么需要这个 hook ─────────────────────────────────────────────────────
 *
 *   realme 插件负责**决策**（自检、上游检查、读群数据、算优先级），
 *   但它**拿不到 `env.caps`** ⇒ 无法主动说话。
 *
 *   扩展包 hook 有 caps（`caps.wakeTo`），但**不做决策**（它不知道整体健康状况）。
 *
 *   ⇒ 本 hook 是两者的**执行端**：读 realme 写的指令文件，
 *     满足条件就 `wakeTo` 把她叫起来，让她自己决定做什么。
 *
 * ── 指令文件协议 ────────────────────────────────────────────────────────────
 *
 *   `{PERSONA_ROOT}/state/autonomy/<kind>.json`
 *   { kind, at, reason, priority, payload }
 *
 *   消费后**立即删除**（保证只执行一次）。
 *
 * ── 无人维护时的安全边界（比有人看着时更严）──────────────────────────────────
 *   ① **新鲜度**：建议超过 6 小时视为过期（避免陈年建议突然执行）
 *   ② **刹车优先**：`canActNow()` 不放行就跳过（不绕过已有的止损机制）
 *   ③ **失败不改写**：wakeTo 失败就记日志，**不重试**（避免把失败放大成风暴）
 *   ④ **不自己创造内容**：只把「可以做什么」的提示交给她，具体动作由她自己定
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { registerWithFallback } from './zz-central-scheduler.mjs';
import { EXT_DATA } from '../lib/pack-paths.mjs';
import { appendLogRotating } from '../lib/log-rotate.mjs';
import { canActNow } from '../lib/pure/survival-bridge.mjs';
import { barePeerId } from '../lib/peer-id.mjs';
import {
  loadDirections, readLedger, pickDirection, renderDirectionsBrief, recordRun,
} from '../lib/io/autonomy-directions.mjs';
// ⚠️ 信箱放在**扩展包数据根**下，不放人格根：
//   botbox 的人格根是 ~/.dsh/data/dsh-anti-ai-persona，
//   而扩展包的 PERSONA_ROOT 是 /sdcard/DSH/01-运行时/Bot/人格 —— **两套不同路径**。
//   EXT_DATA 是两边都能算出来的唯一公共位置。

export const name = 'autonomy-inbox';

/** 建议最长存活时间：6 小时。 */
const MAX_AGE_MS = 6 * 3600_000;

/** 内核调用超时（ms）。 */
const WAKE_TIMEOUT_MS = 20_000;

function diag(tag, data = {}) {
  try {
    appendLogRotating(join(EXT_DATA, 'autonomy-inbox.log'),
      JSON.stringify({ at: new Date().toISOString(), tag, ...data }) + '\n', 'utf8');
  } catch { /* 日志失败不影响主链 */ }
}

/** 建议目录（扩展包数据根下的 autonomy-inbox/）。 */
function inboxDir() {
  try { return join(EXT_DATA, 'autonomy-inbox'); } catch { return ''; }
}

/**
 * 读一条建议（不删）。
 * @param {string} dir
 * @param {string} kind
 * @returns {object|null}
 */
function readOne(dir, kind) {
  try {
    const f = join(dir, kind + '.json');
    if (!existsSync(f)) return null;
    const j = JSON.parse(readFileSync(f, 'utf8'));
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

/** 删一条建议（消费）。 */
function dropOne(dir, kind) {
  try { unlinkSync(join(dir, kind + '.json')); return true; } catch { return false; }
}

/**
 * 把建议渲染成给她的一句话。
 *
 * 纪律：只描述「发生了什么 + 你可以做什么」，**不替她决定具体动作**。
 *
 * ★ 2026-12-02 新增：把**方向卡**一起交过去。
 *   以前只给一句「该创造点什么了」，等于把她扔进空白页 ——
 *   实测她要么什么都不做，要么随手挑个无关小事。
 *   现在给她一张候选池：按 priority × 冷却算出一个建议，其余列标题。
 *   她可以照着做，也可以换一张，也可以不做。
 *
 * @param {object} a
 * @param {object} [dirs] 方向卡上下文（见 buildDirectionContext）
 * @returns {string}
 */
function renderPrompt(a, dirs) {
  const reason = String(a?.reason || '').trim();
  const head = {
    create: '【该创造点什么了】',
    maintain: '【该维护一下自己了】',
    reflect: '【可以想一想最近的事】',
  }[String(a?.kind)] || '【自主时间】';
  const lines = [head];
  if (reason) lines.push(reason);
  lines.push('');
  lines.push('没人要求你做什么，你看着办。不想动也可以不动。');
  lines.push('');

  // ① 主人 pin 的优先
  const pinned = dirs?.pinned;
  if (pinned && pinned.id) {
    lines.push('📌 主人指定过下次优先做：**' + (pinned.title || pinned.id) + '**（' + pinned.id + '）');
    lines.push('不想做也可以不做，但至少看一眼。');
    lines.push('');
  }

  // ② 方向卡简报
  if (dirs?.brief) {
    lines.push(dirs.brief);
  } else {
    lines.push('（方向卡还没铺。跑 node scripts/init-directions.mjs 可以铺出厂卡。）');
  }

  // 2026-12-09 修：① 路径 docs/... 不存在，实际在 Bot/自我/... ② 补子会话说明
  lines.push('动手前看 Bot/自我/我的造物手册.md：评估 → 测试 → 稳定性/性能/安全 → 交付。');
  lines.push('');
  lines.push('## 会话选择（重要）');
  lines.push('这次是**你自己动手干活**（改代码、跑测试、整理文件），');
  lines.push('用 `session_create` 开**独立会话**做，**不要占用群聊会话** ——');
  lines.push('群友这时候说话不该排队，过程也不该混进聊天记录。');
  lines.push('做完把结论带回来说一句就行。');
  return lines.join('\n');
}

/**
 * 组装方向卡上下文（挑卡 + 渲染 + 处理 pin）。
 *
 * 纯同步、纯文件，任何异常都降级为空（**方向系统坏了不该阻塞唤醒**）。
 *
 * @param {object} [opts]
 * @param {string} [opts.kind] 建议类型（create/maintain/reflect），用于优先挑同类方向卡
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

    // pin 过就优先建议那张（存在才生效，防止 pin 到已删的卡）
    // 建议类型 → 方向卡类型：reflect 归到 reflect，其余原样。
    // 'self' 是元方向，不参与类型过滤（它跟任何建议都相关）。
    const wantKind = String(opts?.kind || '').trim();
    const kinds = wantKind && wantKind !== 'self' ? [wantKind] : [];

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

/**
 * 跑一轮：扫描建议 → 校验 → 执行 → 消费。
 *
 * @param {object} env hook env（含 caps.wakeTo）
 * @returns {Promise<{scanned:number, ran:number, skipped:number}>}
 */
/**
 * 选一个群来唤醒她。
 *
 * 判据（按可靠性排序，全部纯文件操作、无系统调用）：
 *   ① `caps.peerId` —— 当前上下文里的群（多数情况为空，因为 scheduler 驱动时无会话上下文）
 *   ② `msg-archive/` 下**文件名最大的**那个群（= 最近有消息的群）
 *
 * ⚠️ 为什么不用 statSync：实测在 hook 上下文里会抛错被吞，拿不到结果。
 *    纯文件名比较（`2026-12-01.jsonl` 字典序即时间序）既可靠又零系统调用。
 *
 * @param {object} env
 * @returns {string}
 */
function pickGroup(env) {
  const direct = String(env?.caps?.peerId || '').trim();
  if (direct) return direct;
  try {
    const base = join(EXT_DATA, 'msg-archive');
    if (!existsSync(base)) return '';
    let best = '';
    let bestDay = '';
    for (const d of readdirSync(base)) {
      if (!d.startsWith('group_')) continue;
      const gid = d.slice('group_'.length);
      let latest = '';
      try {
        for (const f of readdirSync(join(base, d))) {
          if (!f.endsWith('.jsonl')) continue;
          if (f > latest) latest = f;
        }
      } catch { /* 单群读不了就跳过 */ }
      if (latest && latest > bestDay) { bestDay = latest; best = gid; }
    }
    return best;
  } catch { return ''; }
}
export async function tick(env) {
  const out = { scanned: 0, ran: 0, skipped: 0 };
  try {
    const dir = inboxDir();
    if (!dir || !existsSync(dir)) return out;

    const caps = env?.caps ?? {};
    const wakeTo = caps.wakeTo ?? env?.wakeTo;
    if (typeof wakeTo !== 'function') {
      diag('no-caps', { hasCaps: Boolean(env?.caps) });
      return out;
    }

    // ① 刹车优先：不放行就整轮跳过（不消费建议，留着下次）
    let gate = { canAct: true };
    try { gate = await canActNow(EXT_DATA); } catch { /* 判不出就放行 */ }
    if (!gate.canAct) {
      diag('brake', { reason: gate.reason || '' });
      return out;
    }

    // ② 找一个可执行的建议（按优先级排序）
    const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'ledger.json');
    const now = Date.now();
    let picked = null;
    for (const f of files) {
      out.scanned += 1;
      const kind = f.replace(/\.json$/, '');
      const a = readOne(dir, kind);
      if (!a) continue;
      const at = Number(a.at) || 0;
      if (!at || now - at > MAX_AGE_MS) {
        // 过期：直接丢掉，不执行（陈年建议不该突然生效）
        dropOne(dir, kind);
        diag('expired', { kind, ageH: at ? ((now - at) / 3600000).toFixed(1) : '?' });
        out.skipped += 1;
        continue;
      }
      const p = Number(a.priority) || 0;
      if (!picked || p > picked.priority) picked = { kind, advice: a, priority: p };
    }
    if (!picked) return out;

    // ③ 执行：唤醒她（她自己去决定做什么）
    const gid = pickGroup(env);
    if (!gid) {
      diag('no-group', { kind: picked.kind });
      return out;
    }

    // ★ 2026-12-02：唤醒时把方向卡一起给她（选不选她自己定）
    const dirs = buildDirectionContext({ kind: String(picked.advice?.kind || '') });
    const prompt = renderPrompt(picked.advice, dirs);
    if (dirs.picked) diag('direction-picked', { id: dirs.picked.id, pinned: Boolean(dirs.pinned) });

    const wakeId = `autonomy-${picked.kind}-${now}-${Math.random().toString(36).slice(2, 8)}`;
    let ok = false;
    try {
      const r = await Promise.race([
        // ★ 2026-12-07 修：peerId 必须剥掉 group_ 前缀（见 lib/peer-id.mjs）
        wakeTo('group', barePeerId(gid), prompt),
        new Promise((res) => setTimeout(() => res(false), WAKE_TIMEOUT_MS)),
      ]);
      ok = r === true;
    } catch { ok = false; }

    // ★ 2026-12-07：把结果并进跨 hook 的统一诊断，方便一条命令看全链路成功率
    try {
      const { wakeStats } = await import('../lib/peer-id.mjs');
      void wakeStats; // 仅确保模块可用；实际记录由 wake-log 完成
      diag('wake-result', { kind: picked.kind, gid: String(gid).slice(0, 12), ok });
    } catch { /* ignore */ }

    // ④ 无论成败都消费（失败也不重试：避免把失败放大成风暴）
    dropOne(dir, picked.kind);

    // ★ 2026-12-02：叫醒了才记「这张方向卡这次轮到了」。
    //   叫不醒不记 —— 否则冷却被白白消耗，她永远轮不到这张。
    //   ⚠️ 这里记的是「被唤醒去做」，不是「做完了」；
    //      做完没做完，靠她自己在工作记录里留痕，不在这里假装知道。
    if (ok && dirs.picked) {
      try { recordRun(dirs.picked.id, { result: 'ok' }); } catch { /* 记账失败不影响主链 */ }
    }

    if (ok) {
      out.ran += 1;
      diag('wake-ok', { kind: picked.kind, gid: gid.slice(0, 8), direction: dirs.picked?.id || '' });
    } else {
      out.skipped += 1;
      diag('wake-fail', { kind: picked.kind, gid: gid.slice(0, 8) });
    }
    void wakeId;
  } catch (e) {
    diag('tick-error', { err: e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120) });
  }
  return out;
}

export async function run(env) {
  try {
    const r = await tick(env);
    if (r.scanned || r.ran) diag('boot', r);
  } catch { /* 不阻塞主链 */ }

  registerWithFallback('autonomy-inbox', () => tick(env), {
    env,
    fallbackMs: 15 * 60_000,
    label: 'autonomy-inbox',
    meta: { id: 'ext-autonomy-inbox' },
  });
}

export { buildDirectionContext, renderPrompt };
export default { name, run, tick, buildDirectionContext, renderPrompt };
