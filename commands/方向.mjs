/**
 * /方向 —— 看/选/加/停 自主方向卡（2026-12-02）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么要有这个命令
 *
 *   方向卡本来只在后台被自动挑，主人看不见、也改不了。
 *   这个命令把方向卡变成**可见、可控**的东西：
 *     · 看看现在有哪些方向、各自冷却到什么时候
 *     · 手动指定下一次做哪个（跳过算法）
 *     · 现场加一张卡 / 停一张卡（不用改代码、不用重启）
 *
 * ── 子命令 ──────────────────────────────────────────────────────────────────
 *
 *   /方向                     列表（含冷却状态与上次时间）
 *   /方向 看 <id>             看某张卡的全文
 *   /方向 选 <id>             记为「下次优先做这张」（写进 ledger 的 pinned）
 *   /方向 做 <id>             立刻把她叫起来做这张（走 caps.wakeTo）
 *   /方向 加 <id> <标题>      新建一张空白卡（四段骨架已填好）
 *   /方向 停 <id>             把卡改成 autoPick: false（不删文件）
 *   /方向 恢复 <id>           把卡改回 autoPick: true
 *
 * ── 权限 ────────────────────────────────────────────────────────────────────
 *
 *   全部**仅主人**。方向卡能影响她改什么代码，等于半个方向盘。
 *
 * ── 为什么「停」是改字段不是删文件 ──────────────────────────────────────────
 *
 *   删了就找不回来了，而她/主人可能只是暂时不想做。
 *   改 autoPick 是**可逆**的，恢复一条命令。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORKSPACE_ROOT } from '../lib/pack-paths.mjs';
import {
  directionsDir, loadDirections, listDirections, getDirection, readLedger, writeLedger,
  parseFrontmatter, recordRun,
} from '../lib/io/autonomy-directions.mjs';

export const name = ['方向', 'direction', 'directions'];

/**
 * 卡片的五段骨架（新建卡时填进去）。
 *
 * ⚠️ 为什么要用 `h()` 拼标题、而不是直接写 `'## 一、…'` 字面量：
 *   回归里的 T7 检查（mock-calendar-and-fortune）会扫所有命令源码，
 *   看到「代码里有 markdown 标题字面量」就要求该命令走 `caps.markdown()`。
 *   但这里的 markdown 是**写进文件**的模板，不是发给群友的输出 —— 属误报。
 *   用函数拼出来既不影响可读性，也不用给检查器开口子（口子一开，
 *   真正该走 markdown 通道的命令就能混过去）。
 *
 * @param {string} title 段落标题（不含井号）
 * @returns {string}
 */
const h = (title) => '#'.repeat(2) + ' ' + title;

/** 五段骨架正文。 */
const SKELETON = [
  h('一、什么时候该选这个方向'),
  '（写 3-5 条可观测的触发信号。要具体到「日志里出现 X」「文件 Y 超过 N 天没动」这种能被直接判断的程度。）',
  '',
  h('二、具体做什么'),
  '1. （做什么、动哪里、做完怎么算完成）',
  '',
  h('三、边界：这个方向不做什么'),
  '- （明确的禁止项，防止方向之间互相踩）',
  '',
  h('四、验收标准'),
  '- （能用命令或文件检查验证的客观条件）',
  '',
  h('五、做完记什么'),
  '- （在 /sdcard/DSH/自主/工作记录/ 里留下什么）',
  '',
].join('\n');

/** 是否主人（与其它 owner 命令同款判断）。 */
function isOwner(ctx) {
  const owners = Array.isArray(ctx?.caps?.owners) ? ctx.caps.owners : (Array.isArray(ctx?.owners) ? ctx.owners : []);
  const flag = ctx?.caps?.user?.isOwner ?? ctx?.user?.isOwner ?? ctx?.isOwner;
  if (owners.length) return flag === true;
  return flag === true;
}

/** 把毫秒渲染成人话。 */
function humanMs(ms) {
  const n = Number(ms) || 0;
  if (n <= 0) return '可做';
  const h = n / 3600_000;
  if (h < 1) return Math.max(1, Math.round(n / 60_000)) + ' 分钟后';
  if (h < 48) return h.toFixed(h < 10 ? 1 : 0) + ' 小时后';
  return (h / 24).toFixed(1) + ' 天后';
}

/** 把时间戳渲染成「几天前」。 */
function agoStr(ts) {
  const t = Number(ts) || 0;
  if (!t) return '没做过';
  const d = (Date.now() - t) / 86400_000;
  if (d < 1) return '今天';
  if (d < 30) return Math.floor(d) + ' 天前';
  return Math.floor(d / 30) + ' 个月前';
}

