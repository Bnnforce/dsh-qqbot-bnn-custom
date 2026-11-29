/**
 * relation-dims-task — 关系三维补算（R7 Stage 3 接入，2026-11-26）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么不在入站里算：
 *
 *   官方契约明确写着「**入站是热路径**，两个挂点每条消息都跑一遍，
 *   别在这儿发消息、打接口、做长任务」。三维计算要遍历全表，
 *   放进 onInbound 会拖慢每条消息。
 *
 *   所以：inbound 只做最轻的「累计互动次数」，三维在这里定时补算。
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 补算内容：给每条 pair 记录加上
 *   · closeness（亲近度）
 *   · sync（默契度）
 *   · tension（张力，含时间衰减）
 *
 * 幂等：已有三维且无新互动时跳过，不重复写。
 */
import { appendFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { registerWithFallback } from './zz-central-scheduler.mjs';
import { EXT_DATA } from '../lib/pack-paths.mjs';
import { readPairs, writePairs } from '../lib/pair-relation/store.mjs';
import { dimsOf } from '../lib/pair-relation/dims.mjs';

const name = 'relation-dims-task';

/** 每 6 小时算一次（关系变化慢，不需要高频）。 */
const FALLBACK_MS = 6 * 3600_000;

function diag(event, data = {}) {
  try {
    const file = join(EXT_DATA, 'relation-dims.log');
    mkdirSync(EXT_DATA, { recursive: true });
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n', 'utf8');
  } catch { /* 日志失败不影响主流程 */ }
}

/** 列出所有有关系的群。 */
function listGroups() {
  const root = join(EXT_DATA, 'pair-relations');
  try {
    return readdirSync(root)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''));
  } catch {
    return [];
  }
}

export async function run(env) {
  const tick = async () => {
    try {
      const now = Date.now();
      const groups = listGroups();
      if (!groups.length) return;

      let updated = 0;
      let skipped = 0;
      let maxTension = 0;

      for (const gid of groups) {
        try {
          const pairs = readPairs(null, gid);
          if (!pairs || typeof pairs !== 'object') continue;

          let dirty = false;
          for (const key of Object.keys(pairs)) {
            const rel = pairs[key];
            if (!rel || typeof rel !== 'object') continue;

            // 幂等：已有三维且互动数没变 → 跳过（但要重算张力衰减）
            const lastInter = Number(rel.__interAt) || 0;
            const curInter = Number(rel.interactions) || 0;
            const hasDims = Number.isFinite(rel.closeness) && Number.isFinite(rel.sync);

            if (hasDims && lastInter === curInter && curInter > 0) {
              // 只做张力衰减（随时间变淡），不重算其余
              const d = dimsOf({ ...rel, updatedAt: rel.updatedAt || now }, now);
              if (Math.abs((Number(rel.tension) || 0) - d.tension) > 0.001) {
                rel.tension = d.tension;
                dirty = true;
              }
              skipped += 1;
              continue;
            }

            const d = dimsOf({ ...rel, updatedAt: now }, now);
            rel.closeness = d.closeness;
            rel.sync = d.sync;
            rel.tension = d.tension;
            rel.updatedAt = now;
            rel.__interAt = curInter;
            dirty = true;
            updated += 1;
            if (d.tension > maxTension) maxTension = d.tension;
          }

          if (dirty) writePairs(null, gid, pairs);
        } catch (e) {
          diag('group-failed', { gid: gid.slice(0, 8), err: e instanceof Error ? e.message : String(e) });
        }
      }

      if (updated > 0 || skipped > 0) {
        diag('tick', { groups: groups.length, updated, skipped, maxTension: Math.round(maxTension * 100) / 100 });
      }
    } catch (e) {
      diag('failed', { err: e instanceof Error ? e.message : String(e) });
    }
  };

  await tick();

  registerWithFallback('relation-dims-task', () => tick(), {
    env, fallbackMs: FALLBACK_MS, label: 'relation-dims-task', meta: { id: 'ext-relation-dims' },
  });
}

export default { name, run };
