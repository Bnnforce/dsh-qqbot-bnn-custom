/**
 * instance-ns — 实例命名空间（settingsNs）的唯一解析入口。
 *
 * ★★ 2026-11-30 新增（可扩展性修复）：
 *
 *   原来 9 处在代码里写死了 `'im-qqbot-2'`（散在 7 个文件）。后果：
 *     · 换实例名（比如改成 im-qqbot-3）→ 这些地方**静默**指向不存在的 ns
 *     · 加第二个 bot 实例 → 所有卡片/命令都追到第一个实例的设置上（串号）
 *     · 移植到别人的部署 → 到处都是别人的实例名
 *   而它们绝大多数只是「拿不到 ctx 时的兜底」，本不该有具体值。
 *
 *   本模块提供统一的解析顺序，**兜底改成动态发现**（读 qqbot-settings 目录里唯一的那份），
 *   实在发现不了才退回旧字面量（保证行为不比以前差）。
 *
 * ── 用法 ────────────────────────────────────────────────────────────────
 *   import { resolveNs } from '../lib/instance-ns.mjs'
 *   const ns = resolveNs(ctx)          // 卡片/命令：从 ctx 里挖
 *   const ns = resolveNs(env)          // hook：env.caps / env.config
 *   const ns = resolveNs()             // 无上下文：动态发现或环境变量
 *
 * ── 纪律 ────────────────────────────────────────────────────────────────
 *   · **纯函数 + 只读**，不写盘、不抛错
 *   · 任何一步失败就降级到下一步，最差返回历史字面量
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/** 历史兜底值（仅在动态发现全失败时使用，保证行为不比以前差）。 */
export const LEGACY_NS = 'im-qqbot-2';

/** 进程内缓存（目录扫描结果；配置目录不会频繁变）。 */
let __discovered;
let __discoveredAt = 0;
const DISCOVER_TTL_MS = 60_000;

/**
 * 从 qqbot-settings/<profile>/ 目录里发现实例名。
 *
 * 选「最近修改的那份」——用户的活跃实例通常就是它。
 * 只有一份时直接用它。
 *
 * @returns {string} 实例名；发现不到返回空串
 */
export function discoverNs() {
  const now = Date.now();
  if (__discovered !== undefined && now - __discoveredAt < DISCOVER_TTL_MS) return __discovered;
  const out = (() => {
    try {
      const envNs = String(process.env.QQBOT_SETTINGS_NS || '').trim();
      if (envNs) return envNs;
      const home = process.env.HOME || homedir();
      const root = join(home, '.dsh', 'qqbot-settings');
      if (!existsSync(root)) return '';
      // 各 profile 目录下的 *.json（排除 .bak / writer）
      const found = [];
      for (const prof of readdirSync(root)) {
        const dir = join(root, prof);
        try {
          for (const f of readdirSync(dir)) {
            if (!f.endsWith('.json')) continue;
            if (f.includes('.bak') || f.includes('.writer')) continue;
            found.push(f.replace(/\.json$/, ''));
          }
        } catch { /* 这个 profile 读不了就跳过 */ }
      }
      const uniq = [...new Set(found)];
      // 只有一份 → 就是它；多份 → 优先 im-qqbot 系列（主账号约定）
      if (uniq.length === 1) return uniq[0];
      if (uniq.length > 1) {
        const main = uniq.find((n) => n === 'im-qqbot');
        if (main) return main;
        return uniq.sort()[0];
      }
      return '';
    } catch {
      return '';
    }
  })();
  __discovered = out;
  __discoveredAt = now;
  return out;
}

/**
 * 统一解析实例名。
 *
 * 优先级：
 *   ① 上下文里显式带的（caps.settingsNs / settingsNs / config.settingsNs）
 *   ② 环境变量 QQBOT_SETTINGS_NS
 *   ③ 目录动态发现
 *   ④ 历史字面量
 *
 * @param {object} [ctxOrEnv] 卡片 ctx 或 hook env（两者字段名不同，都兼容）
 * @returns {string}
 */
export function resolveNs(ctxOrEnv) {
  try {
    const c = ctxOrEnv || {};
    const caps = c.caps || {};
    const candidates = [
      caps.settingsNs,
      c.settingsNs,
      c.config && c.config.settingsNs,
      c.instanceNs,
    ];
    for (const v of candidates) {
      const s = String(v || '').trim();
      if (s) return s;
    }
  } catch { /* 落到下一步 */ }
  const envNs = String(process.env.QQBOT_SETTINGS_NS || '').trim();
  if (envNs) return envNs;
  const found = discoverNs();
  if (found) return found;
  return LEGACY_NS;
}

export default { resolveNs, discoverNs, LEGACY_NS };