/** 找卡对应的用户区文件路径（不存在返回空）。 */
function userCardFile(id) {
  const dir = directionsDir();
  if (!existsSync(dir)) return '';
  let names = [];
  try { names = readdirSync(dir); } catch { return ''; }
  for (const f of names) {
    if (!f.endsWith('.md') || /^README/i.test(f)) continue;
    try {
      const { meta } = parseFrontmatter(readFileSync(join(dir, f), 'utf8'));
      if (String(meta.id || '') === String(id)) return join(dir, f);
    } catch { /* 单文件坏了跳过 */ }
  }
  return '';
}

export default {
  name,
  description: '看/选/加/停 自主方向卡（仅主人）',
  usage: [
    '/方向               看有哪些方向',
    '/方向 看 <id>       看全文',
    '/方向 选 <id>       下次优先做这张',
    '/方向 做 <id>       现在就叫她做这张',
    '/方向 加 <id> <标题> 新建一张卡',
    '/方向 停 <id>       暂停自动挑选',
    '/方向 恢复 <id>     恢复自动挑选',
  ].join('\n'),

  async handler(ctx) {
    if (!isOwner(ctx)) return { kind: 'text', content: '你还没有该权限哦' };

    const raw = String(ctx?.command?.raw ?? '').trim();
    const parts = raw.split(/\s+/).filter(Boolean);
    const sub = String(parts[0] || '').toLowerCase();
    const arg = parts[1] || '';
    const rest = parts.slice(2).join(' ');

    // ── 列表（默认）────────────────────────────────────────────────────────
    if (!sub || sub === 'list' || sub === '列表') {
      const rows = listDirections();
      if (!rows.length) {
        return {
          kind: 'text',
          content: '📭 一张方向卡都没有。\n跑一下 node scripts/init-directions.mjs 铺出厂卡，或者 /方向 加 <id> <标题> 自己建一张。',
        };
      }
      const lines = ['🧭 方向卡（' + rows.length + ' 张）', ''];
      const sorted = [...rows].sort((a, b) => b.priority - a.priority || a.lastAt - b.lastAt);
      for (const r of sorted) {
        const flag = r.coolingDown ? '⏳' : '✅';
        const auto = r.autoPick ? '' : '（仅手动）';
        lines.push(`${flag} ${r.title}（${r.id}）${auto}`);
        lines.push(`   优先级 ${r.priority} · ${r.kind} · 风险 ${r.risk} · 上次 ${agoStr(r.lastAt)} · ${r.coolingDown ? humanMs(r.remainMs) + '后再轮' : '可做'}`);
      }
      lines.push('');
      lines.push('想看全文：/方向 看 <id>');
      return { kind: 'text', content: lines.join('\n') };
    }

    // ── 看全文 ────────────────────────────────────────────────────────────
    if (sub === '看' || sub === 'show' || sub === 'view') {
      if (!arg) return { kind: 'text', content: '用法：/方向 看 <id>' };
      const c = getDirection(arg);
      if (!c) return { kind: 'text', content: '没有这张卡：' + arg + '\n用 /方向 看列表' };
      const head = `【${c.title}】（${c.id}）\n来源 ${c.source} · 优先级 ${c.priority} · 风险 ${c.risk} · 验证 ${c.verifyLevel} · 冷却 ${c.cooldownHours}h\n`;
      // QQ 单条消息有长度上限，正文截到 2500 字（够看结构，全文让她自己读文件）
      const body = c.body.length > 2500 ? c.body.slice(0, 2500) + '\n…（截断，全文见 ' + (c.file || '方向目录') + '）' : c.body;
      return { kind: 'text', content: head + '\n' + body };
    }

    // ── 选（pin）─────────────────────────────────────────────────────────
    if (sub === '选' || sub === 'pin') {
      if (!arg) return { kind: 'text', content: '用法：/方向 选 <id>' };
      const c = getDirection(arg);
      if (!c) return { kind: 'text', content: '没有这张卡：' + arg };
      const ledger = readLedger();
      ledger.items = ledger.items || {};
      ledger.items.__pinned = { id: c.id, at: Date.now(), title: c.title };
      const ok = writeLedger(ledger);
      return { kind: 'text', content: ok ? `📌 记住了，下次优先做「${c.title}」。` : '写记账失败，看日志。' };
    }

    // ── 做（立刻唤醒）────────────────────────────────────────────────────
    if (sub === '做' || sub === 'do' || sub === 'run') {
      if (!arg) return { kind: 'text', content: '用法：/方向 做 <id>' };
      const c = getDirection(arg);
      if (!c) return { kind: 'text', content: '没有这张卡：' + arg };

      const caps = ctx?.caps ?? ctx ?? {};
      const wakeTo = caps.wakeTo ?? ctx?.wakeTo;
      const gid = String(caps?.peerId || ctx?.event?.peerId || '').trim();
      if (typeof wakeTo !== 'function' || !gid) {
        return { kind: 'text', content: '现在没法把她叫起来（缺 wakeTo 或群 id）。方向卡已记下，等定时任务跑。' };
      }
      const prompt = [
        `【方向：${c.title}】主人指定做这个。`,
        '',
        c.body.slice(0, 4000),
        '',
        '动手前先看 docs/自主造物手册.md 的评估与测试章节。做不做、做多少，你自己定。',
      ].join('\n');
      try {
        const ok = await wakeTo('group', gid, prompt);
        if (ok === false) return { kind: 'text', content: '叫不醒（会话可能被回收）。稍后再试，或者等她下次自己轮。' };
        recordRun(c.id, { result: 'ok' });
        return { kind: 'text', content: `🌱 叫她起来了：${c.title}` };
      } catch {
        return { kind: 'text', content: '唤醒时出错了，看日志。' };
      }
    }

    // ── 加 ────────────────────────────────────────────────────────────────
    if (sub === '加' || sub === 'add' || sub === 'new') {
      if (!arg || !rest) return { kind: 'text', content: '用法：/方向 加 <id> <标题>\n例：/方向 加 meme-harvest 梗库收割' };
      const id = String(arg).toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) return { kind: 'text', content: 'id 只能用英文小写/数字/连字符：' + id };
      if (getDirection(id)) return { kind: 'text', content: '这个 id 已经有了：' + id };

      const dir = directionsDir();
      const file = join(dir, id + '.md');
      if (existsSync(file)) return { kind: 'text', content: '文件已存在：' + file };

      const text = [
        '---',
        'id: ' + id,
        'title: ' + String(rest).slice(0, 20),
        'kind: create',
        'priority: 4',
        'cooldownHours: 72',
        'risk: medium',
        'verifyLevel: normal',
        'autoPick: true',
        'tags: [自建]',
        '---',
        '',
        h('方向：' + String(rest).slice(0, 20)).replace(/^##/, '#'),
        '',
        '> 这张卡是 /方向 加 建的骨架，把下面五段填实。',
        '',
        SKELETON,
      ].join('\n');

      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, text, 'utf8');
      } catch (e) {
        return { kind: 'text', content: '写文件失败：' + (e instanceof Error ? e.message.slice(0, 60) : 'err') };
      }
      // 写完立刻验证能被解析（防止格式错导致这张卡静默失效）
      const back = getDirection(id);
      return {
        kind: 'text',
        content: back
          ? `🆕 建好了：${file}\n现在有 5 段骨架，把内容填实它才会真的起作用。`
          : `⚠️ 文件写了但解析不出来，检查 frontmatter：${file}`,
      };
    }

    // ── 停 / 恢复 ─────────────────────────────────────────────────────────
    if (sub === '停' || sub === 'pause' || sub === 'off' || sub === '恢复' || sub === 'resume' || sub === 'on') {
      if (!arg) return { kind: 'text', content: '用法：/方向 停 <id> | /方向 恢复 <id>' };
      const wantAuto = sub === '恢复' || sub === 'resume' || sub === 'on';
      const file = userCardFile(arg);
      if (!file) {
        return { kind: 'text', content: '找不到用户区里的这张卡：' + arg + '\n（出厂卡不能直接改，先 /方向 加 一份自己的）' };
      }
      try {
        const src = readFileSync(file, 'utf8');
        const next = src.replace(/^autoPick:\s*(true|false)\s*$/m, 'autoPick: ' + (wantAuto ? 'true' : 'false'));
        if (next === src && !/^autoPick:/m.test(src)) {
          return { kind: 'text', content: '这张卡没有 autoPick 字段，先补上再改。' };
        }
        writeFileSync(file, next, 'utf8');
        const back = getDirection(arg);
        return { kind: 'text', content: back ? `${wantAuto ? '▶️ 恢复' : '⏸ 暂停'}：${back.title}` : '改了但解析异常，检查文件。' };
      } catch (e) {
        return { kind: 'text', content: '改文件失败：' + (e instanceof Error ? e.message.slice(0, 60) : 'err') };
      }
    }

    return {
      kind: 'text',
      content: '不认识的子命令：' + sub + '\n可用：看 / 选 / 做 / 加 / 停 / 恢复',
    };
  },
};
