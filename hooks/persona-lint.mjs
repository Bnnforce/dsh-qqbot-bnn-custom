/**
 * persona-lint — 角色/规则关键硬规则巡检（只告警，不阻断、不改文件）
 *
 * 2026-11-01：人格已改成目录结构（人格/规则/*.md + 人格/角色卡/*.md），
 * 旧实现还在读 `人格/角色卡.md` 这个已删除的扁平文件 ⇒ 永远报 8 条缺失。
 * 现在按目录读取：硬规则标记扫 规则/ 全部文件，角色卡单独检查是否为空/过短。
 *
 * 2026-11-04（阶段 1 收编）：**节律交给中央调度器**。
 *   原来这里自带 `setInterval(120s)`。现在只把 `lint(env)` 这个闭包登记给任务中心，
 *   多久跑一次由 `{工作区}/任务中心/tasks.json` 的 `ext-persona-lint`（everyMs=120000）决定。
 *   ① 启动时仍先跑一次（与之前行为一致，保证启动即有一份巡检结果）；
 *   ② 引擎缺席（被停用/加载失败）时**自动降级**回自带定时器 —— 绝不因为调度器出问题就丢巡检。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { writeJsonAtomic } from '../lib/pure/atomic.mjs';
import { join } from 'node:path';
import { EXT_DATA, WORKSPACE_ROOT } from '../lib/pack-paths.mjs';
import { PERSONA_ROOT } from '../lib/dirs.mjs';
import { registerWithFallback } from './zz-central-scheduler.mjs';
import { DATA_ROOT } from '../lib/pack-paths.mjs';

export const name = 'persona-lint';

const RULES_DIR = join(PERSONA_ROOT, '规则');
const CARDS_DIR = join(PERSONA_ROOT, '角色卡');
const OUT = join(EXT_DATA, 'persona-lint.json');
const MARKERS = ['P0', 'P0M', 'P0O', 'P0C', 'P0R', 'P0G', 'P0T', 'P1Q'];

/**
 * ★ 2026-11-29 新增：角色卡基线（防造物改坏）
 *
 * 背景：造物白名单实际允许她改任何文件（isEditable 只挡 '..'），
 *   包括刚校准过的角色卡。她更熟悉的写法是"温柔女友"版，
 *   一旦改回去，42 条示例和 37/15/17/13/10/2 的配比就散了。
 *
 * 这里不阻止她改（那是 R9 的设计），只做**偏离检测**：
 *   · 示例条数掉下 30 → 说明被大幅删改
 *   · 核心词消失 → 说明关键段落被删
 *   · 文件骤缩 → 说明被截断
 * 偏离写进 persona-lint.json 的 cardBaseline 字段，供事后复查。
 */
const CARD_BASELINE = Object.freeze({
  minExamples: 12,          // v10.0 精简版 17 条（v8/v9 是 42 条，格式也不同）
  minBytes: 6000,           // v10.0 = 9353 字节
  // ★ 2026-12-06 修：原基线词是给 v8/v9 卡定的（'神的女儿' / '七个手段' 在 v10.0
  //   已被删除——v10 走"精简版"，那些段落主动去掉了）。基线没跟着卡走，
  //   于是每次巡检都误报 status=warn，灯永远亮着，等于没有告警。
  //   现在换成 v10.0 真实存在的身份锚点（各出现 ≥1 次，且都是不可删的核心设定）。
  mustHave: ['第零律者', '轻是盔甲', '逐火十三英桀', '输出前自检'],
});

/**
 * 数角色卡里的范例条数。
 *
 * ★ 2026-12-06 修：原来只认 `**群友**` 前缀（v8/v9 的写法）。
 *   v10.0 把范例改成了代码块 `「问」 → 「答」`，旧正则恒为 0 条 → 每次误报"掉到 0 条"。
 *   现在两种格式都认，取合计。
 */
function countExamples(text) {
  const legacy = (text.match(/^\*\*群友\*\*/gm) || []).length;   // v8/v9：**群友**：…
  const compact = (text.match(/^「[^」]*」\s*→/gm) || []).length;  // v10：  「问」 → 「答」
  return legacy + compact;
}

