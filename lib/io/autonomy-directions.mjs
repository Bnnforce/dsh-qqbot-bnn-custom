/**
 * autonomy-directions — 自主方向卡（2026-12-02）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 主人原话：
 *   「我想让他有几个可以去依照的一个制作方向，就是给几个 MD 文件给他，
 *    让他自己去选」
 *
 * ── 这是什么 ───────────────────────────────────────────────────────────────
 *
 *   一批**方向卡**（Markdown，带 YAML frontmatter），放在：
 *
 *     {WORKSPACE_ROOT}/自主/方向/*.md
 *
 *   每张卡描述一个「可以往哪走」的方向：什么时候该选、具体做什么、
 *   不做什么、验收标准是什么。
 *
 *   ★ 方向卡**不是任务单**。它是候选池，选不选、做不做，由她（模型）自己定。
 *
 * ── 为什么用文件而不是写死在代码里 ─────────────────────────────────────────
 *
 *   ① 她能自己改：新增一张卡、改一张卡、停一张卡，都不需要改代码
 *   ② 人也能改：主人往目录里丢一个 .md 就生效，不用重启
 *   ③ 可审计：选过什么、做过什么，全在 .ledger.json 里
 *   ④ 降级安全：目录没了/全坏了，退回内置卡，绝不因此停摆
 *
 * ── 三层来源（优先级从高到低）─────────────────────────────────────────────
 *
 *   ① `{WORKSPACE_ROOT}/自主/方向/`   用户区（她能改、主人能改）
 *   ② 扩展包 `templates/自主方向/`     出厂卡（升级会覆盖，别手改）
 *   ③ 内置常量 DIRECTION_SEEDS         兜底（连模板目录都读不到时）
 *
 *   同名 id 时**用户区优先**，出厂卡不覆盖用户的修改。
 *
 * ── 挑选规则（确定性，不靠模型猜）─────────────────────────────────────────
 *
 *   1. 只考虑 autoPick: true
 *   2. 排除冷却期内的（按 .ledger.json 的 lastAt + cooldownHours）
 *   3. 剩下的按 priority 降序，同 priority 按 lastAt 升序（最久没做的先）
 *   4. 全被冷却挡住 → 返回空，让她自己决定要不要手动选
 *
 *   ⚠️ 这一步是**纯算法**，不调模型。理由：方向挑选要可复现、可审计，
 *      而且模型在「没什么想做的」时会乱挑 —— 算法能保证「至少按规矩轮转」。
 *
 * ── 安全边界 ───────────────────────────────────────────────────────────────
 *
 *   · 只读文件，不执行卡里的任何内容（卡是**提示词素材**，不是代码）
 *   · 卡片正文长度上限 8KB，超出截断（防注入超大内容撑爆上下文）
 *   · 路径只允许读 `自主/方向/` 和模板目录，不做任意路径读取
 *   · 记账文件原子写（tmp + rename），并发安全
 * ═══════════════════════════════════════════════════════════════════════════
 */
import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { EXT_ROOT, WORKSPACE_ROOT } from '../pack-paths.mjs';
import { appendLogRotating } from '../log-rotate.mjs';

/** 方向卡目录名（工作区下）。 */
export const DIRECTIONS_SUBDIR = join('自主', '方向');

/** 出厂卡目录（扩展包内）。 */
export const SEED_SUBDIR = join('templates', '自主方向');

/** 单张卡正文上限（超出截断，防上下文爆炸）。 */
export const MAX_CARD_BODY_BYTES = 8 * 1024;

/** 一次最多返回几张卡的完整正文（其余只给标题）。 */
export const MAX_FULL_CARDS = 3;

/** 合法的 kind。 */
export const KINDS = Object.freeze(['maintain', 'create', 'reflect', 'self']);

/** 合法的风险等级。 */
export const RISKS = Object.freeze(['low', 'medium', 'high']);

/** 合法的验证级别。 */
export const VERIFY_LEVELS = Object.freeze(['quick', 'normal', 'full']);

