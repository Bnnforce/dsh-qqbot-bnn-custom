/**
 * people-memo/config — 「群友小传」的开关与参数
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么有这个文件（2026-12-09 恢复）
 *
 *   小传 2026-12-08 被整个关掉，理由是「43 天前的条目被当成现状每轮注入」。
 *   2026-12-09 主人要求「拉回来，做好适配和开关」。
 *
 *   ⇒ 恢复时不能照原样搬回来，必须把当年判死它的两个毛病一起解决：
 *     ① **时效**：超过 maxAgeDays 的条目不注入；7 天以上的加「N 天前」
 *     ② **成本**：默认**不自动注入**（会话已有完整历史），改为她要查才查
 *
 *   所以这个文件提供三档开关：
 *     · enabled      —— 总开关（关了整个功能静默：工具拒绝、不注入）
 *     · autoInject   —— 是否自动把相关条目塞进上下文（默认 false）
 *     · maxAgeDays   —— 自动注入时的时效上限（默认 14 天）
 *
 * ── 配置来源优先级 ────────────────────────────────────────────────────────
 *   ① 环境变量 BNN_PEOPLE_MEMO_*（测试隔离 / 临时覆盖）
 *   ② {EXT_DATA}/people-memo-config.json（主人可手改，改完 ≤30 秒生效）
 *   ③ DEFAULT_CONFIG（本文件）
 *
 * ⚠️ 读失败一律回落默认值，绝不抛错 —— 开关读崩了等于功能全挂。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXT_DATA } from '../pack-paths.mjs';

/** 配置文件路径（主人可直接编辑）。 */
export const CONFIG_FILE = join(EXT_DATA, 'people-memo-config.json');

/**
 * 默认值。
 *
 * 每一项的取值理由：
 *   enabled=false            ← 恢复功能但默认**关着**。开了就要占上下文/占磁盘，
 *                               应该由主人在看到效果后主动打开，而不是默认替所有人打开。
 *   autoInject=false         ← 会话已有完整历史，小传只是补「她记不住的老事」，
 *                               需要时才查比每轮都塞更准、更省。
 *   maxAgeDays=14            ← 当年 43 天的条目被当成现状，14 天是「两周内还算近期」。
 *   stalePrefixDays=7        ← 7~14 天的加「N 天前」，让人知道那不是现状。
 *   topN=2                   ← 一次最多带 2 条；多了挤占上下文且没必要。
 *   maxPerDay=3              ← 上游同一人一天最多 3 条（沿用）。
 *   maxCharsPerLine=300      ← 单条上限（沿用上游）。
 */
export const DEFAULT_CONFIG = Object.freeze({
  /** 总开关。false = 工具一律拒绝、不注入、不落盘。 */
  enabled: false,

  /** 是否自动把相关条目注入上下文。false = 只有她调 people_memo 才看得到。 */
  autoInject: false,

  /** 自动注入的时效上限（天）。超过则不注入。 */
  maxAgeDays: 14,

  /** 超过这么多天加「（N 天前）」前缀。 */
  stalePrefixDays: 7,

  /** 自动注入时最多带几条。 */
  topN: 2,

  /** 同一人每天最多记几条。 */
  maxPerDay: 3,

  /** 单条小传的字数上限。 */
  maxCharsPerLine: 300,

  /** 群友能不能让她记**自己**（true = 能，只能记当前发话人）。 */
  guestCanWriteSelf: true,

  /** 删除：群友能不能删自己的？true = 能删自己的，别人的一律主人。 */
  guestCanDeleteSelf: true,

  /** 纯 web 会话（未绑定 QQ）要不要注入主人小传。 */
  injectInWeb: false,
});

const isBool = (v) => typeof v === 'boolean';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 布尔：环境变量认 1/0/true/false/on/off。 */
function envBool(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return undefined;
  if (['1', 'true', 'on', 'yes', 'y'].includes(s)) return true;
  if (['0', 'false', 'off', 'no', 'n'].includes(s)) return false;
  return undefined;
}

/** 非负有限数。 */
function nonNeg(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * 读配置。
 *
 * @returns {typeof DEFAULT_CONFIG}
 */
export function readPeopleMemoConfig() {
  const d = DEFAULT_CONFIG;
  let j = {};
  try {
    if (existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) j = parsed;
    }
  } catch { /* 坏了就全用默认 */ }

  const env = process.env;
  const pickBool = (key, envKey, fallback) => {
    const e = envBool(env[envKey]);
    if (e !== undefined) return e;
    return isBool(j[key]) ? j[key] : fallback;
  };
  const pickNum = (key, envKey, fallback, min = 0) => {
    const e = nonNeg(env[envKey]);
    if (e !== undefined) return Math.max(min, e);
    const v = nonNeg(j[key]);
    return v !== undefined ? Math.max(min, v) : fallback;
  };

  return {
    enabled: pickBool('enabled', 'BNN_PEOPLE_MEMO_ENABLED', d.enabled),
    autoInject: pickBool('autoInject', 'BNN_PEOPLE_MEMO_AUTO_INJECT', d.autoInject),
    maxAgeDays: pickNum('maxAgeDays', 'BNN_PEOPLE_MEMO_MAX_AGE_DAYS', d.maxAgeDays),
    stalePrefixDays: pickNum('stalePrefixDays', 'BNN_PEOPLE_MEMO_STALE_PREFIX_DAYS', d.stalePrefixDays),
    topN: pickNum('topN', 'BNN_PEOPLE_MEMO_TOP_N', d.topN),
    maxPerDay: pickNum('maxPerDay', 'BNN_PEOPLE_MEMO_MAX_PER_DAY', d.maxPerDay),
    maxCharsPerLine: pickNum('maxCharsPerLine', 'BNN_PEOPLE_MEMO_MAX_CHARS', d.maxCharsPerLine),
    guestCanWriteSelf: pickBool('guestCanWriteSelf', 'BNN_PEOPLE_MEMO_GUEST_WRITE', d.guestCanWriteSelf),
    guestCanDeleteSelf: pickBool('guestCanDeleteSelf', 'BNN_PEOPLE_MEMO_GUEST_DELETE', d.guestCanDeleteSelf),
    injectInWeb: pickBool('injectInWeb', 'BNN_PEOPLE_MEMO_INJECT_WEB', d.injectInWeb),
  };
}

/** 功能是否开着（各大分支的第一道判据）。 */
export function isPeopleMemoEnabled() {
  return readPeopleMemoConfig().enabled === true;
}

export default { CONFIG_FILE, DEFAULT_CONFIG, readPeopleMemoConfig, isPeopleMemoEnabled };
