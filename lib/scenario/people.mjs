/**
 * scenario/people — 场景里的「人」：读取人物卡、按关系与时段挑选。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 人物卡格式（`场景/<name>/人物/<人物名>.md`）
 *
 *   极其简单的「小节 + 条目」Markdown，不引入 YAML front-matter：
 *
 *   ```markdown
 *   ## 关系
 *   - 一句话说清「她怎么看这个人」
 *
 *   ## 常出现
 *   - 这个人通常在哪儿
 *
 *   ## 近况
 *   - 一件最近发生过/正在发生的事（必须是设定内、可考的事）
 *   ```
 *
 *   为什么不用 front-matter：非程序员也要能改，且避免引入 YAML 依赖。
 *
 * ── 设计要点 ────────────────────────────────────────────────────────────────
 *
 *   ① **人物是「记忆余温」而非「在线 NPC」**
 *      场景里的互动来自**引用**（她想起这个人、路过这个人常在的地方），
 *      不模拟另一个人说话。这样既保留人物关系的温度，
 *      又不会假装「某某刚给我发了消息」这种不存在的实时事件。
 *
 *   ② 人物卡是**可选的**。没有人物目录 = 这个场景只有她一个人。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scenarioDir } from './store.mjs';

/** 人物目录名（约定）。 */
const PEOPLE_DIR = '人物';

/**
 * 解析人物卡：按 `## 小节` 切成 { 关系: [...], 常出现: [...], 近况: [...] }。
 *
 * 条目 = 每个以 `- ` 开头的行。空行与普通段落忽略（正文允许写解释性文字）。
 *
 * @param {string} text
 * @returns {{sections: Record<string,string[]>, raw:string}}
 */
export function parsePersonCard(text) {
  const sections = {};
  let cur = '';
  for (const line of String(text || '').split('\n')) {
    const h = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (h) { cur = h[1].trim(); continue; }
    if (!cur) continue;
    const item = line.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (!item) continue;
    if (!sections[cur]) sections[cur] = [];
    sections[cur].push(item[1]);
  }
  return { sections, raw: String(text || '') };
}

/**
 * 列出场景里的全部人物名（= 文件名去 .md）。
 *
 * @param {string} name 场景名
 * @returns {string[]}
 */
export function listPeople(name) {
  const dir = join(scenarioDir(name), PEOPLE_DIR);
  try {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.md') && !f.includes('.bak'))
      .map((f) => f.replace(/\.md$/, ''))
      .sort();
  } catch { return []; }
}

/**
 * 读一个人物的卡片。
 *
 * @param {string} name 场景名
 * @param {string} person 人物名（文件名去 .md）
 * @returns {{name:string, sections:Record<string,string[]>, raw:string}|null}
 */
export function readPerson(name, person) {
  const p = String(person || '').trim();
  if (!p) return null;
  // 人物名同样防穿越
  if (!/^[\w\u4e00-\u9fa5-]+$/.test(p)) return null;
  const file = join(scenarioDir(name), PEOPLE_DIR, `${p}.md`);
  try {
    if (!existsSync(file)) return null;
    const raw = readFileSync(file, 'utf8');
    return { name: p, ...parsePersonCard(raw) };
  } catch { return null; }
}

/**
 * 读全部人物卡。
 *
 * @param {string} name
 * @returns {Array<{name:string, sections:Record<string,string[]>, raw:string}>}
 */
export function readAllPeople(name) {
  const out = [];
  for (const p of listPeople(name)) {
    const card = readPerson(name, p);
    if (card) out.push(card);
  }
  return out;
}

/**
 * 从人物卡里取某个小节的第一条（取不到返回空串）。
 *
 * @param {object} card
 * @param {string} section 小节名（如 '关系' / '常出现' / '近况'）
 * @param {number} [idx] 取第几条，默认 0
 * @returns {string}
 */
export function pickSection(card, section, idx = 0) {
  const arr = card?.sections?.[String(section)];
  if (!Array.isArray(arr) || !arr.length) return '';
  const i = Number.isInteger(idx) && idx >= 0 && idx < arr.length ? idx : 0;
  return String(arr[i] || '').trim();
}

export default { parsePersonCard, listPeople, readPerson, readAllPeople, pickSection };