/** 内置兜底卡（连模板目录都读不到时用，保证永不为空）。 */
export const DIRECTION_SEEDS = Object.freeze([
  {
    id: 'daily-maintenance',
    title: '日常维护',
    kind: 'maintain',
    priority: 7,
    cooldownHours: 12,
    risk: 'low',
    verifyLevel: 'normal',
    autoPick: true,
    tags: ['上游', '回归', '日记'],
    body: [
      '# 方向：日常维护',
      '',
      '## 一、什么时候该选这个方向',
      '- 距上次全量回归超过 24 小时',
      '- 上游 @zaofan/dsh-qqbot 有新版本（对比 package.json 的 testedWithPlugin）',
      '- 昨天的日记/编年史文件不存在',
      '',
      '## 二、具体做什么',
      '1. 跑全量回归：node /sdcard/DSH/01-运行时/Bot/维护/05-工具/run-all-checks.mjs',
      '2. 跑预检：cd /storage/emulated/0/DSH/01-运行时/Bot && node scripts/qqbot-preflight.mjs',
      '3. 检查日记与编年史是否齐全',
      '4. 检查 .repos 里五个仓库有没有新提交/新 Release',
      '',
      '## 三、边界：这个方向不做什么',
      '- 不做功能开发（那是「自主创新」）',
      '- 不清理文件（那是「清理归档」）',
      '',
      '## 四、验收标准',
      '- 全量回归退出码 0（已知 2 个 mock 除外）',
      '- 预检 0 错误',
      '',
      '## 五、做完记什么',
      '- 写 /sdcard/DSH/自主/工作记录/YYYY-MM-DD-日常维护.md',
    ].join('\n'),
  },
  {
    id: 'self-directed',
    title: '自定方向',
    kind: 'self',
    priority: 3,
    cooldownHours: 168,
    risk: 'medium',
    verifyLevel: 'normal',
    autoPick: true,
    tags: ['元', '方向卡'],
    body: [
      '# 方向：自定方向',
      '',
      '## 一、什么时候该选这个方向',
      '- 现有方向卡都不合适了',
      '- 发现了新的、反复出现的活儿，但没有卡覆盖它',
      '',
      '## 二、具体做什么',
      '1. 在 /sdcard/DSH/自主/方向/ 新建一张 .md',
      '2. 按 templates/自主方向/README.md 的字段契约写 frontmatter',
      '3. 写完自查：id 唯一、kind 合法、四段正文齐全',
      '',
      '## 三、边界：这个方向不做什么',
      '- 不为了「加卡」而加卡',
      '',
      '## 四、验收标准',
      '- 新卡能被 loadDirections() 解析出来（kind/priority 等字段合法）',
      '',
      '## 五、做完记什么',
      '- 在 /sdcard/DSH/自主/工作记录/ 记一张卡为什么被加进来',
    ].join('\n'),
  },
]);

/** 日志文件（放在扩展共享数据目录下，跟其它 autonomy 日志同一处）。 */
export function logPath() {
  return join(WORKSPACE_ROOT, 'Bot', 'dshqqbot', '.qqbot-extensions', 'data', 'autonomy-directions.log');
}

