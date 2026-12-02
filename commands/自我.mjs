/**
 * /自我 —— 查看她现在认为的自己（注入内容）
 *
 * ★ 2026-11-29 新增（方案 §10.6 命令补全）
 *
 * 纯读命令：只读本地状态文件，不调模型、不发消息。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { WORKSPACE_ROOT } from '../lib/pack-paths.mjs';

/** 是否主人（owner 名单为空时放行）。 */
function isOwnerCtx(ctx) {
  const owners = Array.isArray(ctx?.caps?.owners) ? ctx.caps.owners : (Array.isArray(ctx?.owners) ? ctx.owners : []);
  const isOwner = ctx?.caps?.user?.isOwner ?? ctx?.user?.isOwner ?? ctx?.isOwner;
  if (owners.length && isOwner !== true) return false;
  return true;
}

function readJson(p) { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } }
function readText(p) { try { return readFileSync(p, 'utf8'); } catch { return ''; } }

/** 自我目录。 */
const SELF_DIR = join(WORKSPACE_ROOT, 'Bot', '自我');
/** DSH 数据目录。 */
const DATA_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'data');

export default {
  name: ['自我'],
  description: '查看她现在认为的自己（注入内容）',
  usage: '/自我',

  async handler(ctx) {
    if (!isOwnerCtx(ctx)) return { kind: 'text', content: '你还没有该权限哦' };

    // 注入的 9 个文件（与 self-store TIERED_BUDGET 对齐）
    const ORDER = ['我是谁.md','我想要什么.md','我怎么想事.md','我的规则.md','我知道的.md','我猜想的.md','我的好奇.md','我的技能.md','我拿不准的事.md'];
    const BUDGET = { '我是谁.md':200,'我想要什么.md':150,'我怎么想事.md':120,'我的规则.md':80,'我知道的.md':80,'我猜想的.md':80,'我的好奇.md':100,'我的技能.md':120,'我拿不准的事.md':100 };

    const lines = ['🪞 她现在的自我（每次说话都注入这些）', ''];
    let total = 0;
    for (const name of ORDER) {
      const p = join(SELF_DIR, name);
      const txt = readText(p).trim();
      const budget = BUDGET[name] || 80;
      const len = [...txt].length;
      total += Math.min(len, budget);
      lines.push('【' + name.replace('.md','') + '】' + len + '/' + budget + ' 字');
      if (!txt) { lines.push('（空）'); }
      else {
        const clipped = [...txt].slice(0, 120).join('');
        lines.push(clipped + (len > 120 ? '…' : ''));
      }
      lines.push('');
    }
    lines.push('—— 合计约 ' + total + ' / 1030 字预算');
    return { kind: 'text', content: lines.join('\n') };
  },
};
