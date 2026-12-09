/**
 * people-memo/store — 读 / 列 / 删「群友小传」，以及时效过滤
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 数据在哪
 *
 *   上游（@zaofan/dsh-qqbot）把每个人的小传写成一份 Markdown：
 *     {DATA_ROOT}/.qqbot/people/<openid>.md
 *   八栏结构：身份 / 本事 / 经历 / 成就 / 喜好与雷区 / 价值观 / 与她的关系 / 对她的期望
 *   另有「## 记事」区，每条形如 `- 2026-12-09 内容`
 *
 *   本文件**只读与删除**；写入交给上游的 people_memo 工具（它有八栏归并逻辑，
 *   自己再写一遍只会两套格式打架）。
 *
 * ── 为什么必须自己写一份时效过滤 ──────────────────────────────────────────
 *
 *   上游 recallLines() 只有两种排队方式：有 embedder 就按语义相关度取 topN，
 *   没有就**取最后两条**。**完全不看时间**。
 *   实测本机：2026-11-17 的「近期在改…」在 12-09 还被当成现状注入 —— 这就是
 *   2026-12-08 把功能整体关掉的那条导火索。
 *
 *   所以这里提供 layeredLines()：按行解析日期 → 超龄丢弃 → 近期的加「N 天前」。
 *   不猜、不补：解析不出日期的一律**保留**（宁可多一条，也不要凭猜丢真事）。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_ROOT } from '../pack-paths.mjs';

const DAY_MS = 86400_000;

/** 小传目录（与上游同源）。 */
export function peopleDir() {
  return join(DATA_ROOT, '.qqbot', 'people');
}

/** 文件名安全化（与上游 safeKey 同规则，保证能对上）。 */
export function safeKey(key) {
  return String(key || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 64) || 'unknown';
}

/** 某人小传的路径。 */
export function memoPath(key) {
  return join(peopleDir(), safeKey(key) + '.md');
}

/**
 * 列出全部分小传（按修改时间新→旧）。
 *
 * @returns {Array<{key:string, path:string, bytes:number, mtime:number}>}
 */
