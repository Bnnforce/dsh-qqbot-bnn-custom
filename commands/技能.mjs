/**
 * /技能 —— 查看她学会了什么（从失败提炼的做法）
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
  name: ['技能'],
  description: '查看她学会了什么（从失败提炼的做法）',
  usage: '/技能',

  async handler(ctx) {
    if (!isOwnerCtx(ctx)) return { kind: 'text', content: '你还没有该权限哦' };

    const skillFile = join(SELF_DIR, '我的技能.md');
    const txt = readText(skillFile).trim();

    const lines = ['🎓 她学会的东西', ''];
    if (!txt) {
      lines.push('（还没有技能记录）');
      lines.push('');
      lines.push('说明：技能来自「同一类失败 >= 2 次」的反思固化（方案 §10.1 #9 计划做自动统计验证次数）。');
    } else {
      const items = txt.split('\n').filter(l => /^[-*\d]/.test(l.trim())).map(l => l.replace(/^[-*\d.、\s]+/, '').trim()).filter(Boolean);
      const chars = [...txt].length;
      lines.push('共 ' + items.length + ' 条 / ' + chars + ' 字（注入预算 120 字）');
      lines.push('');
      for (const it of items.slice(0, 15)) lines.push('  · ' + it.slice(0, 70));
      if (items.length > 15) lines.push('  …还有 ' + (items.length - 15) + ' 条');
    }
    return { kind: 'text', content: lines.join('\n') };
  },
};
