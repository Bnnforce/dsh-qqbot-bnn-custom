/**
 * memo-freshness — 给「备忘 / 小传」注入前加时效过滤（2026-12-07）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么需要
 *
 *   上游 `memoForInject()` 的取值逻辑是「从后往前取，直到超过字数上限」——
 *   **完全没有时间判断**。实测本机 context-memo：
 *
 *     16 条全部注入，共 1133 字
 *     最旧一条 **42 天前**（2026-10-26）
 *
 *   后果：42 天前写的「近期在改 QQ bot 插件」会被当成**现在**的状态注入。
 *   群友小传同理（people-memo 里「2026-11-17 近期在改…」停在 17 天前）。
 *
 *   主人的原话是「它的信息注入是已经缺少时效性的」—— 说的就是这个。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 做法
 *
 *   不改上游（改了会被升级冲掉），在扩展包的出站侧做**注入前过滤**：
 *
 *     · 每条按「距今天数」分档
 *     · 超过 FRESH_DAYS 的**不注入**（默认 14 天）
 *     · 7-14 天的加「（N 天前）」前缀，让人知道那不是现状
 *     · 7 天内的原样注入
 *
 *   为什么是 14 天：比「两周」符合直觉；而且实测 12-01 之后的内容才有近期价值。
 *   阈值可调（见 DEFAULT_MAX_AGE_DAYS）。
 * ═══════════════════════════════════════════════════════════════════════════
 */

/** 超过这么多天的条目不再注入。 */
export const DEFAULT_MAX_AGE_DAYS = 14;

/** 超过这么多天的条目加「N 天前」前缀。 */
export const STALE_PREFIX_DAYS = 7;

const DAY_MS = 86400_000;

/**
 * 从一行备忘文本里抠出日期。
 *
 * 已知格式（实测自 context-memo / people-memo）：
 *   「2026/10/26 18:51:43 | 内容」    ← context-memo 的 toLocaleString 结果被写进 text
 *   「2026-11-17 近期在改…」           ← people-memo 的 `- YYYY-MM-DD 事件`
 *   「12-07早主人一直念…」              ← 简写（无年份，按当年补）
 *
 * @param {string} text
 * @param {number} [nowMs]
 * @returns {number} 毫秒时间戳；解析不出返回 0
 */
export function parseMemoDate(text, nowMs = Date.now()) {
  const s = String(text || '');
  const now = new Date(nowMs);
  const thisYear = now.getUTCFullYear();

  // ① 2026/10/26 或 2026-10-26
  let m = s.match(/(20\d{2})[/-](\d{1,2})[/-](\d{1,2})/);
  if (m) {
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isFinite(t) ? t : 0;
  }

  // ② 12-07（无年份）→ 补当前年；若算出来比现在还晚 1 天以上，说明是去年
  m = s.match(/(?:^|[^\d])(\d{1,2})-(\d{1,2})(?![\d])/);
  if (m) {
    const mo = Number(m[1]);
    const d = Number(m[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      let t = Date.UTC(thisYear, mo - 1, d);
      if (t - nowMs > DAY_MS) t = Date.UTC(thisYear - 1, mo - 1, d);
      return t;
    }
  }
  return 0;
}

/**
 * 过滤一组备忘行，返回可注入的部分。
 *
 * @param {Array<{text:string, at?:number}>} items 按时间升序
 * @param {{maxAgeDays?:number, nowMs?:number, withPrefix?:boolean}} [opts]
 * @returns {{kept:Array<{text:string, ageDays:number, prefixed:boolean}>, dropped:number, oldestKeptDays:number}}
 */
export function filterFresh(items, opts = {}) {
  const maxAge = Number.isFinite(opts.maxAgeDays) ? opts.maxAgeDays : DEFAULT_MAX_AGE_DAYS;
  const now = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const withPrefix = opts.withPrefix !== false;

  const kept = [];
  let dropped = 0;
  let oldestKeptDays = 0;

  for (const it of Array.isArray(items) ? items : []) {
    const raw = String(it?.text ?? '').trim();
    if (!raw) continue;

    // 优先用结构化的 at；没有就从文本里抠
    let ts = Number(it?.at);
    if (!Number.isFinite(ts) || ts <= 0) ts = parseMemoDate(raw, now);
    if (!ts || ts <= 0) {
      // 解析不出时间 → 保守处理：保留（宁可多一条，也不要凭猜丢掉真事）
      kept.push({ text: raw, ageDays: -1, prefixed: false });
      continue;
    }

    const ageDays = Math.floor((now - ts) / DAY_MS);
    if (ageDays > maxAge) { dropped += 1; continue; }

    const prefixed = withPrefix && ageDays >= STALE_PREFIX_DAYS;
    kept.push({
      text: prefixed ? `（${ageDays} 天前）${raw}` : raw,
      ageDays,
      prefixed,
    });
    if (ageDays > oldestKeptDays) oldestKeptDays = ageDays;
  }

  return { kept, dropped, oldestKeptDays };
}

/**
 * 把 `memoForInject()` 产出的整段文本按行过时效。
 *
 * 上游产出形如：
 *   【你（机器人）自己的备忘 —— …】
 *   · 内容一
 *   · 内容二
 *   （这些是你过去的总结…）
 *
 * 头尾说明行原样保留，只过滤 `· ` 开头的条目。
 *
 * @param {string} text
 * @param {{maxAgeDays?:number, nowMs?:number}} [opts]
 * @returns {{text:string, dropped:number, kept:number}}
 */
export function filterMemoText(text, opts = {}) {
  const src = String(text || '');
  if (!src.trim()) return { text: '', dropped: 0, kept: 0 };

  const lines = src.split('\n');
  const items = [];
  const marks = []; // 记住每条在原文的位置
  lines.forEach((l, i) => {
    const m = l.match(/^·\s*(.*)$/);
    if (m) {
      items.push({ text: m[1] });
      marks.push(i);
    }
  });

  if (!items.length) return { text: src, dropped: 0, kept: 0 };

  const { kept, dropped } = filterFresh(items, opts);
  if (!kept.length) {
    // 全过期 → 整段不注入（比注入一堆陈年旧事更诚实）
    return { text: '', dropped, kept: 0 };
  }

  // 用保留的内容重排：条目数可能变少
  const out = [];
  let k = 0;
  lines.forEach((l, i) => {
    if (!marks.includes(i)) { out.push(l); return; }
    if (k < kept.length) { out.push('· ' + kept[k].text); k += 1; }
  });

  return { text: out.join('\n'), dropped, kept: kept.length };
}

export default { parseMemoDate, filterFresh, filterMemoText, DEFAULT_MAX_AGE_DAYS, STALE_PREFIX_DAYS };
