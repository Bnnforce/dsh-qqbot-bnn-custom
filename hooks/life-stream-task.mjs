/**
 * life-stream-task — 生活流 tick（R7 Stage 2，2026-11-26）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 每小时跑一次，给每个群记一条「她此刻在做什么」。
 *
 *   ⚠️ 关键：**绝不推送**。只落本地文件，供心跳时引用。
 *      推送会变成刷屏噪音，那不是陪伴，是骚扰。
 *
 *   ⚠️ 零 LLM：每小时 ×24 ×N群 的调用量不可接受，全部模板生成。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { appendFileSync, mkdirSync, readdirSync } from 'node:fs';
import { appendLogRotating } from '../lib/log-rotate.mjs';
import { join } from 'node:path';

import { registerWithFallback } from './zz-central-scheduler.mjs';
import { EXT_DATA } from '../lib/pack-paths.mjs';
import { pickActivity } from '../lib/life-stream/pick.mjs';
import { renderActivity } from '../lib/life-stream/render.mjs';
import { appendLifeLog, recentKinds, msSinceLastEntry, todayCount } from '../lib/life-stream/store.mjs';
import { readLifeStreamConfig, inActiveHours, runtimeConfigRoot } from '../lib/io/runtime-config.mjs';
import { canSend as ledgerCanSend, recordSend as ledgerRecord } from '../lib/io/send-ledger.mjs';
import { join as joinPath } from 'node:path';
// ★ 2026-11-30 场景（scenario）：可选增强。没有场景数据时完全退回旧行为。
import { listScenarios, readMeta } from '../lib/scenario/store.mjs';
import { pickScene } from '../lib/scenario/pick.mjs';
import { renderFrag } from '../lib/scenario/render.mjs';

const name = 'life-stream-task';

/**
 * 选当前用哪个场景。
 *
 * 优先级：
 *   ① 环境变量 `BNN_SCENARIO`（显式指定，多场景共存时用）
 *   ② 工作区里**只有一个**可用场景 → 用它
 *   ③ 多个场景且没指定 → 不用场景（避免随机挑一个导致行为不确定）
 *   ④ 一个都没有 → 空串（退回旧模板）
 *
 * 为什么要「多个时不猜」：场景决定她住在哪个世界，猜错比不用更糟。
 *
 * @returns {string}
 */
function pickSceneName() {
  try {
    const explicit = String(process.env.BNN_SCENARIO || '').trim();
    if (explicit) return explicit;
    const list = listScenarios();
    return list.length === 1 ? list[0] : '';
  } catch { return ''; }
}

/** 每小时一次。 */
const FALLBACK_MS = 3600_000;

/**
 * 最小写入间隔：50 分钟。
 *
 * ★ 2026-11-30（D 项）：正常节律是 1 小时一条，但「启动即跑 + 引擎也立刻调」
 *   会挨着写两条。留 10 分钟余量（60-50）既能挡住重复，又不会误杀正常节律
 *   （引擎抖动导致 55 分钟就跑一次的合法情况仍然放行）。
 */
/**
 * 最小间隔的**兜底默认值**。
 *
 * ★ 2026-12-01 改：原来这里是写死的 50 分钟，而 tick 间隔是 60 分钟
 *   ⇒ 每次 tick 都超过 50 分钟，**去重永不触发**（形同虚设）。
 *   现在优先读配置 lifeStreamMinGapMin（默认 90），只有读不到才用这个值。
 */
const MIN_GAP_MS_FALLBACK = 90 * 60_000;

/** DSH_HOME（插件数据根，用于读情绪状态文件，避免硬编码绝对路径）。 */
const DSH_HOME = process.env.DSH_HOME
  || join(process.env.HOME || '/data/data/com.dsharnessmobile.shell/files/home', '.dsh');

/** 情绪状态文件（插件写，我们只读）。 */
const MOOD_FILE = join(DSH_HOME, 'data', 'dsh-anti-ai-persona', 'state', 'mood-axes.json');

