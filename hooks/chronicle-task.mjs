/**
 * chronicle-task — 群共同经历（R7 Stage 1，2026-11-26）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 每天跑一次，把「够格成为共同记忆」的事件提取出来。
 *
 *   够格判定是纯算法（lib/chronicle/extract.mjs），零 LLM：
 *     参与 ≥3 人 +40 / 持续 ≥30 分钟 +30 / 情绪高点 +30，总分 ≥60。
 *
 *   LLM 只在「写编年史叙事」时用，且**每群每周最多 1 次**（节流在本 hook 负责）。
 *   ⚠️ LLM 返回 null 时**绝不调用 writeChronicle** —— 会让旧版被清空。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { appendLogRotating } from '../lib/log-rotate.mjs';
import { join } from 'node:path';

import { registerWithFallback } from './zz-central-scheduler.mjs';
import { EXT_DATA } from '../lib/pack-paths.mjs';
import { extractEventsDetailed } from '../lib/chronicle/extract.mjs';
import { appendEvents, readEvents, writeChronicle, readChronicle } from '../lib/chronicle/store.mjs';
import { buildChroniclePrompt, buildChronicleSystem, sanitizeChronicleText } from '../lib/chronicle/narrative.mjs';
import { writeJsonAtomic, readJsonSafe } from '../lib/pure/atomic.mjs';
import { callHostLlm } from '../lib/pure/llm-call.mjs';

const name = 'chronicle-task';

/** 每天一次（低峰）。 */
const FALLBACK_MS = 24 * 3600_000;

/** 编年史重写节流：每群每周最多 1 次。 */
const REWRITE_INTERVAL_MS = 7 * 24 * 3600_000;

/** 节流状态文件。 */
const STATE_FILE = join(EXT_DATA, 'chronicle-state.json');

/** 至少累积多少条事件才值得重写叙事。 */
const MIN_EVENTS_TO_REWRITE = 3;

function diag(event, data = {}) {
  try {
    const file = join(EXT_DATA, 'chronicle-diag.log');
    mkdirSync(EXT_DATA, { recursive: true });
    appendLogRotating(file, JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n', 256 * 1024);
  } catch { /* 日志失败不影响主流程 */ }
}

/** 读某群某天的消息（优先长期存档，回落 msg-history）。 */
function readDayMessages(gid, dateStr) {
  const candidates = [
    join(EXT_DATA, 'msg-archive', `group_${gid}`, `${dateStr}.jsonl`),
    join(EXT_DATA, '..', '..', '.qqbot', 'msg-history', `group_${gid}`, `${dateStr}.jsonl`),
  ];
  for (const f of candidates) {
    if (!existsSync(f)) continue;
    try {
      const raw = readFileSync(f, 'utf8');
      const out = [];
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try { out.push(JSON.parse(line)); } catch { /* 跳过坏行 */ }
      }
      if (out.length) return out;
    } catch { /* 试下一个 */ }
  }
  return [];
}


function ymdOf(ms) {
  const d = new Date(Number(ms) || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function run(env) {
  const tick = async () => {
    try {
      const now = Date.now();
      const dateStr = ymdOf(now);

      // 动态导入 readdirSync（避免顶层 require 在 ESM 里不可用）
      const { readdirSync } = await import('node:fs');
      let groups = [];
      try {
        groups = readdirSync(join(EXT_DATA, 'msg-archive'))
          .filter((d) => d.startsWith('group_'))
          .map((d) => d.replace(/^group_/, ''));
      } catch { /* 无存档 */ }
      if (!groups.length) { diag('skip', { reason: 'no-archive' }); return; }

      const state = readJsonSafe(STATE_FILE, { rewrite: {} }) || { rewrite: {} };
      if (!state.rewrite) state.rewrite = {};

      let extracted = 0;
      let qualified = 0;
      let rewritten = 0;

      for (const gid of groups) {
        try {
          // ★ 2026-12-07：没有当天消息也要继续 —— 否则「补写编年史」永远等不到时机
          //   （原来的 continue 让这种群连每周重写的机会都没有）。
          const messages = readDayMessages(gid, dateStr);

          // ① 纯算法提取（零 LLM）
          const { events, stats } = extractEventsDetailed(messages, { date: dateStr });
          extracted += events.length;
          const ok = events.filter((e) => e.qualified === true);
          qualified += ok.length;

          if (ok.length) appendEvents(gid, ok);
          if (!messages.length) diag('no-messages-today', { gid: gid.slice(0, 8) });
          if (stats?.warnings?.length) diag('extract-warn', { gid: gid.slice(0, 8), warnings: stats.warnings.slice(0, 3) });

          // ② 每周最多重写一次编年史
          const lastAt = Number(state.rewrite[gid]) || 0;
          if (now - lastAt < REWRITE_INTERVAL_MS) continue;

          const all = readEvents(gid);
          if (all.length < MIN_EVENTS_TO_REWRITE) continue;

          const oldText = readChronicle(gid);
          const narrative = await generateNarrative(env, gid, all);
          // ★ 关键：null 时绝不 writeChronicle（否则旧版被清空）
          if (narrative === null || !String(narrative).trim()) {
            diag('narrative-skip', { gid: gid.slice(0, 8), reason: 'empty-or-failed', keepOld: Boolean(oldText) });
            continue;
          }

          if (writeChronicle(gid, narrative)) {
            state.rewrite[gid] = now;
            rewritten += 1;
          }
        } catch (e) {
          diag('group-failed', { gid: gid.slice(0, 8), err: e instanceof Error ? e.message : String(e) });
        }
      }

      if (rewritten > 0) writeJsonAtomic(STATE_FILE, state);
      if (extracted > 0) diag('tick', { date: dateStr, groups: groups.length, extracted, qualified, rewritten });
    } catch (e) {
      diag('failed', { err: e instanceof Error ? e.message : String(e) });
    }
  };

  await tick();

  registerWithFallback('chronicle-task', () => tick(), {
    env, fallbackMs: FALLBACK_MS, label: 'chronicle-task', meta: { id: 'ext-chronicle' },
  });
}

/**
 * 生成编年史叙事。
 * ⚠️ 调用方必须处理 null —— 返回 null 表示失败，**不能因此清空旧版**。
 */
async function generateNarrative(env, gid, events) {
  try {
    // ★★ 2026-12-07 重写（真 bug）：
    //   原实现走 wakeTo 让宿主代写，然后**无条件 return null** —— 即使唤醒成功，
    //   正文也不会落到本地，于是 tick 永远 rewritten=0，编年史永远空转。
    //   现在直接调 LLM 生成 + sanitize 后返回，由调用方 writeChronicle 落盘。
    const prompt = buildChroniclePrompt(gid, events);
    const raw = await callHostLlm(env, {
      system: buildChronicleSystem(),
      prompt,
      maxTokens: 800,
      timeoutMs: 30_000,
      tag: 'chronicle',
    });
    if (!raw) {
      diag('narrative-llm-empty', { gid: gid.slice(0, 8) });
      return null;
    }
    const text = sanitizeChronicleText(raw);
    if (!text || !String(text).trim()) {
      diag('narrative-empty-after-clean', { gid: gid.slice(0, 8) });
      return null;
    }
    diag('narrative-generated', { gid: gid.slice(0, 8), len: text.length });
    return text;
  } catch (e) {
    diag('narrative-throw', { gid: gid.slice(0, 8), err: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

export default { name, run };