/** 检查角色卡是否偏离基线。 */
export function checkCardBaseline(cardText) {
  const text = String(cardText || '');
  if (!text) return { ok: false, reason: 'card-empty', deviations: ['角色卡为空'] };
  const deviations = [];
  const examples = countExamples(text);
  if (examples < CARD_BASELINE.minExamples) {
    deviations.push('范例从 ' + CARD_BASELINE.minExamples + ' 条掉到 ' + examples + ' 条');
  }
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes < CARD_BASELINE.minBytes) {
    deviations.push('字节从约 10KB 缩到 ' + bytes);
  }
  for (const w of CARD_BASELINE.mustHave) {
    if (!text.includes(w)) deviations.push('缺失「' + w + '」');
  }
  return { ok: deviations.length === 0, examples, bytes, deviations };
}
/** 降级用的原节律（仅当任务中心没接管时才生效）。 */
const FALLBACK_MS = 120_000;

let lastSig = '';

function readDirText(dir) {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith('.md') && !f.includes('.bak'))
      .sort()
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n');
  } catch { return ''; }
}

function lint(env) {
  try {
    const rulesText = readDirText(RULES_DIR);
    const cardsText = readDirText(CARDS_DIR);
    const missing = MARKERS.filter((m) => !new RegExp(`(^|[^A-Z0-9])${m}([^A-Z0-9]|$)`).test(rulesText));
    const cardCount = cardsText ? readdirSync(CARDS_DIR).filter((f) => f.endsWith('.md') && !f.includes('.bak')).length : 0;
    // ★ 2026-11-29：角色卡基线偏离检测（只告警，不阻断、不改文件）
    let cardBaseline = null;
    try {
      const firstCard = readdirSync(CARDS_DIR)
        .filter((f) => f.endsWith('.md') && !f.includes('.bak'))
        .sort()[0];
      if (firstCard) cardBaseline = checkCardBaseline(readFileSync(join(CARDS_DIR, firstCard), 'utf8'));
    } catch { /* ignore */ }
    const row = {
      timestamp: new Date().toISOString(),
      roots: { rules: RULES_DIR, cards: CARDS_DIR },
      missing,
      chars: { rules: rulesText.length, cards: cardsText.length },
      cards: cardCount,
      emptyCards: cardCount === 0,
      cardBaseline,
      status: missing.length || cardCount === 0 || (cardBaseline && !cardBaseline.ok) ? 'warn' : 'ok',
    };
    // ★ 2026-12-06 修：sig 原来不含 cardBaseline，导致"角色卡被改坏"这类变化
    //   永远不会落盘 —— 文件停在旧结果上，告警形同虚设（旧值 status=warn 一直挂着）。
    //   现在把 cardBaseline 的判定结果也纳入签名。
    const sig = JSON.stringify([row.missing, row.cards, row.emptyCards, row.cardBaseline]);
    if (sig !== lastSig) {
      mkdirSync(EXT_DATA, { recursive: true });
      writeJsonAtomic(OUT, row);
      lastSig = sig;
      if (missing.length) {
        try { (env.logger ?? env.log)?.warn?.(`[persona-lint] 规则目录缺少标记: ${missing.join(',')}`); } catch { /* ignore */ }
      }
      if (!cardCount) {
        try { (env.logger ?? env.log)?.warn?.('[persona-lint] 角色卡目录为空'); } catch { /* ignore */ }
      }
    }
    return row;
  } catch { return { status: 'error' }; }
}

export async function run(env) {
  lint(env); // 启动即跑一次（与收编前一致）
  // 节律交给中央调度器；引擎若缺席，3 秒后自动降级为自带 120s 定时器
  registerWithFallback('persona-lint', () => lint(env), {
    env, fallbackMs: FALLBACK_MS, label: 'persona-lint', meta: { id: 'ext-persona-lint' },
  });
  return 'ok';
}
export default { name, run };
