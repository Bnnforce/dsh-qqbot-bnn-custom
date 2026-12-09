/**
 * people-memo-inject — 「群友小传」的上下文注入（2026-12-09 恢复）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么需要这个 hook，而不是照抄上游
 *
 *   上游 session-manager 里有一份小传注入（`qqbot:people-memo` 独立块），
 *   但它有两个前提现在不成立：
 *     ① 它**无条件注入**（不看时间）—— 实测 43 天前的「近期在改…」被当成现状；
 *     ② 它取行靠「最后两条」或语义 topN，**完全不看条目日期**。
 *   2026-12-08 就是因为这个把功能整个关掉的。
 *
 *   所以恢复时不能把开关打回 true 就完事 —— 得让注入本身有时效。
 *   本 hook 在 pre-step 做三件事：
 *     ① 只在 `enabled && autoInject` 时注入（默认两个都关）
 *     ② 只注入**当前发话人**的小传，且只带 topN 条
 *     ③ 时效分层：超龄丢弃 → 7~14 天加「（N 天前）」→ 其余原样
 *
 * ── 与上游注入的关系（重要，别重复注两遍） ────────────────────────────────
 *
 *   上游那份注入在 session-manager 里，**我们改不到**（人家在 node_modules）。
 *   它的开关是 `autoInject`：本 hook 只在 autoInject=true 时工作，
 *   而这时上游也会注 —— 会不会撞？
 *
 *   实测：上游那条来自 inbound 的 setPendingMemo，只在**有入站 QQ 消息**时才产生，
 *   而且 TTL 90 秒。本 hook 注入的是**同样内容的加时效版**，
 *   并用逐行指纹判重（同一行已经在上下文里就不再注）。
 *   所以最坏情况是多一次判重、不会出现两份内容。
 *
 *   ⚠️ 若将来上游加了时效，把本 hook 关掉即可（配置里 autoInject=false 就完全不动作）。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { readPeopleMemoConfig } from '../lib/people-memo/config.mjs';
import { readMemo, layeredLines } from '../lib/people-memo/store.mjs';
import { appendLogRotating } from '../lib/log-rotate.mjs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const name = 'people-memo-inject';

const SENDER_KEY = Symbol.for('qqbot.current-sender');
/** 已注入指纹：sessionId → `内容指纹`。内容不变就跳过，省掉每轮重复。 */
const injectedFp = new Map();

function diag(tag, data) {
  try {
    const dir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'data', 'dsh-anti-ai-persona');
    appendLogRotating(join(dir, 'people-memo-inject.log'),
      `${new Date().toISOString()} ${tag} ${JSON.stringify(data)}\n`, 'utf8');
  } catch { /* 日志失败不影响主链 */ }
}

/**
 * 取当前回合的「群 + 发话人」。
 *
 * 入站扩展（inbound/zz-current-sender.mjs）已把 `{scope, peerId, senderId, senderName, ts}`
 * 写进 globalThis Map；这里按 agent 的 session 反查出 peer，再去 Map 里取。
 *
 * @param {object} agent
 * @returns {{scope:string, peerId:string, senderId:string, senderName:string} | null}
 */
function currentSenderOf(agent) {
  try {
    const map = globalThis[SENDER_KEY];
    if (!(map instanceof Map)) return null;
    const sid = String(agent?.session?.id ?? '');
    const ch = agent?.ctx?.get?.('qqChannel');
    const mgr = ch?.manager;
    const rec = (sid && mgr?.findBySessionId?.(sid)) || mgr?.findByAgent?.(agent);
    if (!rec?.scope || !rec?.peerId) return null;
    const e = map.get(`${rec.scope}:${rec.peerId}`);
    if (!e || !e.senderId) return null;
    // TTL 15 分钟（与 guard 一致）：过期的是上一轮的残留，不该再拿来注入
    if (Date.now() - Number(e.ts ?? 0) > 15 * 60 * 1000) return null;
    return { scope: rec.scope, peerId: rec.peerId, senderId: String(e.senderId), senderName: String(e.senderName ?? '') };
  } catch { return null; }
}

