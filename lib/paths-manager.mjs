/**
 * paths-manager — 路径统一管理器（2026-12-06）

 * ══════════════════════════════════════════════════════════════════════════
 * 解决的问题

 *   重构工作区时，路径散落在 100+ 个文件里（硬编码 /sdcard/DSH/Bot/...）。
 *   每次移动目录都要全仓替换，容易漏、容易错。

 * 本管理器提供：

 *   1. **单一真相源**：所有路径在一个 JSON 里定义
 *   2. **可覆盖**：环境变量 / 配置文件都能改
 *   3. **可自建**：目录不存在时自动创建
 *   4. **可校验**：一条命令检查所有路径是否有效

 * ── 用法 ──────────────────────────────────────────────────────────────────

 * ```js
 * import { paths } from './paths-manager.mjs';

 * paths.workspace          // /sdcard/DSH/01-运行时
 * paths.bot                // {workspace}/Bot
 * paths.persona            // {bot}/人格
 * paths.card('爱莉希雅')    // {persona}/角色卡/爱莉希雅.md
 *
 * paths.ensure('persona'); // 目录不存在就建
 * paths.validate();        // 返回 { ok: [], missing: [] }
 * ```

 * ── 配置优先级 ────────────────────────────────────────────────────────────

 *   1. 环境变量（BNN_WS_ROOT / BNN_DATA_ROOT / ...）
 *   2. 配置文件 {DSH_HOME}/data/bnn-paths.json
 *   3. 自动推导（从本文件位置）
 * ══════════════════════════════════════════════════════════════════════════
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 本文件位置（用于自动推导）。 */
const SELF = fileURLToPath(import.meta.url);

/** 配置文件路径（可选，用户可覆盖）。 */
const CONFIG_PATH = process.env.BNN_PATHS_CONFIG
  || join(process.env.DSH_HOME || join(process.env.HOME || '', '.dsh'), 'data', 'bnn-paths.json');

/** 读配置文件（不存在/坏 JSON 都返回空对象）。 */
function readConfig() {
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) || {};
  } catch {
    return {};
  }
}

/**
 * 从「本文件位置」向上找 Bot 目录，返回 { workspace, runtime }。
 *
 * 本文件在 {WS}/01-运行时/Bot/dshqqbot/extension-packs/<pack>/lib/ 下。
 *
 *   · 找到 Bot ⇒ 它的父级是「运行时根」
 *   · 运行时根如果叫 01-运行时 ⇒ 工作区是再上一层
 *   · 否则（老布局）工作区就是运行时根本身
 */
function deriveRoots() {
  let cur = dirname(SELF);
  for (let i = 0; i < 10; i += 1) {
    const parent = dirname(cur);
    if (parent === cur) break;
    if (cur.endsWith('/Bot') || cur.endsWith('\\Bot')) {
      const runtimeRoot = parent;
      // 分区布局：{WS}/01-运行时/Bot ⇒ 工作区是再上一层
      if (/\/0\d-/.test(runtimeRoot)) {
        return { workspace: dirname(runtimeRoot), runtime: runtimeRoot };
      }
      // 老布局：{WS}/Bot ⇒ 工作区就是 runtimeRoot
      return { workspace: runtimeRoot, runtime: runtimeRoot };
    }
    cur = parent;
  }
  // 兜底：老布局（上 4 级）
  const fallback = resolve(dirname(SELF), '../../../..');
  return { workspace: fallback, runtime: fallback };
}

const DERIVED = deriveRoots();

const cfg = readConfig();

/** 工作区根（所有路径的锚点）。 */
export const WORKSPACE = resolve(
  process.env.BNN_WS_ROOT || cfg.workspace || DERIVED.workspace,
);

/** 运行时根（Bot 的父级）。分区布局下 = {WORKSPACE}/01-运行时；老布局 = {WORKSPACE}。 */
export const RUNTIME = resolve(
  process.env.BNN_RUNTIME_ROOT || cfg.runtime || DERIVED.runtime,
);

/** Bot 目录。 */
export const BOT = join(RUNTIME, 'Bot');

/** qqbot 数据根。 */
export const DATA_ROOT = resolve(process.env.QQBOT_DATA_ROOT || cfg.dataRoot || join(BOT, 'dshqqbot'));

/** 扩展共享数据。 */
export const EXT_DATA = join(DATA_ROOT, '.qqbot-extensions', 'data');

/** 人格根。 */
export const PERSONA = join(BOT, '人格');

