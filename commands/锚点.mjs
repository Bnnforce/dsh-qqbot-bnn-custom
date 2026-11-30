/**
 * /锚点 —— 查看她的漂移程度（和「主人最后看到的样子」差多少）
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
  name: ['锚点'],
  description: '查看她的漂移程度（和「主人最后看到的样子」差多少）',
  usage: '/锚点',

  async handler(ctx) {
    if (!isOwnerCtx(ctx)) return { kind: 'text', content: '你还没有该权限哦' };

    // 锚点状态在插件侧：.dsh/data/dsh-anti-ai-persona/anchor*.json
    const candidates = [
      join(process.env.DSH_HOME || '/data/user/0/com.dsharnessmobile.shell/files/home/.dsh', 'data', 'dsh-anti-ai-persona', 'anchor.json'),
      join(process.env.DSH_HOME || '/data/user/0/com.dsharnessmobile.shell/files/home/.dsh', 'data', 'bnn-botbox', 'anchor.json'),
    ];
    let anchorFile = '';
    for (const c of candidates) { if (existsSync(c)) { anchorFile = c; break; } }

    if (!anchorFile) {
      return { kind: 'text', content: '📌 还没有锚点。\n\n锚点是「她当前样子的快照」，用来算漂移。\n等她改过几次自己之后，可以用 /锚点 确认 存一个。' };
    }

    const j = readJson(anchorFile) || {};
    const at = j.at ? new Date(j.at).toLocaleString('zh-CN') : '未知';
    const files = Number(j.files) || 0;
    const drift = Number(j.drift);

    const lines = ['📌 锚点状态', ''];
    lines.push('存储时间：' + at);
    lines.push('纳入文件：' + files + ' 个');
    if (Number.isFinite(drift)) {
      const pct = (drift * 100).toFixed(1);
      const level = drift < 0.1 ? '🟢 稳定' : drift < 0.3 ? '🟡 轻微漂移' : '🔴 明显漂移';
      lines.push('漂移程度：' + pct + '%  ' + level);
    } else {
      lines.push('漂移程度：（暂无数据 —— 需要至少一次她改动自己后的对比）');
    }
    lines.push('');
    lines.push('用 /锚点 确认 可以把现在的样子存为新锚点。');
    return { kind: 'text', content: lines.join('\n') };
  },
};
