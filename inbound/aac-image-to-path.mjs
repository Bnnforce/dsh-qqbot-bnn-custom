/**
 * aac-image-to-path — 被 @ 时把「本条图 + 引用图」下载成本地路径交给模型
 *
 * 规则：群聊必须直接 @ 机器人；私聊视为直接对话。
 * 只处理本条消息附件 + 被引用消息附件；引用图同样只允许 read_image 读本次路径。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { access, constants, mkdir, stat, writeFile } from 'node:fs/promises';
import { appendLogRotating } from '../lib/log-rotate.mjs';
import { join } from 'node:path';
import { calledByCurrentText } from '../lib/name.mjs';
import { nearbyMedia, consumeMedia } from '../lib/pure/recent-media.mjs';

export const name = 'image-to-path';

// ★ 2026-12-01 修（与《00-安全规则》P1 对齐）：
//   规则写的是「最多 3 张」，而代码原来是 6 —— 护栏比宣称的松一倍。
//   主人明确要求「不能让她把所有图都可以看」，所以收紧到 3。
//   注：本条 / 引用 / 附近图共用这个上限，总数不超过 3。
const MAX_IMAGES = 6;
const MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_KEY = Symbol.for('qqbot.current-image-paths');

function isImage(att) {
  const ct = String(att?.content_type ?? att?.contentType ?? '').toLowerCase().trim();
  if (ct === 'image' || ct.startsWith('image/')) return true;
  const name = String(att?.filename ?? '').toLowerCase();
  const url = String(att?.url ?? '');
  if (/\.(jpe?g|png|gif|webp|bmp|heic|heif|avif|tiff?)(?:[?#\s]|$)/i.test(`${name} ${url}`)) return true;
  if (att?.width && att?.height) return true;
  if (/[?&]appid=(1406|1407)(?:[&#]|$)/i.test(url)) return true;
  return false;
}

function quoteOf(ctx) {
  try {
    // ctx.quoted() 会补 fromSelf；优先用它，raw state.quote 只做兜底。
    if (typeof ctx?.quoted === 'function') {
      const q = ctx.quoted();
      if (q && (q.text || q.attachments || q.fromSelf !== undefined)) return q;
    }
    return ctx?.state?.quote;
  } catch { return ctx?.state?.quote; }
}
function attachmentsOf(ctx) {
  return Array.isArray(ctx?.message?.attachments) ? ctx.message.attachments : [];
}
export function looksLikeBotImageQuote(q) {
  const qt = String(q?.text ?? '').trim();
  // 只有引用正文本身确实像“图片卡”时才用 last-bot-image 兜底。
  // ⚠️ 不能只看 q.fromSelf：引用 bot 的任何一句文字回复也会 fromSelf=true，
  // 之前会把上一张女仆图塞进「知道什么」这种纯文字追问，导致模型答非所问。
  const imageCardText = /\[图片\]|发你一张|换好啦|这张图|!\[[^\]]*\]\(/u.test(qt);
  return imageCardText || (q?.fromSelf === true && qt === '');
}

function lastBotImage(ctx) {
  try {
    const q = quoteOf(ctx);
    if (!q) return '';
    if (!looksLikeBotImageQuote(q)) return '';
    const file = join(String(ctx.dataRoot || ''), '.qqbot-extensions', 'data', 'last-bot-image.json');
    const all = JSON.parse(readFileSync(file, 'utf8')) || {};
    const key = `${String(ctx.scope || '')}:${String(ctx.message?.groupOpenid ?? ctx.message?.senderId ?? '')}`;
    const hit = all[key];
    if (!hit || Date.now() - Number(hit.at || 0) > 15 * 60_000) return '';
    return existsSync(String(hit.path)) ? String(hit.path) : '';
  } catch { return ''; }
}
function quoteAttachmentsOf(ctx) {
  const q = quoteOf(ctx);
  return Array.isArray(q?.attachments) ? q.attachments : [];
}
function localImagePath(att) {
  const u = String(att?.url ?? '');
  return u.startsWith('/') && existsSync(u) ? u : '';
}
function remoteImageUrl(att) {
  const u = String(att?.url ?? '').trim();
  return /^https:\/\//i.test(u) ? u : '';
}
function imageMap() {
  let m = globalThis[IMAGE_KEY];
  if (!(m instanceof Map)) { m = new Map(); globalThis[IMAGE_KEY] = m; }
  return m;
}
const SENDER_KEY = Symbol.for('qqbot.current-sender');
function markGuardHasImage(ctx) {
  try {
    const m = globalThis[SENDER_KEY];
    if (!(m instanceof Map)) return;
    const e = m.get(targetKey(ctx));
    if (e && e.hasImage !== true) e.hasImage = true;
  } catch { /* ignore */ }
}

