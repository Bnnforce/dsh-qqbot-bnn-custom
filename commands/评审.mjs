/**
 * /评审 —— 查看评测器状态（严格度/通过率/隐藏检查）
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
  name: ['评审'],
  description: '查看评测器状态（严格度/通过率/隐藏检查）',
  usage: '/评审',

  async handler(ctx) {
    if (!isOwnerCtx(ctx)) return { kind: 'text', content: '你还没有该权限哦' };

    // feedback-evolve 的状态文件
    const candidates = [
      join(DATA_DIR, 'dsh-anti-ai-persona', 'feedback-evolve.json'),
      join(DATA_DIR, 'bnn-botbox', 'feedback-evolve.json'),
      join(WORKSPACE_ROOT, 'Bot', 'dshqqbot', '.qqbot-extensions', 'data', 'feedback-evolve.json'),
    ];
    let stFile = '';
    for (const c of candidates) { if (existsSync(c)) { stFile = c; break; } }

    const lines = ['⚖️ 评测器状态', ''];
    if (!stFile) {
      lines.push('（还没有评审记录）');
      lines.push('');
      lines.push('说明：feedback-evolve 已接入 self-evolve-task（2026-11-29）。');
      lines.push('等下一次自进化评审后就会有数据。');
      lines.push('');
      lines.push('它会做三件事：');
      lines.push('  ① 隐藏检查项（她看不到的标准）');
      lines.push('  ② 动态收紧（通过率太高 → 加严）');
      lines.push('  ③ 退回追踪（过了但后来出问题的 → 下次加严）');
    } else {
      const j = readJson(stFile) || {};
      lines.push('严格度：' + (j.strictness ?? '默认'));
      lines.push('通过率：' + (j.passRate != null ? (Number(j.passRate) * 100).toFixed(1) + '%' : '未知'));
      lines.push('评审次数：' + (j.total ?? 0));
      lines.push('退回记录：' + (Array.isArray(j.regressions) ? j.regressions.length : 0) + ' 条');
      const at = Number(j.updatedAt) || 0;
      if (at > 0) lines.push('更新时间：' + new Date(at).toLocaleString('zh-CN'));
    }
    return { kind: 'text', content: lines.join('\n') };
  },
};
