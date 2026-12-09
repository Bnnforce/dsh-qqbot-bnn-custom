/**
 * sub-session — 在**不占用群聊会话**的前提下跑后台任务（2026-12-08）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 要解决的问题
 *
 *   `caps.wakeTo()` 的实现是 `record.agent.followup(message)` ——
 *   它让 agent **在群聊会话里跑一个新回合**。会话同一时刻只能跑一个回合，于是：
 *
 *     · 定时任务（写日记 / 写群史 / 自主维护 / 改自己代码）一唤醒，
 *       **群友发消息就要排队等它跑完**；
 *     · 群友聊得热火朝天时，维护任务的内容会插进同一段上下文，
 *       把「她正在跟人说话」和「她自己在改代码」混成一条线。
 *
 * ── 这两类事的性质完全不同 ─────────────────────────────────────────────────
 *
 *   | 场景 | 该在哪 |
 *   |---|---|
 *   | 群友说话 / 她想接话 | 群聊会话（要上下文、要连贯） |
 *   | 写日记 / 写群史 / 改代码 | **独立会话**（产出物才重要，不占对话） |
 *
 * ── 怎么做到的（2026-12-08 实证）────────────────────────────────────────────
 *
 *   ① `dsh-bnnbotbox` 的 `inject` 里声明了 `sessionController`
 *      （此前没声明 ⇒ `ctx.get()` 恒 undefined，误以为要改上游。
 *        实际是 cordis 的契约问题，见 dsh-cordis-host-runner/lib/index.js:627）
 *   ② 插件把服务挂到 `globalThis[Symbol.for('bnnbotbox.sessionController.v1')]`
 *   ③ 本模块通过该桥拿服务 → `createSession()` → 拿到**独立的 agent**
 *   ④ `agent.followup(message)` 投喂任务
 *   ⑤ 回合结束后 `agent.session.snapshotEvents(start)` + `finalAssistantOutput`
 *      收集正文（与 dsh-subagent 的 `captureLocalResult` 同一条路）
 *
 * ── 降级 ──────────────────────────────────────────────────────────────────
 *
 *   任何一环拿不到 → 返回 `{ ok: false, reason }`，调用方回落 `wakeTo`
 *   （行为退化成现在的样子，但不崩）。
 *
 * ── 2026-12-09 上游 1.13.50 适配 ────────────────────────────────────────────
 *
 *   上游在 1.13.50 立了**官方契约** `caps.runDetached(task)`，但同版明确写着
 *   「本版只立契约，未接真实现」—— 宿主返回 `{ok:false, reason:'unsupported'}`。
 *
 *   所以这里改成**先探官方、不行再走我们自己的 sessionController 桥**：
 *     · 上游将来接了真实现 ⇒ 自动切过去，我们这层桥自然退休；
 *     · 上游还是空壳 ⇒ `unsupported` 被识别并回落，行为与现在完全一致。
 *   判据取 `exec` 环境的 `env.caps.runDetached`，因为官方把它挂在能力包上。
 */

/** 官方 `caps.runDetached` 在不在（在 = 上游已提供契约实现）。 */
function officialOf(env) {
  try {
    const caps = env?.caps;
    if (caps && typeof caps.runDetached === 'function') return caps;
  } catch { /* ignore */ }
  return undefined;
}

/** 插件挂的桥 key（与 dsh-bnnbotbox/lib/index.js 保持一致）。 */
const SC_BRIDGE = Symbol.for('bnnbotbox.sessionController.v1');

/** 默认超时（10 分钟）—— 后台任务可能改代码、跑测试，比聊天久得多。 */
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/** 轮询间隔（收集输出的节奏）。 */
const POLL_MS = 400;

/**
 * 取桥上的 sessionController（拿不到返回 undefined）。
 *
 * @returns {object|undefined}
 */
function scOf() {
  try {
    const b = globalThis[SC_BRIDGE];
    const sc = b?.sc;
    if (sc && typeof sc.createSession === 'function') return sc;
  } catch { /* ignore */ }
  return undefined;
}

/**
 * 探测本机是否支持「后台任务」。
 *
 * 调用方可以先问一句，再决定要不要走这条路。
 *
 * @returns {{ ok: boolean, reason?: string }}
 */
export function canRunDetached(env) {
  // ① 官方能力优先（上游 1.13.50 起的契约）
  if (officialOf(env)) return { ok: true, via: 'official' };
  // ② 回落：我们自己的 sessionController 桥
  const sc = scOf();
  if (!sc) return { ok: false, reason: 'no-sessionController-bridge' };
  return { ok: true, via: 'bridge' };
}

/**
 * 在独立会话里跑一次任务。
 *
 * @param {object} env        hook env（用它的 dataRoot / 工作区）
 * @param {object} opts
 * @param {string} opts.task  要它做的事（自然语言）
 * @param {string} [opts.label]  简短标签，日志与诊断用
 * @param {number} [opts.timeoutMs]  超时（默认 10 分钟）
 * @param {string} [opts.cwd]  工作目录（默认取工作区根）
 * @returns {Promise<{ok:boolean, text?:string, reason?:string, ms?:number}>}
 */
