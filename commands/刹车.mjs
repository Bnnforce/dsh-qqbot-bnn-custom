/**
 * /刹车 —— 查看/解冻止损状态（连续失败会冻结）
 *
 * ★ 2026-11-29 新增（方案 §10.6 命令补全）
 *
 * 纯读命令：只读本地状态文件，不调模型、不发消息。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { WORKSPACE_ROOT } from '../lib/pack-paths.mjs';

/** 是否主人（owner 名单为空时放行）。 */
function isOwnerCtx(ctx) {
  const owners = Array.isArray(ctx?.caps?.owners) ? ctx.caps.owners : (Array.isArray(ctx?.owners) ? ctx.owners : []);
  const isOwner = ctx?.caps?.user?.isOwner ?? ctx?.user?.isOwner ?? ctx?.isOwner;
  if (owners.length && isOwner !== true) return false;
  return true;
}

/** 读 JSON（失败返回 null）。 */
function readJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

/** 读文本（失败返回空串）。 */
function readText(p) {
  try { return readFileSync(p, 'utf8'); } catch { return ''; }
}

/** 自我目录。 */
const SELF_DIR = join(WORKSPACE_ROOT, 'Bot', '自我');

export default {
  name: ['刹车'],
  description: '查看/解冻止损状态（连续失败会冻结）',
  usage: '/刹车',

  async handler(ctx) {
    if (!isOwnerCtx(ctx)) return { kind: 'text', content: '你还没有该权限哦' };

    // 从消息里取子命令
    const text = String(ctx?.message?.content ?? ctx?.text ?? '').trim();
    const isUnfreeze = /解冻|unfreeze/i.test(text);

    const candidates = [
      join(process.env.DSH_HOME || '/data/user/0/com.dsharnessmobile.shell/files/home/.dsh', 'data', 'dsh-anti-ai-persona', 'circuit-breaker.json'),
      join(process.env.DSH_HOME || '/data/user/0/com.dsharnessmobile.shell/files/home/.dsh', 'data', 'bnn-botbox', 'circuit-breaker.json'),
    ];
    let stFile = '';
    for (const c of candidates) { if (existsSync(c)) { stFile = c; break; } }

    if (!stFile) {
      return { kind: 'text', content: '🛑 止损状态：正常\n\n从未冻结过（还没有连续失败记录）。' };
    }

    const j = readJson(stFile) || {};
    const frozen = j.frozen === true;

    if (isUnfreeze) {
      if (!frozen) return { kind: 'text', content: '🛑 当前没有冻结，不需要解冻。' };
      try {
        const { writeFileSync } = await import('node:fs');
        writeFileSync(stFile, JSON.stringify({ ...j, frozen: false, unfrozenAt: Date.now(), unfrozenBy: 'owner-command' }, null, 2), 'utf8');
        return { kind: 'text', content: '✅ 已解冻。\n\n她会重新开始做事。如果再次连续失败会自动重新冻结。' };
      } catch (e) {
        return { kind: 'text', content: '❌ 解冻失败：' + (e instanceof Error ? e.message : String(e)) };
      }
    }

    const lines = ['🛑 止损状态', ''];
    if (frozen) {
      lines.push('状态：🔴 已冻结');
      lines.push('原因：' + (j.reason || '连续失败'));
      const since = Number(j.frozenAt) || 0;
      if (since > 0) {
        const mins = Math.floor((Date.now() - since) / 60000);
        lines.push('冻结于：' + new Date(since).toLocaleString('zh-CN') + '（' + mins + ' 分钟前）');
      }
      lines.push('');
      lines.push('用 /刹车 解冻 可以手动解冻。');
    } else {
      lines.push('状态：🟢 正常（未冻结）');
      const fails = Number(j.consecutiveFailures) || 0;
      if (fails > 0) lines.push('连续失败：' + fails + ' 次');
    }
    return { kind: 'text', content: lines.join('\n') };
  },
};