/** 素材目录（都可被 cfg 覆盖）。 */
export const MATERIALS = Object.freeze({
  officialWiki: join(WORKSPACE, '02-资料', '官方百科'),
  elysia: join(WORKSPACE, '02-资料', '爱莉希雅'),
  paradise: join(WORKSPACE, '02-资料', '乐土'),
  paradiseNovel: join(WORKSPACE, '02-资料', '乐土小说'),
  ownerWorkspace: join(WORKSPACE, '02-资料', '主人工作区'),
});

/** 文档目录。 */
export const DOCS = Object.freeze({
  root: join(WORKSPACE, 'bot开发', '文档'),
  handbook: join(WORKSPACE, 'bot开发', '文档', '开发手册'),
  personaDesign: join(WORKSPACE, 'bot开发', '文档', '人格设计'),
  testReports: join(WORKSPACE, 'bot开发', '文档', '人格设计', '测试报告'),
  reviews: join(WORKSPACE, 'bot开发', '文档', '审查报告'),
});

/** 归档目录。 */
export const ARCHIVE = join(WORKSPACE, 'bot开发', '归档');   // 2026-12-09 新布局

/** 输出目录。 */
export const OUTPUT = Object.freeze({
  root: join(WORKSPACE, '05-输出'),
  export: join(WORKSPACE, '05-输出', '导出'),
});

/** 工具目录。 */
export const TOOLS = join(WORKSPACE, '06-工具');

/**
 * 便捷函数：拼常见路径。
 */
export const paths = Object.freeze({
  workspace: WORKSPACE,
  runtime: RUNTIME,
  bot: BOT,
  dataRoot: DATA_ROOT,
  extData: EXT_DATA,
  persona: PERSONA,
  materials: MATERIALS,
  docs: DOCS,
  archive: ARCHIVE,
  output: OUTPUT,
  tools: TOOLS,

  /** 角色卡路径。 */
  card: (name) => join(PERSONA, '角色卡', `${String(name || '').trim()}.md`),
  /** 规则目录。 */
  rules: () => join(PERSONA, '规则'),
  /** 事实库。 */
  facts: () => join(PERSONA, '事实库'),
  /** 黑话本。 */
  slang: (gid) => gid ? join(PERSONA, '黑话本', String(gid)) : join(PERSONA, '黑话本'),
  /** 任务中心。 */
  tasks: () => join(BOT, '任务中心'),
  /** 事件库。 */
  events: () => join(BOT, '事件库'),
});

/**
 * 确保目录存在（不存在就创建）。
 *
 * @param {string|string[]} keys paths 里的键，或绝对路径
 * @returns {{ created: string[], existed: string[] }}
 */
export function ensure(...keys) {
  const created = [];
  const existed = [];
  for (const key of keys.flat()) {
    const p = String(key || '').startsWith('/') ? key : paths[key];
    if (!p || typeof p !== 'string') continue;
    if (existsSync(p)) { existed.push(p); continue; }
    try {
      mkdirSync(p, { recursive: true });
      created.push(p);
    } catch { /* ignore */ }
  }
  return { created, existed };
}

/**
 * 校验所有关键路径是否存在。
 *
 * @returns {{ ok: Array<{name:string,path:string}>, missing: Array<{name:string,path:string}> }}
 */
export function validate() {
  const checks = [
    ['workspace', WORKSPACE],
    ['runtime', RUNTIME],
    ['bot', BOT],
    ['dataRoot', DATA_ROOT],
    ['extData', EXT_DATA],
    ['persona', PERSONA],
    ['persona/角色卡', join(PERSONA, '角色卡')],
    ['persona/规则', join(PERSONA, '规则')],
    ['persona/事实库', join(PERSONA, '事实库')],
    ['persona/黑话本', join(PERSONA, '黑话本')],
    ['任务中心', join(BOT, '任务中心')],
    ['事件库', join(BOT, '事件库')],
    ['docs', DOCS.root],
    ['archive', ARCHIVE],
  ];
  const ok = [];
  const missing = [];
  for (const [name, p] of checks) {
    (existsSync(p) ? ok : missing).push({ name, path: p });
  }
  return { ok, missing };
}

/**
 * 打印当前路径表（诊断用）。
 */
export function describe() {
  const lines = [
    '工作区:     ' + WORKSPACE,
    '运行时:     ' + RUNTIME,
    'Bot:        ' + BOT,
    '数据根:     ' + DATA_ROOT,
    '扩展数据:   ' + EXT_DATA,
    '人格:       ' + PERSONA,
    '文档:       ' + DOCS.root,
    '归档:       ' + ARCHIVE,
    '输出:       ' + OUTPUT.root,
    '工具:       ' + TOOLS,
  ];
  return lines.join('\n');
}

export default paths;