export async function run(env) {
  const ctx = env?.ctx;
  if (!ctx?.on) return 'no-ctx';

  const handler = async (payload, next) => {
    const raw = await next();
    try {
      if (!raw || raw.kind !== 'enter' || !Array.isArray(raw.messages)) return raw;

      // ═══════════════════════════════════════════════════════════════════════
      // ① 先剔除**上游那份不看时间的注入**（`qqbot:people-memo`）。
      //
      //   上游 session-manager 里无条件注入，取行逻辑是「最后两条」或语义 topN，
      //   **完全不看条目日期** —— 43 天前的「近期在改…」就是这么被当成现状的。
      //   而它写在 node_modules 里，我们改不到（改了会被升级冲掉）。
      //
      //   所以：小传注入**统一由本 hook 负责**。
      //   上游那条一律在这里摘掉，再由下面按配置决定注不注、注什么。
      //   ⚠️ 不要图省事保留它 —— 留着就等于时效过滤白做，两份内容还会一起出现。
      // ═══════════════════════════════════════════════════════════════════════
      const UPSTREAM_KIND = 'qqbot:people-memo';
      let decision = raw;
      if (raw.messages.some((m) => String(m?.source?.kind ?? '') === UPSTREAM_KIND)) {
        const kept = raw.messages.filter((m) => String(m?.source?.kind ?? '') !== UPSTREAM_KIND);
        decision = { ...raw, messages: kept };
        diag('STRIP-UPSTREAM', { from: raw.messages.length, to: kept.length });
      }

      const cfg = readPeopleMemoConfig();
      if (cfg.enabled !== true || cfg.autoInject !== true) return decision;   // 开关关着 = 只摘上游，不增不注

      const agent = payload?.agent;
      const who = currentSenderOf(agent);

      // 非 QQ 会话（纯 web）：只有显式开了 injectInWeb 才注入主人那份
      let key = '';
      let label = '他';
      if (who) {
        if (who.scope === 'group') { key = who.senderId; label = who.senderName || '他'; }
        else if (who.scope === 'c2c') { key = who.senderId; label = who.senderName || '他'; }
      } else if (cfg.injectInWeb === true) {
        try {
          const owners = agent?.ctx?.get?.('qqChannel')?.manager?.config?.groupAdmin?.owners;
          const oid = Array.isArray(owners) ? String(owners[0] ?? '').trim() : '';
          if (oid) { key = oid; label = '主人'; }
        } catch { /* ignore */ }
      }
      if (!key) return decision;                       // 拿不到人 → 不注入

      const text = readMemo(key);
      if (!text) return decision;                      // 没小传 → 零成本

      const { lines, dropped } = layeredLines(text, {
        maxAgeDays: cfg.maxAgeDays,
        stalePrefixDays: cfg.stalePrefixDays,
        topN: cfg.topN,
      });
      if (!lines.length) return decision;

      // 逐行判重：已经在上下文里的行不再带（避免每轮重复）
      const seen = decision.messages
        .map((m) => {
          const c = m?.content;
          if (Array.isArray(c)) return c.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('');
          return String(c ?? '');
        })
        .join('\n');
      const fresh = lines.filter((l) => {
        const probe = l.replace(/^（\d+ 天前）/, '').slice(0, 24);
        return probe && !seen.includes(probe);
      });
      if (!fresh.length) return decision;

      const sid = String(agent?.session?.id ?? '') || 'nosid';
      const fp = sid + ':' + fresh.join('|');
      if (injectedFp.get(sid) === fp) return decision;

      decision.messages.push({
        role: 'user',
        id: `people-memo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        content: [{ type: 'text', text:
          `<system-reminder>\n[你记得的 ${label}：${fresh.join(' / ')}]\n</system-reminder>` }],
        source: { kind: 'qqbot:people-memo-ext', form: 'instructions' },
      });
      if (injectedFp.size > 200) injectedFp.clear();
      injectedFp.set(sid, fp);
      diag('INJECT', { key: key.slice(0, 8), count: fresh.length, dropped, chars: fresh.join('').length });
      return decision;
    } catch (e) {
      // 失败关闭：注入挂了绝不能影响对话
      diag('ERR', { msg: e instanceof Error ? e.message : String(e) });
      return decision;
    }
  };

  try {
    const off = ctx.on('agent/pre-step', handler, { prepend: false });
    if (typeof off === 'function' && typeof env?.registerDispose === 'function') env.registerDispose(off);
    diag('BOOT', { msg: 'people-memo-inject 已挂载' });
  } catch (e) {
    diag('BOOT-FAIL', { err: e instanceof Error ? e.message : String(e) });
    return 'no-hook';
  }
  return 'ok';
}

export default { name, run };