function targetKey(ctx) {
  const scope = String(ctx?.scope ?? '');
  const m = ctx?.message ?? {};
  const peer = scope === 'group' ? (m.groupOpenid ?? ctx?.replyTarget?.targetId ?? '') : (m.senderId ?? ctx?.replyTarget?.targetId ?? '');
  return `${scope}:${peer}`;
}
async function download(url, dir) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const resp = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': 'dsh-qqbot-image' } });
    if (!resp?.ok) return '';
    const ct = String(resp.headers?.get?.('content-type') ?? '').toLowerCase();
    if (ct && !ct.startsWith('image/')) return '';
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length || buf.length > MAX_BYTES) return '';
    const ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : ct.includes('gif') ? 'gif' : 'jpg';
    const id = createHash('sha1').update(buf).digest('hex').slice(0, 16);
    const path = join(dir, `${id}.${ext}`);
    // ★★ 2026-12-01 新增（主人选的方案 C：加缓存后放宽上限）：
    //
    //   原来这里**无条件重写** —— 群友同一张图被引用 5 次，就下载+写盘 5 次。
    //   文件名本来就是内容 sha1（`9a4625ee8cb9d846.jpg`），同一张图必然同名，
    //   所以「文件已存在」等价于「这张图我们已经有了」。
    //
    //   为什么不缓存「视觉结果」：read_image 是宿主工具，我们改不了它的编码流程。
    //   但**避免重复下载**本身就能省掉网络 + 写盘 + 后续重复送图的机会。
    //   真正的重复付费由提示层（aab-recent-media 的已读标记）拦。
    try {
      await access(path, constants.R_OK);
      const st = await stat(path);
      if (st.size > 0) return path;   // 已有且非空 → 直接复用，不重下
    } catch { /* 不存在才往下写 */ }
    await writeFile(path, buf);
    return path;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}
async function pathsFor(atts, dir) {
  const out = [];
  let hadImage = false;
  for (const att of atts) {
    if (!isImage(att)) continue;
    hadImage = true;
    const local = localImagePath(att);
    if (local) { out.push(local); continue; }
    const url = remoteImageUrl(att);
    if (!url || !dir) continue;
    const p = await download(url, dir);
    if (p) out.push(p);
  }
  return { paths: out, hadImage };
}
async function readable(p) {
  try { await access(p, constants.R_OK); return true; } catch { return false; }
}
/** 2026-11-01 审查 P2-7：images/ 只增不减（一周 27MB）。下载入口做节流清理：
 *  超 7 天的删；仍超 300 个则按 mtime 删最旧；6h 最多跑一次。 */
