/**
 * points/config — 积分系统的全部参数（2026-11-17）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 设计红线（与 shop/config.mjs 同款）：
 *   ① 不允许硬编码本机路径 —— dataRoot 由调用方注入
 *   ② 不允许硬编码人格名 / 群 id
 *   ③ 所有时间口径统一走 timezone
 *
 * 经济参数已按实测校准（见 Bot/维护/积分方案-审查报告-20261117.md）：
 *   抽签期望 2.625（逐档计算验证）
 *   猜拳期望 0.333/次（赢1/3×2 + 平1/3×0 + 输1/3×−1）
 *   全勤日产出 14.29 / 常见 7.63 / 最低 5.00
 *   定价 8/14/25 → 常见买基础净 −0.37、全勤买常规净 +0.29（双最优）
 * ═══════════════════════════════════════════════════════════════════════════
 */

export const DEFAULT_POINTS_CONFIG = {
  enabled: true,

  // ── 时间 ──
  /**
   * 所有「每日」口径的时区。
   *
   * ═══════════════════════════════════════════════════════════════════════
   * ★★ 积分系统**没有**「每日重置」定时任务 —— 也不需要（2026-12-08 确认）
   *
   *   全部是**惰性判定（lazy reset）**：每次读写时把「档案里存的 dateKey」
   *   与「当前时区的 dateKey」比一次，不等就当新的一天算。
   *
   *   实现集中在两处：
   *     · lib/points/earn.mjs 的 todayStatus()  —— 统一状态视图
   *     · lib/points/earn.mjs 的各个 fromXxx() —— 写入时各自判断
   *
   *   落到数据上是这几个字段：
   *     checkin.lastDate        'YYYY-MM-DD'
   *     fortune.lastDateKey     'YYYY-MM-DD'
   *     pairing.lastDateKey     'YYYY-MM-DD'  + awardedToday 计数
   *     dailyPlay.date          'YYYY-MM-DD'  + byGame 计数（猜拳/骰子）
   *
   *   为什么不用定时任务：
   *     ✅ 不用在零点跑东西，省一次唤醒
   *     ✅ 进程重启/休眠/错过零点都不会漏重置
   *     ✅ 测试可以直接把 nowMs 往前拨一天来验证（已实测跨天）
   *     ⚠️ 档案里会留着昨天的旧值 —— 下次写入时自然覆盖，不影响正确性
   *
   *   唯一要注意：**日期键必须用同一个时区算**。这里统一用这个字段，
   *   换时区等于换日界，改之前想清楚。
   * ═══════════════════════════════════════════════════════════════════════
   */
  timezone: 'Asia/Shanghai',

  // ── 获取：签到 ──
  checkinPoints: 5,

  // ── 获取：抽签（score 1-10 → 积分）──
  /** index = score，数组 [0] 占位不用。期望值 2.625。 */
  fortunePoints: [0, 0, 0, 1, 1, 2, 3, 3, 4, 5, 5],
  //              ↑1↑2↑3↑4↑5↑6↑7↑8↑9↑10
  // score:       1→0  2→0  3→1  4→1  5→2  6→3  7→3  8→4  9→5  10→5

  // ── 获取：猜拳 ──
  rpsWinPoints: 2,
  rpsTiePoints: 0,
  rpsLosePoints: -1,
  /** 输了最多扣到 0（不允许负余额）。 */
  rpsAllowNegative: false,

  // ── 获取：骰子 ──
  dicePoints: 1,

  // ── 限次（每个玩法每天最多几次有分）──
  perGameDailyCap: 5,
  /**
   * ★ 2026-12-08 新增：结缘每天**前几次**给分。
   *
   * 主人 2026-12-02 定：「一天只能结一个人太奇怪了，可以再次结缘，但积分获取只有三次」。
   * 原来这个 3 是写死在 earn.mjs 里的魔法数字，取不到也改不了；
   * 现在挪到配置里，和 perGameDailyCap 并列。
   */
  pairingDailyAwardMax: 3,
  /**
   * 同一玩法两次得分之间的冷却。
   * ★ 2026-11-17 主人明确：「不限制分数上限，只限制拿分次数，每个玩法 5 次上限」
   *   → 冷却默认设为 0（即**不启用**）。保留这个字段是为了将来真需要时能开。
   */
  playCooldownMs: 0,

  // ── 上限 ──
  /** ledger 保留条数。 */
  maxLedger: 100,
  /** 排行榜显示条数。 */
  leaderboardSize: 5,
  leaderboardEnabled: true,

  // ── 隐私 ──
  /** 余额是否只对自己可见（默认是）。 */
  balancePrivate: true,

  // ── 存档 ──
  stateVersion: 1,
};

/** 深合并（只一层）。 */
export function mergePointsConfig(base = DEFAULT_POINTS_CONFIG, override = {}) {
  const out = { ...base };
  for (const [k, v] of Object.entries(override || {})) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = { ...base[k], ...v };
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** 校验配置（返回错误列表）。 */
export function validatePointsConfig(cfg) {
  const errs = [];
  if (!cfg || typeof cfg !== 'object') return ['config 不是对象'];
  const int = (k, min) => {
    const v = cfg[k];
    if (!Number.isInteger(v) || v < min) errs.push(`${k} 必须是非负整数`);
  };
  int('checkinPoints', 0);
  int('dicePoints', 0);
  int('perGameDailyCap', 1);
  int('pairingDailyAwardMax', 0);
  if (!Array.isArray(cfg.fortunePoints) || cfg.fortunePoints.length !== 11) {
    errs.push('fortunePoints 必须是长度 11 的数组（index 0 占位）');
  } else if (cfg.fortunePoints.some((x) => !Number.isInteger(x) || x < 0)) {
    errs.push('fortunePoints 元素必须是非负整数');
  }
  return errs;
}

/** score(1-10) → 积分。 */
export function fortunePointsOf(cfg, score) {
  const s = Math.max(1, Math.min(10, Math.floor(Number(score) || 0)));
  const arr = cfg?.fortunePoints;
  if (!Array.isArray(arr) || arr.length < 11) return 0;
  return Math.max(0, Number(arr[s]) || 0);
}