/** 简单诊断日志（失败不影响主链）。 */
function diagLog(event, data = {}) {
  try {
    appendLogRotating(logPath(), JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n', 128 * 1024);
  } catch { /* ignore */ }
}

// ─────────────────────────── 路径 ───────────────────────────

/**
 * 用户区方向卡目录（她/主人可改）。
 * @returns {string}
 */
export function directionsDir() {
  return join(WORKSPACE_ROOT, DIRECTIONS_SUBDIR);
}

/**
 * 出厂方向卡目录（扩展包内，升级会覆盖）。
 * @returns {string}
 */
export function seedDir() {
  return join(EXT_ROOT, SEED_SUBDIR);
}

/**
 * 记账文件路径。
 * @returns {string}
 */
export function ledgerPath() {
  return join(directionsDir(), '.ledger.json');
}

// ─────────────────────────── 解析 ───────────────────────────

/**
 * 解析 YAML frontmatter（只支持本项目用到的极小子集）。
 *
 * 支持：
 *   key: value
 *   key: [a, b, c]
 *   key: "带引号的值"
 *
 * **不支持**（会原样当字符串）：嵌套对象、多行字符串、列表块。
 * 这是刻意的 —— 方向卡要能被非程序员手改，复杂 YAML 只会带来解析歧义。
 *
 * @param {string} text
 * @returns {{meta:object, body:string}}
 */
export function parseFrontmatter(text) {
  const src = String(text ?? '');
  // 允许 BOM 与前置空行
  const clean = src.replace(/^\uFEFF/, '');
  const m = /^\s*---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(clean);
  if (!m) return { meta: {}, body: clean };

  const meta = {};
  for (const rawLine of m[1].split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (!key) continue;

    // 数组：[a, b, c]
    if (/^\[.*\]$/.test(val)) {
      meta[key] = val.slice(1, -1).split(',').map((s) => stripQuotes(s.trim())).filter(Boolean);
      continue;
    }
    // 布尔 / 数字 / 字符串
    const bare = stripQuotes(val);
    if (bare === 'true') { meta[key] = true; continue; }
    if (bare === 'false') { meta[key] = false; continue; }
    if (/^-?\d+$/.test(bare)) { meta[key] = Number(bare); continue; }
    meta[key] = bare;
  }
  return { meta, body: m[2] || '' };
}

/** 去掉包裹的引号。 */
function stripQuotes(s) {
  const t = String(s ?? '').trim();
  if (t.length >= 2 && ((t[0] === '"' && t[t.length - 1] === '"') || (t[0] === "'" && t[t.length - 1] === "'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * 校验一张卡的元数据。
 *
 * @param {object} meta
 * @returns {{ok:boolean, errors:string[]}}
 */
export function validateMeta(meta) {
  const errors = [];
  const m = meta && typeof meta === 'object' ? meta : {};

  if (!m.id || typeof m.id !== 'string') errors.push('缺 id');
  else if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(m.id)) errors.push('id 不合法（只允许小写字母/数字/连字符）: ' + m.id);

  if (!m.title || typeof m.title !== 'string') errors.push('缺 title');
  else if (String(m.title).length > 20) errors.push('title 太长（>20 字）');

  if (!KINDS.includes(String(m.kind))) errors.push('kind 必须是 ' + KINDS.join('/') + '，实际: ' + m.kind);

  const p = Number(m.priority);
  if (!Number.isFinite(p) || p < 0 || p > 10) errors.push('priority 必须是 0-10 整数，实际: ' + m.priority);

  const cd = Number(m.cooldownHours);
  if (!Number.isFinite(cd) || cd < 1 || cd > 720) errors.push('cooldownHours 必须是 1-720，实际: ' + m.cooldownHours);

  if (!RISKS.includes(String(m.risk))) errors.push('risk 必须是 ' + RISKS.join('/') + '，实际: ' + m.risk);
  if (!VERIFY_LEVELS.includes(String(m.verifyLevel))) errors.push('verifyLevel 必须是 ' + VERIFY_LEVELS.join('/') + '，实际: ' + m.verifyLevel);
  if (typeof m.autoPick !== 'boolean') errors.push('autoPick 必须是 true/false，实际: ' + m.autoPick);

  if (m.tags !== undefined && !Array.isArray(m.tags)) errors.push('tags 必须是数组');
  else if (Array.isArray(m.tags) && m.tags.length > 8) errors.push('tags 太多（>8）');

  return { ok: errors.length === 0, errors };
}

/**
 * 从一段 Markdown 文本解析出一张卡。
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {string} [opts.source] 来源标记（user / seed / builtin）
 * @param {string} [opts.file]   文件路径（诊断用）
 * @returns {{ok:boolean, card?:object, errors:string[]}}
 */
export function parseCard(text, opts = {}) {
  const { meta, body } = parseFrontmatter(text);
  const v = validateMeta(meta);
  if (!v.ok) return { ok: false, errors: v.errors };

  let safeBody = String(body || '');
  if (Buffer.byteLength(safeBody, 'utf8') > MAX_CARD_BODY_BYTES) {
    // 按字节截断到上限（用 Buffer 保证不切坏多字节字符）
    const buf = Buffer.from(safeBody, 'utf8').subarray(0, MAX_CARD_BODY_BYTES);
    safeBody = buf.toString('utf8').replace(/\uFFFD+$/, '') + '\n\n…（正文过长已截断）';
  }

  return {
    ok: true,
    errors: [],
    card: {
      id: String(meta.id),
      title: String(meta.title),
      kind: String(meta.kind),
      priority: Number(meta.priority),
      cooldownHours: Number(meta.cooldownHours),
      risk: String(meta.risk),
      verifyLevel: String(meta.verifyLevel),
      autoPick: meta.autoPick === true,
      tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
      body: safeBody.trim(),
      source: String(opts.source || 'unknown'),
      file: String(opts.file || ''),
    },
  };
}

// ─────────────────────────── 加载 ───────────────────────────

/**
 * 扫一个目录下的方向卡。
 *
 * @param {string} dir
 * @param {string} source
 * @returns {{cards:object[], errors:Array<{file:string, errors:string[]}>}}
 */
function loadFromDir(dir, source) {
  const cards = [];
  const errors = [];
  if (!dir || !existsSync(dir)) return { cards, errors };

  let names = [];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith('.md') && !/^README/i.test(f) && !f.startsWith('.')).sort();
  } catch { return { cards, errors }; }

  for (const name of names) {
    const file = join(dir, name);
    try {
      // 只读普通文件（目录/链接一律跳过，防意外读到别处）
      const st = statSync(file);
      if (!st.isFile()) continue;
      if (st.size > 512 * 1024) { errors.push({ file, errors: ['文件太大（>512KB）'] }); continue; }
      const text = readFileSync(file, 'utf8');
      const r = parseCard(text, { source, file });
      if (!r.ok) { errors.push({ file, errors: r.errors }); continue; }
      cards.push(r.card);
    } catch (e) {
      errors.push({ file, errors: [e instanceof Error ? e.message.slice(0, 80) : 'read-failed'] });
    }
  }
  return { cards, errors };
}

/**
 * 加载全部方向卡（三层合并，用户区优先）。
 *
 * @param {object} [opts]
 * @param {boolean} [opts.includeSeeds] 是否合并出厂卡（默认 true）
 * @param {boolean} [opts.includeBuiltin] 是否兜底内置卡（默认 true，仅在没有用户卡时用）
 * @returns {{cards:object[], errors:object[], sources:{user:number,seed:number,builtin:number}}}
 */
export function loadDirections(opts = {}) {
  const includeSeeds = opts.includeSeeds !== false;
  const includeBuiltin = opts.includeBuiltin !== false;

  const user = loadFromDir(directionsDir(), 'user');
  const out = [...user.cards];
  const errors = [...user.errors];
  let seedCount = 0;
  let builtinCount = 0;

  const seen = new Set(out.map((c) => c.id));

  if (includeSeeds) {
    const seed = loadFromDir(seedDir(), 'seed');
    for (const c of seed.cards) {
      if (seen.has(c.id)) continue; // 用户区优先，不覆盖
      seen.add(c.id);
      out.push(c);
      seedCount += 1;
    }
    // 出厂卡的解析错误只在用户区也没有卡时才报（否则噪音太大）
    if (!user.cards.length) errors.push(...seed.errors);
  }

  // 兜底：一张都没有 → 用内置常量
  if (!out.length && includeBuiltin) {
    for (const s of DIRECTION_SEEDS) {
      const r = parseCard(
        '---\n' + Object.entries({
          id: s.id, title: s.title, kind: s.kind, priority: s.priority,
          cooldownHours: s.cooldownHours, risk: s.risk, verifyLevel: s.verifyLevel,
          autoPick: s.autoPick, tags: '[' + s.tags.join(', ') + ']',
        }).map(([k, v]) => k + ': ' + v).join('\n') + '\n---\n' + s.body,
        { source: 'builtin' },
      );
      if (r.ok) { out.push(r.card); builtinCount += 1; }
    }
  }

  return {
    cards: out,
    errors,
    sources: { user: user.cards.length, seed: seedCount, builtin: builtinCount },
  };
}

// ─────────────────────────── 记账 ───────────────────────────

/**
 * 读记账文件。
 *
 * @param {string} [file]
 * @returns {{items:object, updatedAt:number}}
 */
export function readLedger(file) {
  const p = file || ledgerPath();
  try {
    if (!existsSync(p)) return { items: {}, updatedAt: 0 };
    const j = JSON.parse(readFileSync(p, 'utf8'));
    return {
      items: j && typeof j.items === 'object' && j.items ? j.items : {},
      updatedAt: Number(j?.updatedAt) || 0,
    };
  } catch { return { items: {}, updatedAt: 0 }; }
}

/**
 * 原子写记账文件。
 *
 * @param {object} ledger
 * @param {string} [file]
 * @returns {boolean}
 */
export function writeLedger(ledger, file) {
  const p = file || ledgerPath();
  try {
    mkdirSync(dirname(p), { recursive: true });
    const tmp = p + '.tmp-' + process.pid;
    writeFileSync(tmp, JSON.stringify({ items: ledger?.items || {}, updatedAt: Date.now() }, null, 2) + '\n', 'utf8');
    renameSync(tmp, p);
    return true;
  } catch { return false; }
}

/**
 * 记一次「某个方向做过」。
 *
 * 保留最近 50 条历史（防文件无限增长），记 lastAt / count / lastResult。
 *
 * @param {string} id
 * @param {object} [opts]
 * @param {'ok'|'fail'|'skipped'} [opts.result]
 * @param {number} [opts.now]
 * @param {string} [opts.file]
 * @returns {{ok:boolean, entry?:object}}
 */
export function recordRun(id, opts = {}) {
  const key = String(id || '').trim();
  if (!key) return { ok: false };
  const file = opts.file || ledgerPath();
  const now = Number(opts.now) || Date.now();
  const ledger = readLedger(file);
  const prev = ledger.items[key] && typeof ledger.items[key] === 'object' ? ledger.items[key] : {};

  const entry = {
    id: key,
    lastAt: now,
    count: (Number(prev.count) || 0) + 1,
    lastResult: String(opts.result || 'ok'),
    history: [
      ...(Array.isArray(prev.history) ? prev.history : []),
      { at: now, result: String(opts.result || 'ok') },
    ].slice(-50),
  };
  ledger.items[key] = entry;
  const ok = writeLedger(ledger, file);
  if (ok) diagLog('record', { id: key, result: entry.lastResult });
  return { ok, entry };
}

// ─────────────────────────── 挑选 ───────────────────────────

/**
 * 挑一个方向（纯算法，确定性）。
 *
 * 规则：
 *   ① 只看 autoPick === true
 *   ② 排除冷却期内的
 *   ③ 按 priority 降序，同 priority 按 lastAt 升序（最久没做的先）
 *   ④ 一个都没有 → 返回 null（让她自己决定要不要手动选）
 *
 * ★ 2026-12-02 新增 `kinds`：按建议类型过滤方向。
 *   realme 写来的建议有 create / maintain / reflect 三种，
 *   对应方向卡的 kind 也是这四个值 —— 建议说「该维护了」，
 *   就不该挑一张「造新功能」的卡。**但过滤不到时自动放宽**，
 *   宁可给个不完美方向，也不要让她面对空白页。
 *
 * @param {object} p
 * @param {object[]} p.cards
 * @param {object} [p.ledger]    readLedger() 的结果
 * @param {number} [p.now]
 * @param {string[]} [p.exclude] 要排除的 id（例如刚失败过的）
 * @param {string[]} [p.kinds]   优先匹配的 kind（如 ['maintain']），匹配不到就放宽
 * @returns {object|null}
 */
export function pickDirection(p) {
  const cards = Array.isArray(p?.cards) ? p.cards : [];
  const items = p?.ledger?.items && typeof p.ledger.items === 'object' ? p.ledger.items : {};
  const now = Number(p?.now) || Date.now();
  const exclude = new Set((Array.isArray(p?.exclude) ? p.exclude : []).map(String));
  const kinds = new Set((Array.isArray(p?.kinds) ? p.kinds : []).map(String).filter(Boolean));

  const eligible = [];
  const fallback = [];
  for (const c of cards) {
    if (!c || c.autoPick !== true) continue;
    if (exclude.has(String(c.id))) continue;
    const last = Number(items[c.id]?.lastAt) || 0;
    const cdMs = Math.max(1, Number(c.cooldownHours) || 24) * 3600_000;
    if (last && now - last < cdMs) continue;
    const entry = { card: c, lastAt: last };
    // 类型匹配的进主池，其余进备池（主池空时才用）
    if (!kinds.size || kinds.has(String(c.kind))) eligible.push(entry);
    else fallback.push(entry);
  }
  const pool = eligible.length ? eligible : fallback;
  if (!pool.length) return null;

  pool.sort((a, b) => {
    const dp = (Number(b.card.priority) || 0) - (Number(a.card.priority) || 0);
    if (dp !== 0) return dp;
    return a.lastAt - b.lastAt;
  });
  return pool[0].card;
}

/**
 * 列出所有卡（含冷却状态），给命令和唤醒简报用。
 *
 * @param {object} [opts]
 * @param {number} [opts.now]
 * @returns {Array<{id:string,title:string,kind:string,priority:number,autoPick:boolean,
 *   cooldownHours:number,risk:string,verifyLevel:string,tags:string[],
 *   lastAt:number,coolingDown:boolean,remainMs:number,source:string}>}
 */
export function listDirections(opts = {}) {
  const { cards } = loadDirections(opts);
  const ledger = readLedger();
  const now = Number(opts.now) || Date.now();
  return cards.map((c) => {
    const lastAt = Number(ledger.items[c.id]?.lastAt) || 0;
    const cdMs = Math.max(1, Number(c.cooldownHours) || 24) * 3600_000;
    const remainMs = lastAt ? Math.max(0, cdMs - (now - lastAt)) : 0;
    return {
      id: c.id,
      title: c.title,
      kind: c.kind,
      priority: c.priority,
      autoPick: c.autoPick,
      cooldownHours: c.cooldownHours,
      risk: c.risk,
      verifyLevel: c.verifyLevel,
      tags: c.tags,
      lastAt,
      coolingDown: remainMs > 0,
      remainMs,
      source: c.source,
    };
  });
}

/**
 * 按 id 找一张卡（含正文）。
 *
 * @param {string} id
 * @returns {object|null}
 */
export function getDirection(id) {
  const key = String(id || '').trim().toLowerCase();
  if (!key) return null;
  const { cards } = loadDirections();
  return cards.find((c) => String(c.id).toLowerCase() === key) || null;
}

// ─────────────────────────── 渲染 ───────────────────────────

/**
 * 把方向卡渲染成给模型的简报片段。
 *
 * 纪律（和 autonomy-inbox 一致）：只描述「有哪些方向 + 各自什么时候该选」，
 * **不替她决定选哪个**。算法挑出来的那个只是「建议」，她可以不选。
 *
 * @param {object} p
 * @param {object[]} [p.cards]    全部卡（不传则自己 load）
 * @param {object|null} [p.suggested] 算法挑出的建议卡
 * @param {number} [p.maxFull]    给几张完整正文（默认 MAX_FULL_CARDS）
 * @param {number} [p.maxList]    最多列几张标题（默认 12）
 * @returns {string}
 */
export function renderDirectionsBrief(p = {}) {
  const cards = Array.isArray(p.cards) ? p.cards : loadDirections().cards;
  if (!cards.length) return '';
  const maxFull = Math.max(0, Number(p.maxFull) || MAX_FULL_CARDS);
  const maxList = Math.max(1, Number(p.maxList) || 12);

  const lines = [];
  lines.push('【可以照着做的方向】');
  lines.push('下面这些是方向卡，不是任务单。挑一张照着做，也可以都不选。');
  lines.push('');

  const suggestedId = String(p?.suggested?.id || '');
  if (suggestedId) {
    lines.push('按优先级和冷却算，这次轮到的建议是：**' + (p.suggested.title || suggestedId) + '**（' + suggestedId + '）');
    lines.push('不同意就换一张，或者今天不做。');
    lines.push('');
  }

  // 完整正文：建议卡优先，其余按 priority 补足
  const ordered = [...cards].sort((a, b) => {
    if (a.id === suggestedId) return -1;
    if (b.id === suggestedId) return 1;
    return (Number(b.priority) || 0) - (Number(a.priority) || 0);
  });

  let full = 0;
  for (const c of ordered) {
    if (full >= maxFull) break;
    if (!c.body) continue;
    lines.push('──────────');
    lines.push('### ' + c.title + '（' + c.id + '）');
    lines.push('风险 ' + c.risk + ' · 验证 ' + c.verifyLevel + ' · 冷却 ' + c.cooldownHours + 'h'
      + (c.autoPick ? '' : ' · 仅手动'));
    lines.push('');
    lines.push(c.body);
    lines.push('');
    full += 1;
  }

  const rest = ordered.slice(full).slice(0, maxList);
  if (rest.length) {
    lines.push('──────────');
    lines.push('其它方向（想看全文用 /方向 看 <id>）：');
    for (const c of rest) {
      lines.push('  · ' + c.title + '（' + c.id + '）— ' + (c.tags || []).slice(0, 3).join('/'));
    }
    lines.push('');
  }

  return lines.join('\n');
}

export default {
  DIRECTIONS_SUBDIR,
  SEED_SUBDIR,
  MAX_CARD_BODY_BYTES,
  MAX_FULL_CARDS,
  KINDS,
  RISKS,
  VERIFY_LEVELS,
  DIRECTION_SEEDS,
  logPath,
  directionsDir,
  seedDir,
  ledgerPath,
  parseFrontmatter,
  validateMeta,
  parseCard,
  loadDirections,
  readLedger,
  writeLedger,
  recordRun,
  pickDirection,
  listDirections,
  getDirection,
  renderDirectionsBrief,
};
