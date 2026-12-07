/**
 * /黑话 —— 黑话本的确认与管理（2026-12-07）

 * 用法：
 *   /黑话              看本群已确认的黑话 + 候选数
 *   /黑话 候选          列出待确认的候选
 *   /黑话 确认 <词>     确认一个候选（或加释义：/黑话 确认 <词> <释义>）
 *   /黑话 删除 <词>     删除一个已确认的黑话

 * 为什么需要：
 *   harvest 会写 候选.md，但**没有入口把它转成 黑话.md**。
 *   实测黑话只攒了 82 条（因为候选写了就没人管）。

 * ⚠️ 只有主人能用（改的是人格记忆，不能被群友乱动）。
 */
import { EXT_ROOT } from '../lib/pack-paths.mjs';
import { PERSONA_ROOT } from '../lib/dirs.mjs';

const __MOD_CACHE = new Map();
function cachedImport(spec) {
  const k = String(spec);
  if (!__MOD_CACHE.has(k)) __MOD_CACHE.set(k, import(k));
  return __MOD_CACHE.get(k);
}
const APPROVE_LIB = `${EXT_ROOT}/lib/slang/approve.mjs`;
const STORE_LIB = `${EXT_ROOT}/lib/slang/store.mjs`;

function approveMod() { return cachedImport(APPROVE_LIB); }
function storeMod() { return cachedImport(STORE_LIB); }

/** 命令上下文的群 id 与人。 */
function peerOf(ctx) {
  const caps = ctx?.caps ?? {};
  const mc = ctx?.message ?? {};
  const gid = String(
    caps.peerId ?? mc.groupOpenid ?? mc.group_openid
    ?? ctx?.event?.peerId ?? ctx?.event?.group_openid ?? '',
  );
  const uid = String(caps.actorOpenid ?? ctx?.event?.senderId ?? ctx?.user?.id ?? '');
  const isOwner = Boolean(caps.user?.isOwner ?? caps.isOwner ?? ctx?.isOwner ?? false);
  return { gid, uid, isOwner };
}

/** 发文本。 */
async function say(ctx, text) {
  const caps = ctx?.caps ?? ctx;
  try {
    if (typeof caps.sendText === 'function') return await caps.sendText(text);
    if (typeof caps.reply === 'function') return await caps.reply(text);
    if (typeof caps.send === 'function') return await caps.send({ content: text });
  } catch { /* ignore */ }
  return null;
}

/**
 * 解析子命令。
 * 例："/黑话 确认 绷不住 这个意思是受不了" → { sub:'确认', arg:'绷不住', rest:'这个意思是受不了' }
 */
function parseArgs(text) {
  const raw = String(text || '').trim();
  // 去掉命令本身
  const m = /^\/?(?:黑话|梗)(?:\s+([\s\S]*))?$/.exec(raw);
  const tail = (m && m[1] ? m[1] : raw).trim();
  if (!tail) return { sub: '', arg: '', rest: '' };
  const parts = tail.split(/\s+/);
  const sub = parts[0];
  const arg = parts[1] || '';
  const rest = parts.slice(2).join(' ');
  return { sub, arg, rest };
}

async function run(ctx) {
  const { gid, isOwner } = peerOf(ctx);
  if (!gid) return say(ctx, '这个命令只能在群里用哦');

  // 只有主人能用（改的是人格记忆）
  if (!isOwner) {
    return say(ctx, '这个不是我能替你办的事呢～');
  }

  // ★ 2026-12-07 修：命令上下文的原文在 ctx.command.raw / ctx.rawArgs
  //   （与 commands/积分.mjs 同一口径），不是 ctx.text。
  const rawText = String(ctx?.command?.raw ?? ctx?.rawArgs ?? ctx?.text ?? ctx?.message?.content ?? '').trim();
  const { sub, arg, rest } = parseArgs(rawText);
  const approve = await approveMod();
  const store = await storeMod();

  // ── /黑话（无参数）：总览 ──
  if (!sub) {
    const known = store.readSlang(PERSONA_ROOT, gid);
    const cands = approve.listCandidates(PERSONA_ROOT, gid);
    const lines = [`本群黑话：已确认 ${known.length} 个，待确认 ${cands.length} 个`];
    if (known.length) {
      lines.push('');
      lines.push('已确认：');
      for (const s of known.slice(0, 8)) lines.push('· ' + s.word);
      if (known.length > 8) lines.push('… 还有 ' + (known.length - 8) + ' 个');
    }
    if (cands.length) {
      lines.push('');
      lines.push('用 `/黑话 候选` 看待确认的词');
    }
    return say(ctx, lines.join('\n'));
  }

  // ── /黑话 候选 ──
  if (sub === '候选' || sub === '列表' || sub === 'list') {
    const cands = approve.listCandidates(PERSONA_ROOT, gid);
    if (!cands.length) return say(ctx, '现在没有待确认的候选～');
    const lines = ['待确认的黑话候选：'];
    for (const c of cands.slice(0, 10)) {
      lines.push('· ' + c.word + '（出现 ' + c.count + ' 次，' + c.users + ' 人用过）');
      if (c.example) lines.push('  例：' + c.example);
    }
    if (cands.length > 10) lines.push('… 还有 ' + (cands.length - 10) + ' 个');
    lines.push('');
    lines.push('用 `/黑话 确认 <词>` 加进黑话本');
    return say(ctx, lines.join('\n'));
  }

  // ── /黑话 确认 <词> [释义] ──
  if (sub === '确认' || sub === '通过' || sub === 'approve') {
    if (!arg) return say(ctx, '要确认哪个词？用 `/黑话 确认 <词>`');
    const r = approve.approveCandidate(PERSONA_ROOT, gid, arg, rest || '');
    if (r.ok) {
      approve.dropCandidate(PERSONA_ROOT, gid, arg);
      return say(ctx, '记住了「' + arg + '」～');
    }
    const why = {
      'already-exists': '「' + arg + '」已经在黑话本里了',
      'limit-reached': '黑话本满了，先删几个旧的吧',
      'word-too-long': '这个词太长了',
      'bad-gid': '群号不对',
      'write-failed': '写文件失败了',
    }[r.reason] || ('没成功：' + r.reason);
    return say(ctx, why);
  }

  // ── /黑话 删除 <词> ──
  if (sub === '删除' || sub === '删' || sub === 'remove') {
    if (!arg) return say(ctx, '要删哪个词？用 `/黑话 删除 <词>`');
    const r = approve.removeSlang(PERSONA_ROOT, gid, arg);
    if (r.ok) return say(ctx, '把「' + arg + '」删掉了');
    const why = {
      'not-found': '黑话本里没有「' + arg + '」',
      'bad-gid': '群号不对',
      'write-failed': '写文件失败了',
    }[r.reason] || ('没成功：' + r.reason);
    return say(ctx, why);
  }

  // ── 未知子命令 ──
  return say(ctx, ['用法：', '/黑话          看总览', '/黑话 候选      看待确认', '/黑话 确认 <词>  加进黑话本', '/黑话 删除 <词>  删掉'].join('\n'));
}

export default {
  name: ['黑话', '梗', 'slang'],
  description: '黑话本的确认与管理（只有主人能用）',
  usage: '/黑话 | /黑话 候选 | /黑话 确认 <词> | /黑话 删除 <词>',

  async handler(ctx) {
    return run(ctx);
  },
};
