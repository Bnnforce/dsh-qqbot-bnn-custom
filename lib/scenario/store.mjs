/**
 * scenario/store — 场景数据层：读、校验、可用性探测。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 什么是「场景」（scenario）
 *
 *   一个角色**生活的世界**：有哪些地方、有哪些人、这个点通常在做什么。
 *   它回答「她现在在哪儿、身边有谁、这个时辰过的什么日子」，
 *   而**不是**「她是什么性格」（那是人格卡的事）。
 *
 *   为什么需要这一层：
 *     · 人格卡     —— 静态设定，回答「她是谁」
 *     · 场景       —— 空间与人，回答「她在哪个世界、和谁一起」
 *     · 生活流     —— 时间切片，回答「这一小时她做了什么」
 *   缺了中间这层，她只能说「我在发呆」，说不清在哪儿发呆、身边有没有人。
 *
 * ── 开源优先的三条设计约束 ──────────────────────────────────────────────────
 *
 *   ① **零角色耦合**
 *      本模块不认识任何具体角色名。所有内容都在数据文件里，
 *      换角色 = 换目录，不改一行代码。代码里出现具体人名地名即为 bug。
 *
 *   ② **缺数据不报错（失败关闭）**
 *      没有场景目录 → `available()` = false → 上游退回旧行为。
 *      功能消失，但不影响任何既有链路。
 *
 *   ③ **徒手可写**
 *      Markdown + JSON + JSONL。不需要 YAML 解析器、数据库、构建步骤。
 *      非程序员也能改内容，这是开源可维护性的底线。
 *
 * ── 目录契约 ───────────────────────────────────────────────────────────────
 *
 *   {WORKSPACE}/Bot/场景/<name>/
 *   ├── scene.json      必需：元数据（含时段定义、开关）
 *   ├── 场景描述.md      可选：世界是什么样的（注入用）
 *   ├── 场所.md          可选：有哪些地方
 *   ├── 人物/            可选：身边有谁（一人一文件，文件名即人物名）
 *   └── 年表.jsonl       可选：连续发生的事（自动累积）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { WORKSPACE_ROOT } from '../pack-paths.mjs';

// ─────────────────────────────────────────────────────────────────────────
// 一、路径
// ─────────────────────────────────────────────────────────────────────────

/**
 * 场景根目录：`{WORKSPACE}/Bot/场景`。
 *
 * 可用 `BNN_SCENARIO_ROOT` 覆盖（测试隔离 / 多工作区）。
 * 与曲库、美图库、事件库同级，都是「素材」而非「代码」。
 *
 * @returns {string}
 */
export function scenarioRoot() {
  const fromEnv = String(process.env.BNN_SCENARIO_ROOT || '').trim();
  if (fromEnv) return fromEnv;
  return join(WORKSPACE_ROOT, 'Bot', '场景');
}

/** 某个场景的目录：`<root>/<name>`。 */
export function scenarioDir(name) {
  return join(scenarioRoot(), String(name || ''));
}

// ─────────────────────────────────────────────────────────────────────────
// 二、可用性探测（开源关键：没有场景时安静地什么都不做）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 探测某个场景是否可用。
 *
 * 「可用」的判据只有一条：**目录存在且 scene.json 能解析出 name**。
 * 其余文件（场所/人物/描述）全部可选 —— 少一个只是少一点色彩，不是错误。
 *
 * @param {string} name 场景名（目录名）
 * @returns {{ok:boolean, dir:string, reason?:string}}
 */
export function probe(name) {
  const n = String(name || '').trim();
  if (!n) return { ok: false, dir: '', reason: 'empty-name' };
  // 防路径穿越：场景名只允许字母数字、下划线、连字符、中文
  if (!/^[\w\u4e00-\u9fa5-]+$/.test(n)) return { ok: false, dir: '', reason: 'invalid-name' };
  const dir = scenarioDir(n);
  try {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return { ok: false, dir, reason: 'no-dir' };
  } catch { return { ok: false, dir, reason: 'stat-failed' }; }
  const meta = readMeta(n);
  if (!meta) return { ok: false, dir, reason: 'no-meta' };
  return { ok: true, dir };
}

/**
 * 列出所有可用场景名（按目录名排序）。
 * 用于「多场景共存」的部署：一个工作区可以放好几个世界。
 *
 * @returns {string[]}
 */
export function listScenarios() {
  const root = scenarioRoot();
  try {
    if (!existsSync(root)) return [];
    return readdirSync(root)
      .filter((f) => {
        try { return statSync(join(root, f)).isDirectory(); } catch { return false; }
      })
      .filter((f) => probe(f).ok)
      .sort();
  } catch { return []; }
}

// ─────────────────────────────────────────────────────────────────────────
// 三、读取（全部失败关闭，绝不抛）
// ─────────────────────────────────────────────────────────────────────────

/** 读 JSON（失败返回 null，绝不抛）。 */
function readJsonSafe(file) {
  try {
    const raw = readFileSync(file, 'utf8');
    const j = JSON.parse(raw);
    return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
  } catch { return null; }
}

/** 读文本（失败返回空串）。 */
function readTextSafe(file) {
  try {
    if (!existsSync(file)) return '';
    return String(readFileSync(file, 'utf8') || '');
  } catch { return ''; }
}

/**
 * 读场景元数据。
 *
 * scene.json 的最小形状（其余字段一律可选）：
 * ```json
 * {
 *   "name": "elysium",
 *   "displayName": "往世乐土",
 *   "slots": [ { "id": "morning", "from": 6, "to": 11, "label": "清晨" }, ... ],
 *   "speaker": "她"
 * }
 * ```
 *
 * @returns {object|null}
 */
export function readMeta(name) {
  const j = readJsonSafe(join(scenarioDir(name), 'scene.json'));
  if (!j) return null;
  const nm = String(j.name || '').trim();
  if (!nm) return null;
  return j;
}

export default {
  scenarioRoot,
  scenarioDir,
  probe,
  listScenarios,
  readMeta,
};
