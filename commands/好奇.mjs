/**
 * /好奇 —— 查看她最近在琢磨什么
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
  name: ['好奇'],
  description: '查看她最近在琢磨什么',
  usage: '/好奇',

  async handler(ctx) {
    if (!isOwnerCtx(ctx)) return { kind: 'text', content: '你还没有该权限哦' };

    const files = [
      join(SELF_DIR, '我的好奇.md'),
      join(WORKSPACE_ROOT, 'Bot', 'dshqqbot', '.qqbot-extensions', 'data', 'curiosity.json'),
    ];

    const lines = ['🔍 她最近在琢磨的', ''];
    let found = false;

    // ① 自我文件里的好奇
    const curios = readText(files[0]).trim();
    if (curios) {
      found = true;
      const items = curios.split('\n').map(l => l.replace(/^[-*\d.、\s]+/, '').trim()).filter(Boolean).slice(0, 10);
      lines.push('【我的好奇.md】' + items.length + ' 条');
      for (const it of items) lines.push('  · ' + it.slice(0, 60));
      lines.push('');
    }

    // ② 好奇队列 JSON
    const q = readJson(files[1]);
    if (q) {
      found = true;
      const list = Array.isArray(q) ? q : (Array.isArray(q.items) ? q.items : []);
      lines.push('【好奇队列】' + list.length + ' 条');
      for (const it of list.slice(0, 10)) {
        const t = typeof it === 'string' ? it : (it?.text || it?.topic || JSON.stringify(it).slice(0, 50));
        lines.push('  · ' + String(t).slice(0, 60));
      }
    }

    if (!found) {
      lines.push('（还没有好奇记录）');
      lines.push('');
      lines.push('说明：好奇队列目前只能手动添加（方案 §10.1 #8 计划做自动补充）。');
    }
    return { kind: 'text', content: lines.join('\n') };
  },
};