export function listMemos() {
  const dir = peopleDir();
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => {
        const p = join(dir, f);
        const st = statSync(p);
        return { key: f.replace(/\.md$/, ''), path: p, bytes: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch { return []; }
}

/** 读某人小传原文（读不到返回空串）。 */
export function readMemo(key) {
  try {
    const p = memoPath(key);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  } catch { return ''; }
}

/** 删掉某人小传。 */
export function deleteMemo(key) {
  try {
    const p = memoPath(key);
    if (!existsSync(p)) return { ok: true, msg: '本来就没有记过这个人' };
    rmSync(p);
    return { ok: true, msg: '已删掉' };
  } catch (e) {
    return { ok: false, msg: '删除失败: ' + (e instanceof Error ? e.message : String(e)) };
  }
}

/**
 * 从一段文本里抠日期（毫秒时间戳；抠不到返回 0）。
 *
 * 支持：2026-12-09 / 2026/12/09 / 12-09（补当年，若比现在晚一天以上则算去年）
 */
export function parseDate(text, nowMs = Date.now()) {
  const s = String(text || '');
  let m = s.match(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) {
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isFinite(t) ? t : 0;
  }
  m = s.match(/(?:^|[^\d])(\d{1,2})-(\d{1,2})(?![\d])/);
  if (m) {
    const mo = Number(m[1]);
    const d = Number(m[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const now = new Date(nowMs);
      let t = Date.UTC(now.getUTCFullYear(), mo - 1, d);
      if (t - nowMs > DAY_MS) t = Date.UTC(now.getUTCFullYear() - 1, mo - 1, d);
      return t;
    }
  }
  return 0;
}

/**
 * 取某份小传里的「条目行」（- 开头、非引用、非编号）。
 *
 * @param {string} text
 * @returns {string[]}
 */
export function itemLines(text) {
  return String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2).trim())
    .filter(Boolean);
}

/**
 * 按时效分层取行（核心：解决「43 天前的条目被当成现状」）。
 *
 * 规则：
 *   · 解析不出日期的 → **保留**（不猜、不丢真事），但不加前缀
 *   · 超过 maxAgeDays 的 → 丢弃
 *   · 超过 stalePrefixDays 的 → 保留，前面加「（N 天前）」
 *   · 其余 → 原样
 *
 * 取行顺序：**新 → 旧**，最多 topN 条。
 *
 * @param {string} text 小传原文
 * @param {{maxAgeDays?:number, stalePrefixDays?:number, topN?:number, nowMs?:number}} [opts]
 * @returns {{lines:string[], dropped:number, oldestDays:number}}
 */
export function layeredLines(text, opts = {}) {
  const maxAge = Number.isFinite(opts.maxAgeDays) ? opts.maxAgeDays : 14;
  const staleAt = Number.isFinite(opts.stalePrefixDays) ? opts.stalePrefixDays : 7;
  const topN = Number.isFinite(opts.topN) && opts.topN > 0 ? opts.topN : 2;
  const now = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();

  const scored = [];
  let dropped = 0;
  for (const raw of itemLines(text)) {
    const ts = parseDate(raw, now);
    if (!ts) { scored.push({ raw, ts: 0, ageDays: -1 }); continue; }
    const ageDays = Math.floor((now - ts) / DAY_MS);
    if (ageDays > maxAge) { dropped += 1; continue; }
    scored.push({ raw, ts, ageDays });
  }

  // 有日期的按时间新→旧排前面；无日期的跟在后（它们通常是八栏摘要，长期有效）
  scored.sort((a, b) => {
    if (a.ts === 0 && b.ts === 0) return 0;
    if (a.ts === 0) return 1;
    if (b.ts === 0) return -1;
    return b.ts - a.ts;
  });

  const picked = scored.slice(0, topN).map((it) => {
    if (it.ts > 0 && it.ageDays >= staleAt) return `（${it.ageDays} 天前）${it.raw}`;
    return it.raw;
  });

  const oldest = scored.reduce((m, it) => (it.ageDays > m ? it.ageDays : m), 0);
  return { lines: picked, dropped, oldestDays: oldest };
}


/**
 * 把「昵称或 openid」解析成 openid（解析不到就原样返回）。
 *
 * ★ 2026-12-09 为什么需要：守卫要判断「群友是不是在记自己」，
 *   而模型传进来的 `who` 可能是昵称、昵称的一部分、或者已经是 openid。
 *   只做字符串相等会误拒（实测同类问题：group_birthday 曾因昵称带后缀认不出人）。
 *
 * 解析顺序：
 *   ① 已经是长 hex → 就是 openid
 *   ② 群成员台账（表情包/group-members.jsonl，与上游 people_memo 同一份数据）
 *      —— 先精确匹配昵称，再子串匹配（模型常把后缀省掉）
 *   ③ 都解析不到 → 原样返回（上游也用昵称当 key 兜底，保持行为一致）
 *
 * @param {string} who
 * @param {string} [gid] 群 openid（不传则不查台账）
 * @returns {string}
 */
export function resolveWho(who, gid) {
  const raw = String(who || '').trim();
  if (!raw) return '';
  if (/^[0-9A-Fa-f]{16,}$/.test(raw)) return raw;
  if (!gid) return raw;
  try {
    const file = join(DATA_ROOT, '表情包', 'group-members.jsonl');
    if (!existsSync(file)) return raw;
    const lines = readFileSync(file, 'utf8').split('\n');
    let exact = '';
    let partial = '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      if (String(j?.gid ?? '') !== String(gid)) continue;
      const mid = String(j?.mid ?? '').trim();
      const name = String(j?.name ?? '').trim();
      if (!mid || !name) continue;
      if (name === raw) { exact = mid; break; }
      if (!partial && (name.includes(raw) || raw.includes(name))) partial = mid;
    }
    return exact || partial || raw;
  } catch { return raw; }
}

export default { peopleDir, safeKey, memoPath, listMemos, readMemo, deleteMemo, parseDate, itemLines, layeredLines, resolveWho };
