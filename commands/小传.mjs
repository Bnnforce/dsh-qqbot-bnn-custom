/**
 * /小传 —— 群友小传的查看与开关（2026-12-09 恢复）
 *
 * 用法：
 *   /小传                列表：记了几个人、谁最久没更新
 *   /小传 <昵称>          看某个人的小传
 *   /小传 开关            看当前开关状态
 *   /小传 开关 开|关       改总开关（enabled）
 *   /小传 注入 开|关       改自动注入（autoInject）
 *   /小传 删 <昵称>        删掉某个人的小传
 *
 * 为什么需要它：
 *   小传的开关放在 people-memo-config.json 里，让主人去手改 JSON 太麻烦，
 *   而且手机上看不到"到底记了几个人""最新一条是什么时候"。
 *   这个命令把「看」和「开关」都收进 QQ，不用开文件管理器。
 *
 * ⚠️ 只有主人能用（改的是她的人格记忆 + 全局开关）。
 */
import { EXT_DATA } from '../lib/pack-paths.mjs';
import { CONFIG_FILE, readPeopleMemoConfig, DEFAULT_CONFIG } from '../lib/people-memo/config.mjs';
import { listMemos, readMemo, deleteMemo, resolveWho, layeredLines } from '../lib/people-memo/store.mjs';
import { writeAtomic } from '../lib/pure/atomic.mjs';
import { readFileSync, existsSync } from 'node:fs';

function peerOf(ctx) {
  const caps = ctx?.caps ?? {};
  const mc = ctx?.message ?? {};
  const gid = String(
    caps.peerId ?? mc.groupOpenid ?? mc.group_openid
    ?? ctx?.event?.peerId ?? ctx?.event?.group_openid ?? '',
  );
  const isOwner = Boolean(caps.user?.isOwner ?? caps.isOwner ?? ctx?.isOwner ?? false);
  const senderName = String(mc.senderName ?? ctx?.senderName ?? '');
  return { gid, isOwner, senderName };
}

async function say(ctx, text) {
  const caps = ctx?.caps ?? ctx;
  try {
    if (typeof caps.sendText === 'function') return await caps.sendText(text);
    if (typeof caps.reply === 'function') return await caps.reply(text);
    if (typeof caps.send === 'function') return await caps.send({ content: text });
  } catch { /* ignore */ }
  return null;
}

function parseArgs(text) {
  const raw = String(text || '').trim();
  const m = /^\/?(?:小传|群友小传|peoplememo)(?:\s+([\s\S]*))?$/.exec(raw);
  const tail = (m && m[1] ? m[1] : '').trim();
  if (!tail) return { sub: '', arg: '', rest: '' };
  const parts = tail.split(/\s+/);
  return { sub: parts[0], arg: parts[1] || '', rest: parts.slice(2).join(' ') };
}

/** 读原始配置（保留主人可能手写的注释字段，只覆盖目标键）。 */
function readRawConfig() {
  try {
    if (existsSync(CONFIG_FILE)) {
      const j = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
      if (j && typeof j === 'object' && !Array.isArray(j)) return j;
    }
  } catch { /* 坏了就用默认重建 */ }
  return { ...DEFAULT_CONFIG };
}

function saveConfig(patch) {
  const raw = readRawConfig();
  const next = { ...raw, ...patch };
  const r = writeAtomic(CONFIG_FILE, JSON.stringify(next, null, 2));
  return r.ok ? { ok: true } : { ok: false, msg: r.error || '写文件失败' };
}

const onOff = (v) => (v === '开' || v === 'on' || v === 'true' || v === '1');