export async function runDetached(env, opts = {}) {
  const t0 = Date.now();
  const task = String(opts.task ?? '').trim();
  const label = String(opts.label ?? 'detached');
  const timeoutMs = Math.max(5000, Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS);

  if (!task) return { ok: false, reason: 'empty-task' };

  // ── ⓪ 官方 caps.runDetached 优先 ─────────────────────────────────────
  //
  //   上游 1.13.50 的契约是「只立契约、未接真实现」：调用会返回
  //   { ok: false, reason: 'unsupported' } ⇒ 必须识别出来并回落，
  //   否则后台任务会全部变成"静默不执行"。
  const official = officialOf(env);
  if (official) {
    try {
      const r0 = await official.runDetached(task);
      if (r0 && r0.ok === true) return { ok: true, text: String(r0.text ?? ''), via: 'official' };
      if (r0 && String(r0.reason ?? '') !== 'unsupported') {
        // 官方真实现了但这次失败（空任务/超时等）——照实返回，不再重复跑一遍
        return { ok: false, reason: String(r0.reason ?? 'official-failed'), via: 'official' };
      }
      // reason === 'unsupported' → 上游还是空壳，走下面的自实现
    } catch { /* 官方实现抛错也当不支持，回落 */ }
  }

  const sc = scOf();
  if (!sc) return { ok: false, reason: 'no-sessionController-bridge' };

  // ── ① 建独立会话 ─────────────────────────────────────────────────────
  //
  // createSession() 返回 { agent, agentPreset }（见 dsh-api-session-controller:408）。
  // 传 cwd 而不是 workspaceId：后者需要 workspaceRegistry，
  // 而本扩展只需要「有个能跑的工作目录」，不强求挂到某个工作区下。
  let agent = null;
  let sessionId = '';
  try {
    const out = await sc.createSession({ cwd: String(opts.cwd ?? '').trim() || undefined });
    agent = out?.agent;
    sessionId = String(agent?.session?.id ?? agent?.id ?? out?.sessionId ?? '');
    if (!agent || typeof agent.followup !== 'function') {
      return { ok: false, reason: 'createSession-returned-no-agent' };
    }
  } catch (e) {
    return { ok: false, reason: 'create-failed: ' + String(e?.message ?? e).slice(0, 80) };
  }

  // ── ② 记下起点（只收这次的输出）─────────────────────────────────────
  let startIdx = 0;
  try {
    const ev = agent.session?.snapshotEvents?.();
    startIdx = Array.isArray(ev) ? ev.length : 0;
  } catch { startIdx = 0; }

  // ── ③ 投喂任务 ────────────────────────────────────────────────────────
  try {
    const { createUserMessage } = await import('@deepseek-ai/dsh-llm');
    const msg = createUserMessage({
      content: [{ type: 'text', text: task }],
      // source.kind 用 'user' 是最稳的（与 injectToPeer 同款）；
      // 不用自定义 kind 是为了避免宿主侧不认识而丢弃。
      source: { kind: 'user' },
    });
    agent.followup(msg);
  } catch (e) {
    return { ok: false, reason: 'followup-failed: ' + String(e?.message ?? e).slice(0, 80), sessionId };
  }

  // ── ④ 等回合结束 + 收输出 ─────────────────────────────────────────────
  //
  // 为什么不监听事件：subagent 那边用的是
  //   activation.handle.agent.session.snapshotEvents(...)
  // 纯轮询比挂监听稳（不会漏事件、不用管解绑），代价是多几次快照。
  // 判定「结束」：出现 turn/end 事件，或超时。
  const deadline = Date.now() + timeoutMs;
  let events = [];
  let ended = false;

  try {
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      try { events = agent.session?.snapshotEvents?.(startIdx) ?? []; } catch { events = []; }
      if (Array.isArray(events) && events.some((e) => String(e?.type ?? '').startsWith('turn/end'))) {
        ended = true;
        break;
      }
    }
  } catch { /* 收流失败就当超时处理 */ }

  // ── ⑤ 从事件流里提取正文 ──────────────────────────────────────────────
  let text = '';
  try {
    const mod = await import('@deepseek-ai/dsh-subagent');
    if (typeof mod.finalAssistantOutput === 'function') {
      const parts = mod.finalAssistantOutput(events) ?? [];
      text = parts
        .map((p) => (typeof p === 'string' ? p : (p?.text ?? '')))
        .join('')
        .trim();
    }
  } catch { /* 拿不到就用下面的兜底 */ }

  // 兜底：自己扫 text-delta（与 llm 收流同款口径）
  if (!text) {
    try {
      for (const e of events) {
        const d = e?.data ?? e;
        if (d && d.type === 'text-delta' && typeof d.text === 'string') text += d.text;
      }
      text = text.trim();
    } catch { /* ignore */ }
  }

  const ms = Date.now() - t0;
  if (!ended && !text) {
    return { ok: false, reason: 'timeout', sessionId, ms };
  }
  return { ok: true, text: text.slice(0, 8000), sessionId, ms };
}

export default { runDetached, canRunDetached };
