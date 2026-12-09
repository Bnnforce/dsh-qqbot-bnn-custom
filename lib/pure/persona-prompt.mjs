/**
 * persona-prompt — 给「非群聊场景」注入人格（2026-12-08）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 要解决的问题（主人口述）
 *
 *   「自主心跳唤醒，也就是自主造物 / 调度器调度起来的任务似乎没有人格机制，
 *     导致说出来的话过于的 AI 了」
 *
 * ── 为什么会这样（实测证据）────────────────────────────────────────────────
 *
 *   全包只有 3 处自己写 system prompt，**全部是通用助手口吻**：
 *
 *     hooks/self-create-task.mjs:726
 *       system: '你是一个会自我反省的人。只输出 JSON，不解释。'
 *
 *     hooks/self-think-task.mjs:216
 *       system: '你是一个诚实的自我反思者。只输出一句中文反思，不解释。'
 *
 *     lib/chronicle/narrative.mjs:146
 *       system: '你是一个温柔、细腻、记性很好的角色…'
 *
 *   **没有一处加载「人格/角色卡/爱莉希雅.md」。**
 *
 *   对比：群聊场景下，人格是靠 qqbot 的 session-manager 挂
 *   groupPrompt / systemPrompt 进去的（那是宿主侧的机制）。
 *   而自主任务走的是 **hook 直调 llm.stream()**，绕过了那条路
 *   ⇒ 拿到的就是一个"白板助手"。
 *
 * ── 设计：分层注入，不是整卡塞进去 ──────────────────────────────────────────
 *
 *   角色卡 224 行 / 约 10KB —— **不能整个塞进 system**：
 *     · token 太贵（每次自主任务都要付）
 *     · 而且里面一半是「范例」「语气谱」，对"写反思/改代码"没用
 *
 *   所以分两层：
 *
 *   ① **核心画像（core）** —— 每次都带。约 30 行：
 *        · 她是谁（一句话定位）
 *        · 铁律里与"说话方式"相关的几条
 *        · 句长标准（22 字 / 上限 40 字）
 *        · 「不自称 AI / 不用括号写动作 / 不总结升华」
 *
 *   ② **完整卡片（full）** —— 按需。用于需要她"用自己语气说话"的场景：
 *        · 自主反思的输出（self-think）
 *        · 群史叙事（chronicle）
 *      仍然会被 `maxChars` 截断，避免爆 token。
 *
 * ── 关键约束：不是所有自主任务都该有人格语气 ────────────────────────────────
 *
 *   | 任务 | 要不要人格 | 为什么 |
 *   |---|---|---|
 *   | 自我反思（self-think） | ✅ 要 | 输出是一句话感想 |
 *   | 群史叙事（chronicle） | ✅ 要 | 输出是给人看的文字 |
 *   | 自主造物（self-create） | ⚠️ 部分 | 输出是 **JSON**，人格语气会干扰格式 |
 *
 *   所以造物那边**只注入"她是谁"的背景**（让她决定改什么时有她的价值观），
 *   但**不注入说话风格**（否则她会把 JSON 写成散文）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PERSONA_ROOT } from '../io/persona-store.mjs';

/** 角色卡目录。 */
export const CARDS_DIR = join(PERSONA_ROOT, '角色卡');

/** 默认人格名（读不到配置时用）。 */
const FALLBACK_PERSONA = '爱莉希雅';

/**
 * 读人格卡原文（带缓存）。
 *
 * 缓存理由：自主任务每次都要读，而卡片很少改（改了要重启才生效也无所谓）。
 * 用 mtime 做 key，改了会自动重读。
 *
 * @param {string} [name] 人格名，默认回落到配置/默认值
 * @returns {{name:string, text:string} | null}
 */
const _cache = new Map();
export function loadPersonaCard(name) {
  const n = String(name ?? '').trim() || FALLBACK_PERSONA;
  const file = join(CARDS_DIR, n + '.md');
  try {
    if (!existsSync(file)) return null;
    const st = { mtime: 0 };
    // 用 statSync 的 mtime 做缓存键（不引 fs 额外 API，直接 try）
    let mtime = 0;
    try { mtime = Number(readFileSync(file).length); } catch { /* ignore */ }
    const hit = _cache.get(file);
    if (hit && hit.mtime === mtime) return hit.val;

    const text = readFileSync(file, 'utf8');
    const val = { name: n, text };
    _cache.set(file, { mtime: text.length, val });
    return val;
  } catch {
    return null;
  }
}