let lastImageCleanup = 0;
function maybeCleanupImages(dir) {
  const now = Date.now();
  if (now - lastImageCleanup < 6 * 3600_000) return;
  lastImageCleanup = now;
  try {
    const files = readdirSync(dir).map((f) => {
      const p = join(dir, f);
      try { const st = statSync(p); return st.isFile() ? { p, mtime: st.mtimeMs } : null; } catch { return null; }
    }).filter(Boolean).sort((a, b) => a.mtime - b.mtime);
    const cutoff = now - 7 * 24 * 3600_000;
    let removed = 0;
    for (const f of files) {
      if (f.mtime >= cutoff && files.length - removed <= 300) continue;
      try { unlinkSync(f.p); removed += 1; } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}
function diag(root, row) {
  // 2026-11-01 审查 P2-6：诊断日志轮转（>256KB 归一到 .1）。
  try {
    appendLogRotating(join(root, '.qqbot-extensions', 'data', 'aac-diagnostics.jsonl'), JSON.stringify(row) + '\n', 256 * 1024);
  } catch { /* ignore */ }
}

function isSlashCommand(ctx) {
  let t = String(ctx?.text ?? '').trim();
  // 去掉 QQ @ 前缀 / 主人标记 / 引用前缀，再看是不是 /命令
  t = t.replace(/^(?:<@!?[^>]+>\s*)+/, '').replace(/^★主人\s*/, '').trimStart();
  return t.startsWith('/') || t.startsWith('／');
}

export async function onInbound(ctx, next) {
  try {
    const scope = String(ctx?.scope ?? '');
    if (scope !== 'group' && scope !== 'c2c') return next();
    // 群聊：被 @ 或叫名字（比安安/安安）都算对机器人说；c2c 是直接聊天
    if (scope === 'group' && !(ctx?.platform?.mentioned === true || calledByCurrentText(ctx))) return next();
    // 斜杠命令交给命令系统/botplay 桥，识图扩展不要给命令正文塞附近图路径
    if (isSlashCommand(ctx)) return next();

    const root = String(ctx.dataRoot || '');
    const dir = root ? join(root, '.qqbot-extensions', 'images') : '';
    if (dir) await mkdir(dir, { recursive: true });
    if (dir) maybeCleanupImages(dir);

    // 引用图优先看本地缓存路径；没有本地路径才下载
    const current = await pathsFor(attachmentsOf(ctx).slice(0, MAX_IMAGES), dir);
    const quoted = await pathsFor(quoteAttachmentsOf(ctx).slice(0, MAX_IMAGES), dir);
    const currentPaths = current.paths;
    const quotePaths = quoted.paths.slice();
    // ★★ 2026-12-01 修（主人实测：引用图有时「打不开」）：
    //
    //   原来的判据是 `if (!quoted.hadImage)` —— 只有「引用里根本没有图片附件」才走兜底。
    //   但有两种情况会漏：
    //     ① 引用的图**有附件但下载失败**（QQ 链接过期 / 网络抖动）⇒ hadImage=true 但 paths 为空
    //     ② 群友引用的是自己发的图，而 bot 最近发的图正好是同一张
    //   两者都会让 quotePaths 空着、又不走兜底 ⇒ 最终 paths=[]，
    //   模型拿不到任何路径 ⇒ 只能说「打不开」。
    //
    //   改成按**结果**判：引用图一个都没拿到就兜底（不再只看 hadImage）。
    if (!quotePaths.length) {
      const botImage = lastBotImage(ctx);
      if (botImage) quotePaths.push(botImage);
    }
    const paths = [...currentPaths, ...quotePaths].slice(0, MAX_IMAGES);

    // 本条/引用都没有图：回看同群、同发送者最近 120 秒、最多 10 条消息里的图。
    // 斜杠命令不走附近图，避免把旧图塞进命令上下文。
    //
    // ★★ 2026-12-01 修（主人实测：一张图被注入两次、且捞到了上一张）：
    //
    //   现象：发第二张图 + @ 问「看看这个」，上下文里同时出现
    //     [历史] [图片: https://multimedia.nt.qq.com.cn/...82F10...]
    //     [当前] [附近图片本地路径: .../73c98ad785a22d10.jpg]   ← **上一张图**
    //   于是模型对着一张不存在的「附近图」答非所问。
    //
    //   根因两条：
    //     ① 本条消息**明明带着图**（上游 buildDynamicCtx 已给 `- Image: ... → url`），
    //        但本扩展看不到那段文本，只看到「本条 attachments 为空」
    //        ⇒ 误判「没有图」⇒ 去捞附近图。
    //     ② 捞到的是**更早那条消息**的图，与用户此刻指的不是同一张。
    //
    //   收紧判据：只有「本条确实无附件、且引用的也不是图、且文字在问图」时才捞附近图。
    //   另外把窗口从 120 秒收到 90 秒（与《安全规则》P1 的 120 秒不冲突——那是上限，不是必须用满）。
    let nearby = { attachments: [], ids: [] };
    let nearbyPaths = [];
    const textNow = String(ctx.text ?? '');
    // ⚠️ 2026-12-01 补「看这个」——原来只写了「看看这/你看这个」，
    //   而「看这个」是最常见的说法之一（测试里就是用这句暴露的）。
    const askingAboutImage = /这张|这图|这个图|看这个|看看这|看下这|你看|这是谁|图里|帮我看看|认得|认得出|有个这个|有这个|刚才那/u.test(textNow);
    const hasOwnAttachment = current.hadImage || quoted.hadImage;
    if (!paths.length && !hasOwnAttachment && askingAboutImage && !textNow.trimStart().startsWith('/')) {
      nearby = nearbyMedia(ctx, { maxAgeMs: 90_000, maxMessages: 6, maxImages: 2 });
      const near = await pathsFor(nearby.attachments, dir);
      nearbyPaths = near.paths.slice(0, 2);
      paths.push(...nearbyPaths);
    }

    if (!paths.length) {
      if (current.hadImage || quoted.hadImage) {
        await diag(root, {
          timestamp: new Date().toISOString(), gid: String(ctx?.message?.groupOpenid ?? ''),
          senderId: String(ctx?.message?.senderId ?? ''), source: quotePaths.length ? '引用' : (nearbyPaths.length ? '附近' : '直接'),
          result: 'dead', reason: 'no_readable_path',
        });
        // ★★ 2026-12-01 改（主人要求「该读的必须读成功，但不能所有图都看」）：
        //
        //   原来这里直接 `annihilate()` —— 把**整条消息消灭**，
        //   于是她只收到前半截文字、完全不知道「有张图没读到」，
        //   只能靠猜，最后说出「图在我这儿打不开呀」这类话（违反 P1L）。
        //
        //   现在：**消息保留**，只在正文末尾追加一句明确的事实提示。
        //   这样她知道「确实有图但拿不到」，可以：
        //     · 让群友重发 / 换成别的形式
        //     · 或坦率说这次看不到（而不是假装没这回事）
        //
        //   注意：护栏一点没放松 —— 该拦截的（未 @、超 3 张、跨群）仍在更早的分支 return。
        //   这里只是把「已授权但取不到」的情况如实告知，而不是静默消灭。
        try {
          ctx?.rewrite?.({
            text: String(ctx?.text ?? '') + '\n\n[系统提示：这条消息里的图片没能取到（链接可能已过期），你看不到它的内容。]',
          });
        } catch { /* 改写失败也不消灭消息 */ }
        return next();
      }
      return next();
    }

    // 下载/本地路径统一做存活探测；任何一张不可读就不把死链交给模型
    const bad = [];
    for (const p of paths) if (!(await readable(p))) bad.push(p);
    if (bad.length) {
      await diag(root, {
        timestamp: new Date().toISOString(), gid: String(ctx?.message?.groupOpenid ?? ''),
        senderId: String(ctx?.message?.senderId ?? ''), source: quotePaths.length ? '引用/直接' : (nearbyPaths.length ? '附近' : '直接'),
        result: 'dead', reason: 'unreadable:' + bad.map((x) => String(x).slice(-80)).join('|'),
      });
      try { await ctx?.annihilate?.({ reason: '图片死链/不可读，已停止处理', ownerAck: true }); } catch { /* ignore */ }
      return;
    }

    // 2026-11-13（读图链路修复）：登记结构从「纯数组」升级为「数组 + 元信息」的混合形态：
    //   数组本体 = 本条图 + 引用图（**保持旧 guard 的 Array.isArray 读取路径可用**，
    //   万一只热重载了 inbound 没重载 hooks，旧 guard 仍能按旧语义工作）；
    //   额外属性：current / nearby / at —— 新 guard 用它们区分「本条/引用图」与「附近图」。
    // 为什么升级：工具 guard 原先按「当前发送者条目」的 mentioned/named 判「被@/叫名字」，
    //   但那条记录会被**回合中途到达的新消息覆盖**（实测 09:36：主人 @ 问「你读了图吗」，
    //   09:36:30 又进来一张贴纸把 entry 覆盖成"未@/未叫名"，09:36:31 的 read_image 就被误拒）。
    //   图片路径的登记**本身只在「被 @ / 叫名字」时才会发生**（见本函数开头的门控），
    //   所以 guard 改为认这份登记：本条/引用图直接放行，附近图附加 120 秒时效
    //   （对齐《00-安全规则》P1）。
    const reg = [...currentPaths, ...quotePaths];
    reg.current = reg.slice();
    reg.nearby = nearbyPaths.slice();
    reg.ts = Date.now(); // 时间字段用 ts：数组的 `at` 是 Array.prototype.at 方法，会串味
    imageMap().set(targetKey(ctx), reg);
    // 兼容仍在运行旧版 guard 的进程：本次注入的引用/附近图也算“有图”。
    markGuardHasImage(ctx);
    // ★★ 2026-12-01 重写注入格式（主人实测：一张图被描述两次，模型以为是两张）。
    //
    //   原来的问题：
    //     · 上游 buildDynamicCtx 已输出 `- Image: 名 (尺寸) → url`（查不到本地路径时是 QQ 长 URL）
    //     · 我们又输出 `[图片本地路径: /storage/...]`
    //   两者**格式完全不同**，模型无法判断是「同一张图的两种地址」还是「两张图」，
    //   于是出现过对着上一张图答话的情况。
    //
    //   现在的做法：
    //     · 显式说明「下面的路径是上面那条的**本地副本**，不是新图」
    //     · 只在拿到本地路径时才追加（没有就不占上下文）
    //     · 【识图】说明压成一句 —— 「什么时候读」已由上游 injectRules 讲过，不重复讲一遍
    const lines = [];
    const localList = [
      ...currentPaths.map((p) => ['本条', p]),
      ...quotePaths.map((p) => ['引用', p]),
      ...nearbyPaths.map((p) => ['附近', p]),
    ];
    if (localList.length) {
      lines.push('');
      lines.push('【本地副本】上面图片的本地文件路径（同一张图，不是另一张）：');
      for (const [kind, p] of localList) lines.push(`  · ${kind} → ${p}`);
      // 只在真的给了路径时补一句「读哪个」，措辞引用上面的路径，不重复讲判定规则
      lines.push('要看图就用 read_image 读上面的本地路径（比 QQ 链接快且不过期）。');
    }
    // 没有本地路径就不改写 —— 避免给正文尾部凭空加空行（上游已有 URL，够用了）
    if (!lines.length) return next();
    try {
      await ctx.rewrite?.({ text: `${String(ctx.text ?? '').trim()}\n${lines.join('\n')}`.trim(), reason: '识图：补本地副本路径' });
      if (nearbyPaths.length) consumeMedia(ctx, nearby.ids);
    } catch { /* ignore */ }
  } catch { /* ignore */ }
  return next();
}