async function run(ctx) {
  const { gid, isOwner, senderName } = peerOf(ctx);
  if (!isOwner) return say(ctx, '这个不是我能替你办的事呢～');

  const rawText = String(ctx?.command?.raw ?? ctx?.rawArgs ?? ctx?.text ?? ctx?.message?.content ?? '').trim();
  const { sub, arg } = parseArgs(rawText);
  const cfg = readPeopleMemoConfig();

  // ── /小传（无参数）：列表 ──
  if (!sub) {
    const all = listMemos();
    const lines = [`小传：${cfg.enabled ? '已开' : '已关'} · 自动注入${cfg.autoInject ? '已开' : '已关'} · 共记了 ${all.length} 人`];
    if (all.length) {
      const now = Date.now();
      const recent = all.slice(0, 8).map((m) => {
        const days = Math.floor((now - m.mtime) / 86400_000);
        return `· ${m.key.slice(0, 8)}…（${days === 0 ? '今天' : days + ' 天前'}更新，${m.bytes} 字节）`;
      });
      lines.push('', ...recent);
      if (all.length > 8) lines.push(`… 还有 ${all.length - 8} 人`);
      const stale = all.filter((m) => now - m.mtime > cfg.maxAgeDays * 86400_000).length;
      if (stale) lines.push('', `其中 ${stale} 人超过 ${cfg.maxAgeDays} 天没更新（自动注入时会被略过）`);
    } else {
      lines.push('', '一个人都还没记。她会在群友聊到自己的事时顺手记一条。');
    }
    lines.push('', '用 `/小传 <昵称>` 看具体某人 · `/小传 开关` 看开关');
    return say(ctx, lines.join('\n'));
  }

  // ── /小传 开关 ──
  if (sub === '开关' || sub === 'switch') {
    if (!arg) {
      return say(ctx, [
        `小传总开关：${cfg.enabled ? '开' : '关'}`,
        `自动注入：${cfg.autoInject ? '开' : '关'}` + (cfg.autoInject ? '' : '（她要查才查，不占上下文）'),
        `时效上限：${cfg.maxAgeDays} 天 · 超过就丢弃；${cfg.stalePrefixDays} 天以上加「N 天前」`,
        `每人每天最多记 ${cfg.maxPerDay} 条`,
        '',
        '改：`/小传 开关 开` / `/小传 开关 关`',
      ].join('\n'));
    }
    const v = onOff(arg);
    const r = saveConfig({ enabled: v });
    if (!r.ok) return say(ctx, '没存上：' + r.msg);
    return say(ctx, v ? '小传开了。她会在群友说到自己的事时顺手记一条。' : '小传关掉了。工具会直接拒绝，也不再落盘。');
  }

  // ── /小传 注入 ──
  if (sub === '注入' || sub === 'inject') {
    if (!arg) return say(ctx, `自动注入现在是${cfg.autoInject ? '开' : '关'}。改：/小传 注入 开，或者 /小传 注入 关`);
    const v = onOff(arg);
    const r = saveConfig({ autoInject: v });
    if (!r.ok) return say(ctx, '没存上：' + r.msg);
    return say(ctx, v
      ? `自动注入开了。每轮最多带 ${cfg.topN} 条，超过 ${cfg.maxAgeDays} 天的会被略过。`
      : '自动注入关掉了。现在只有她自己想起来查才看得到，不占上下文。');
  }

  // ── /小传 删 <昵称> ──
  if (sub === '删' || sub === '删除' || sub === 'del') {
    if (!arg) return say(ctx, '要删谁的？用 `/小传 删 <昵称>`');
    const key = resolveWho(arg, gid);
    const r = deleteMemo(key);
    return say(ctx, r.ok ? `${arg} 的小传删掉了` : r.msg);
  }

  // ── /小传 <昵称>：看某人 ──
  const key = resolveWho(sub, gid);
  const text = readMemo(key);
  if (!text) return say(ctx, `没有记过「${sub}」。`);
  const { lines, dropped } = layeredLines(text, {
    maxAgeDays: cfg.maxAgeDays,
    stalePrefixDays: cfg.stalePrefixDays,
    topN: 10,
  });
  const out = [`「${sub}」的小传：`, ...lines.map((l) => '· ' + l)];
  if (dropped) out.push(`（另有 ${dropped} 条超过 ${cfg.maxAgeDays} 天，没带出来）`);
  return say(ctx, out.join('\n'));
}

export default {
  name: ['小传', '群友小传', 'peoplememo'],
  description: '群友小传的查看与开关（只有主人能用）',
  usage: '/小传 | /小传 <昵称> | /小传 开关 [开|关] | /小传 注入 [开|关] | /小传 删 <昵称>',

  async handler(ctx) {
    return run(ctx);
  },
};