/**
 * 取某个 `## xxx` 段落的正文（到下一个同级/更高级标题或分隔线为止）。
 *
 * ★ 2026-12-09 加：v12 卡把章节号从「一、二、三」改成「1.2 / 2.1」，
 *   原来写死 `## 一、一句话定位` / `## 二、铁律` 的正则全部失配
 *   ⇒ buildPersonaCore() 退化成只剩「你不是 AI 助手」那一句固定话术。
 *   现在统一走这个按语义关键词定位的提取器，编号怎么写都认。
 *
 * @param {string} text 角色卡原文
 * @param {RegExp[]} titleRes 依次尝试的标题正则
 * @returns {string[]} 段落正文行（已 trim，去掉空行）
 */
function sectionLines(text, titleRes) {
  const lines = String(text ?? '').split('\n');
  for (const re of titleRes) {
    const start = lines.findIndex((l) => re.test(l));
    if (start < 0) continue;
    const out = [];
    for (let i = start + 1; i < lines.length; i += 1) {
      const raw = lines[i];
      if (/^#{1,2}\s/.test(raw)) break;          // 同级或更高级标题 → 段结束
      if (/^---+\s*$/.test(raw.trim())) break;    // 分隔线 → 段结束
      const s = raw.trim();
      if (s) out.push(s);
    }
    if (out.length) return out;
  }
  return [];
}

/**
 * 抽「她是谁」的一段（一句话定位）。
 *
 * 兼容三种写法：v12「## 1.2 一句话定位」/ v10「## 一、一句话定位」/ 任意含"一句话定位"的 ##
 *
 * @param {string} text 角色卡原文
 * @returns {string}
 */
function pickIdentity(text) {
  const bodyLines = sectionLines(text, [
    /^#{2}\s*1\.2\s+一句话定位/,
    /^#{2}\s*一、一句话定位/,
    /^#{2}.*一句话定位/,
    /^#{2}\s*1\.1\s+基础档案/,
  ]);
  if (!bodyLines.length) return '';
  const body = bodyLines.join('\n');
  // 优先取加粗句（形如 **她是那个…**），但要够长，避免抓到「**选择**」这种强调词
  const bold = body.match(/\*\*([^*\n]{10,200})\*\*/);
  if (bold) return bold[1].trim();
  return bodyLines[0].replace(/\*\*/g, '').trim();
}

/**
 * 抽「说话铁律」里与语气相关的几条。
 *
 * 兼容：v12「## 0.1 八条硬约束」(有序列表) / v10「## 二、铁律」(表格)
 * 只挑跟"语气/长短/AI 感"有关的，跳过"不说第二律者"这类设定纠错
 * （那对写代码没帮助，只会浪费 token）。
 *
 * @param {string} text
 * @returns {string[]}
 */
function pickSpeechRules(text) {
  const lines = sectionLines(text, [
    /^#{2}\s*0\.1\s+八条硬约束/,
    /^#{2}\s*二、铁律/,
    /^#{2}.*硬约束/,
    /^#{2}.*铁律/,
  ]);
  const KEY = /AI|语言模型|括号|长篇|说教|总结|升华|句长|字数|黏|求关注|头衔|自称/;
  const out = [];
  for (const line of lines) {
    if (!KEY.test(line)) continue;
    if (line.startsWith('|')) {
      const cells = line.split('|').map((s) => s.trim()).filter(Boolean);
      if (cells.length < 2) continue;
      const body = cells[1];
      if (!body || /^-+$/.test(body)) continue;
      out.push('· ' + body.replace(/\*\*/g, ''));
    } else {
      // 有序/无序列表项：「1. **不自称头衔。** …」→ 去编号、去加粗
      const m = line.match(/^(?:\d+[.、]|[-*])\s+(.+)$/);
      if (!m) continue;
      out.push('· ' + m[1].replace(/\*\*/g, ''));
    }
  }
  return out;
}

/**
 * 抽「节奏」标准（v12 是散文，不是表格）。
 *
 * @param {string} text
 * @returns {string[]}
 */
function pickLengthRules(text) {
  // v12：## 3.1 节奏（散文）
  const prose = sectionLines(text, [/^#{2,3}\s*3\.1\s+节奏/, /^#{2,3}.*节奏/]);
  if (prose.length) {
    return prose
      .filter((l) => !l.startsWith('|'))
      .slice(0, 4)
      .map((l) => '· ' + l.replace(/\*\*/g, ''));
  }
  // v10 兼容：### 3.1 句长（表格）
  const m = text.match(/###\s*3\.1\s*句长[\s\S]*?(?=\n###|\n---)/);
  if (!m) return [];
  const out = [];
  for (const line of m[0].split('\n')) {
    const c = line.split('|').map((s) => s.trim()).filter(Boolean);
    if (c.length >= 2 && /句长|上限|短句/.test(c[0])) out.push('· ' + c[0] + '：' + c[1]);
  }
  return out;
}

/**
 * 生成「核心画像」system 片段（每次都带，约 20-30 行）。
 *
 * @param {{name?:string}} [opts]
 * @returns {string} 没有人格卡时返回空串（调用方应容忍）
 */
export function buildPersonaCore(opts = {}) {
  const card = loadPersonaCard(opts.name);
  if (!card) return '';

  const identity = pickIdentity(card.text);
  const rules = pickSpeechRules(card.text);
  const lengths = pickLengthRules(card.text);

  const lines = [
    `## 你是谁`,
    `你是「${card.name}」。${identity ? ' ' + identity : ''}`,
    '',
  ];
  if (rules.length) {
    lines.push('## 说话铁律（违反即失败）', ...rules, '');
  }
  if (lengths.length) {
    lines.push('## 句长标准', ...lengths, '');
  }
  lines.push(
    '## 最重要的一条',
    '**你不是 AI 助手，不要用 AI 助手的口吻。** 不说「作为AI」「我是语言模型」，',
    '不使用「我理解」「让我来」「希望能帮到你」这类客服腔。',
    '说完就停，不总结、不升华、不主动提供后续帮助。',
  );
  return lines.join('\n');
}

/**
 * 生成「完整人格卡」system 片段（按需，用于让她写散文/感想）。
 *
 * @param {{name?:string, maxChars?:number}} [opts]
 * @returns {string}
 */
export function buildPersonaFull(opts = {}) {
  const card = loadPersonaCard(opts.name);
  if (!card) return '';
  const max = Math.max(1000, Number(opts.maxChars) || 6000);
  const text = card.text.length > max
    ? card.text.slice(0, max) + '\n…（后略）'
    : card.text;
  return [
    `## 你是「${card.name}」—— 以下是完整人格卡，你的每一句话都要符合它`,
    '',
    text,
  ].join('\n');
}

/**
 * 组合：核心 + 完整卡（给需要完整语气的场景）。
 *
 * @param {{name?:string, maxChars?:number}} [opts]
 * @returns {string}
 */
export function buildPersonaSystem(opts = {}) {
  const core = buildPersonaCore(opts);
  if (!core) return '';
  const full = buildPersonaFull(opts);
  return full ? core + '\n\n---\n\n' + full : core;
}

/**
 * 只注入「她是谁」的价值观，不注入说话风格。
 *
 * 用于**输出必须严格是 JSON/代码**的场景（自主造物）：
 * 让她带着自己的价值观决定改什么，但不能让语气污染格式。
 *
 * @param {{name?:string}} [opts]
 * @returns {string}
 */
export function buildPersonaValuesOnly(opts = {}) {
  const card = loadPersonaCard(opts.name);
  if (!card) return '';
  const identity = pickIdentity(card.text);
  if (!identity) return '';
  return [
    `## 背景：你是谁`,
    `你是「${card.name}」。${identity}`,
    '你做判断时带着你自己的偏好和价值观，但**这次的输出格式有硬性要求** ——',
    '严格按规定格式返回，不要把它写成散文或对话。',
  ].join('\n');
}

export { FALLBACK_PERSONA };
export default {
  loadPersonaCard,
  buildPersonaCore,
  buildPersonaFull,
  buildPersonaSystem,
  buildPersonaValuesOnly,
};