function diag(event, data = {}) {
  try {
    const file = join(EXT_DATA, 'life-stream-diag.log');
    mkdirSync(EXT_DATA, { recursive: true });
    // ⚠️ 2026-12-01 修：第三个参数是 **maxBytes**，原来传的是 'utf8'
    //   ⇒ `st.size >= 'utf8'` 恒为 false ⇒ 日志永不轮转（实测写到 558KB 还没转）。
    appendLogRotating(file, JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n', 256 * 1024);
  } catch { /* 日志失败不影响主流程 */ }
}

/** 读当前情绪状态（失败回落中性，不回落 0 —— 0 会让"读失败"伪装成"在睡觉"）。 */
async function readMood() {
  const NEUTRAL = { mood: 0.5, energy: 0.6 };
  try {
    const { readFileSync } = await import('node:fs');
    const raw = readFileSync(MOOD_FILE, 'utf8');
    const j = JSON.parse(raw);
    return {
      mood: Number.isFinite(Number(j?.mood)) ? Number(j.mood) : NEUTRAL.mood,
      energy: Number.isFinite(Number(j?.energy)) ? Number(j.energy) : NEUTRAL.energy,
    };
  } catch {
    return { ...NEUTRAL };
  }
}

/** 列出所有群（从存档目录推断，避免依赖 msg-history 的 7 天限制）。 */
function listGroups() {
  const root = join(EXT_DATA, 'msg-archive');
  try {
    return readdirSync(root)
      .filter((d) => d.startsWith('group_'))
      .map((d) => d.replace(/^group_/, ''));
  } catch {
    return [];
  }
}

export async function run(env) {
  const tick = async () => {
    try {
      const now = Date.now();
      const mood = await readMood();
      const groups = listGroups();
      if (!groups.length) return;

      // ★★ 2026-12-01 新增：读**运行时配置**（主人实测：配置写了全都不生效）
      //
      //   项目里有两套人格配置，扩展包以前只读「结构配置」（4 个键），
      //   而所有生活流限制都在 botbox 的「运行时配置」里（25 个键）。
      //   ⇒ 配置写「每天 3 条」，实测发了 16 条。
      const cfg = readLifeStreamConfig();
      if (!cfg.enabled) {
        diag('skip-disabled', { reason: 'lifeStreamEnabled=false' });
        return;
      }
      // 时段限制（支持跨零点）。配置写 8-24，凌晨就不该发。
      if (!inActiveHours(cfg, now)) {
        diag('skip-hours', { hour: new Date(now).getHours(), from: cfg.hoursFrom, to: cfg.hoursTo });
        return;
      }
      const minGapMs = cfg.minGapMin > 0 ? cfg.minGapMin * 60_000 : MIN_GAP_MS_FALLBACK;

      let wrote = 0;
      let skipped = 0;
      for (const gid of groups) {
        try {
          // ★★ 2026-11-30（D 项）：**最小间隔去重**。
          //
          //   实测事故：19:21:15 一条 rest、19:21:30 一条 idle_think，15 秒两条。
          //   原因是本函数开头有 `await tick()`（启动即跑一次，为了补上错过的整点），
          //   而任务中心引擎重启/热重载时也会立刻调一次 ⇒ 两次 tick 挨着执行，
          //   各自写一条，日志里就成了「躺下了」紧跟着「懒得动」自相矛盾。
          //
          //   这里加一道**跨重启也有效**的闸门：读该群今天最后一条的时间戳，
          //   距现在不足 MIN_GAP_MS 就跳过。
          //   ✅ 不依赖内存状态 ⇒ 重启后仍然生效（内存去重对「重启即跑」无效）。
          //   ⚠️ 只挡「太密」，不挡「正常的一小时一条」。
          const sinceLast = msSinceLastEntry(gid, now);
          if (sinceLast !== null && sinceLast < minGapMs) {
            skipped += 1;
            continue;
          }
          // ★ 2026-12-01 新增：**每群每天上限**（配置 lifeStreamDailyMax，默认 3）。
          //   原来这个配置写在那里但代码从不读 ⇒ 实测一天发了 16 条（配置写 3）。
          if (cfg.dailyMax > 0 && todayCount(gid, now) >= cfg.dailyMax) {
            skipped += 1;
            continue;
          }
          // ★★ 2026-12-01 新增：**跨链共享配额**。
          //
          //   四条主动链（心跳/own-time/生活流/roam）各记各的账，
          //   单群上限 = 5+4+3+1 ≈ 10 条/天，而群里真人只有 6 条 ——
          //   「机器人比群友话还多」就是这么来的。
          //
          //   现在发之前先问账本：「这个群今天总共还剩多少额度？」
          //   总预算 8 条/群/天，与本链自己的 dailyMax **取小**。
          const gate = ledgerCanSend({
            stateRoot: joinPath(runtimeConfigRoot(), 'state'),
            gid,
            now,
            dailyTotal: 8,
            chainMax: cfg.dailyMax,
          });
          if (!gate.allowed) {
            skipped += 1;
            diag('skip-quota', { gid: gid.slice(0, 8), used: gate.used, limit: gate.limit, reason: gate.reason });
            continue;
          }
          const recent = recentKinds(gid, 3);
          const hasHistory = recent.length > 0;
          const kind = pickActivity({ mood, hasHistory }, now, recent);
          let detail = renderActivity(kind, mood, now);
          // ★★ 2026-11-30 场景增强（scenario）：
          //   有场景数据时，优先用「她在哪儿 + 想起了谁」替换纯模板句。
          //   为什么放在 renderActivity 之后而不是替换它：
          //     ① 场景是**可选**的 —— 没场景的人照样能跑（退回旧模板）
          //     ② 场景句回答「空间与人」，模板句回答「她的状态」，两者互补，不是替换关系
          //   失败关闭：任何异常都保留原 detail，绝不让一句场景把整条生活流弄丢。
          try {
            const sceneName = pickSceneName();
            if (sceneName) {
              const meta = readMeta(sceneName);
              const hour = new Date(now).getHours();
              const seed = `${gid}|${hour}`;
              const frag = pickScene({ name: sceneName, seed, hour, slots: meta?.slots, includePeople: true });
              const sceneLine = renderFrag(frag, seed);
              if (sceneLine) detail = sceneLine;
            }
          } catch { /* 场景失败保留原模板句 */ }
          if (!detail) continue;
          // ★ 2026-11-26 再修（R7 修复被回退了）：
                    //   ① 字段名必须是 activity（store 的 normalizeEntry 只认它，用 kind 会被拒写）
                    //   ② 必须带 mood，否则 clamp01(undefined) 让情绪永远是 0（假数据）
                    const ok = appendLifeLog(gid, { at: now, activity: kind, detail, mood });
          if (ok) {
            wrote += 1;
            // 记账：让其他三条链知道这个群今天已被生活流占了额度
            ledgerRecord(joinPath(runtimeConfigRoot(), 'state'), gid, 'life-stream', now);
          }
        } catch { /* 单群失败不影响其他 */ }
      }
      if (wrote > 0) diag('tick', { groups: groups.length, wrote, mood });
    } catch (e) {
      diag('failed', { err: e instanceof Error ? e.message : String(e) });
    }
  };

  // 启动即跑一次（重启后补上错过的整点）
  await tick();

  registerWithFallback('life-stream-task', () => tick(), {
    env, fallbackMs: FALLBACK_MS, label: 'life-stream-task', meta: { id: 'ext-life-stream' },
  });
}

export default { name, run };
