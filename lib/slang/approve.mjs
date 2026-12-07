/**
 * slang/approve — 候选黑话的确认、列出、删除（2026-12-07）

 * ══════════════════════════════════════════════════════════════════════════
 * 解决的问题

 *   harvest（采集）会写 `候选.md`，但**没有入口把它转成 `黑话.md`**。
 *   结果：候选文件写了就没人管，黑话永远学不会（实测只攒了 82 条）。

 * 本模块补齐这一段：

 * ```
 * 候选.md ──approveCandidate()──> 黑话.md ──> 注入
 *            ↑
 *        listCandidates()  读候选
 *        removeSlang()     删已确认的
 * ```

 * ── 设计红线 ─────────────────────────────────────────────────────────────

 *   · **候选绝不自动升级**：必须人工确认（防止误判进上下文）
 *   · **追加不覆盖**：确认新词不删已有的
 *   · **查重**：同一个词不重复加
 *   · **群号严格校验**：复用 GID_PATTERN 防穿越
 * ══════════════════════════════════════════════════════════════════════════
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { GID_PATTERN, MAX_SLANG_PER_GROUP, MAX_DEFINITION_LEN } from './config.mjs';
import { groupDir, readSlang, renderSlang, writeAtomic } from './store.mjs';

/**
 * 解析候选.md → [{ word, count, users, example }]
 *
 * 候选文件格式（writeCandidates 生成）：
 * ```
 * ## 绷不住
 * - 出现 4 次，2 人用过
 * - 例：这要100我还是有点绷不住分
 * ```
 *
 * @param {string} md
 * @returns {Array<{word:string,count:number,users:number,example:string}>}
 */
export function parseCandidates(md) {
  const out = [];
  let cur = null;
  for (const raw of String(md || '').split('\n')) {
    const line = raw.trim();
    const h = /^##\s+(.+)$/.exec(line);
    if (h) {
      if (cur) out.push(cur);
      cur = { word: h[1].trim(), count: 0, users: 0, example: '' };
      continue;
    }
    if (!cur) continue;
    const m1 = /出现\s*(\d+)\s*次[，,]\s*(\d+)\s*人用过/.exec(line);
    if (m1) { cur.count = Number(m1[1]); cur.users = Number(m1[2]); continue; }
    const m2 = /^[-*]\s*例[:：]\s*(.+)$/.exec(line);
    if (m2) { cur.example = m2[1].trim().slice(0, 80); }
  }
  if (cur) out.push(cur);
  return out.filter((x) => x.word);
}

/**
 * 读某群的候选清单。
 *
 * @param {string} personaRoot
 * @param {string} gid
 * @returns {Array} 候选数组（缺失返回空）
 */
export function listCandidates(personaRoot, gid) {
  const dir = groupDir(personaRoot, gid);
  if (!dir) return [];
  const f = join(dir, '候选.md');
  if (!existsSync(f)) return [];
  try {
    return parseCandidates(readFileSync(f, 'utf8'));
  } catch {
    return [];
  }
}

/**
 * 确认一个候选 → 写入 黑话.md。
 *
 * @param {string} personaRoot
 * @param {string} gid
 * @param {string} word        要确认的词
 * @param {string} [definition] 释义（缺省用候选里的例句）
 * @returns {{ok:boolean, reason?:string, added?:object}}
 */
export function approveCandidate(personaRoot, gid, word, definition) {
  const w = String(word || '').trim();
  if (!w) return { ok: false, reason: 'empty-word' };
  if (w.length > 30) return { ok: false, reason: 'word-too-long' };

  const dir = groupDir(personaRoot, gid);
  if (!dir) return { ok: false, reason: 'bad-gid' };

  // ① 读现有黑话
  const existing = readSlang(personaRoot, gid);
  if (existing.some((s) => s.word === w)) {
    return { ok: false, reason: 'already-exists' };
  }
  if (existing.length >= MAX_SLANG_PER_GROUP) {
    return { ok: false, reason: 'limit-reached' };
  }

  // ② 从候选里找例句
  const cands = listCandidates(personaRoot, gid);
  const c = cands.find((x) => x.word === w);
  const def = String(definition || '').trim()
    || (c && c.example ? c.example : '（待补充）');

  // ③ 追加
  const next = existing.concat([{
    word: w,
    definition: def.slice(0, MAX_DEFINITION_LEN),
    usage: '',
    source: c ? ('群内出现 ' + c.count + ' 次') : '手动确认',
  }]);

  const md = renderSlang(next, gid.slice(0, 8));
  const ok = writeAtomic(join(dir, '黑话.md'), md);
  return ok ? { ok: true, added: next[next.length - 1] } : { ok: false, reason: 'write-failed' };
}

/**
 * 删除一个已确认的黑话。
 *
 * @param {string} personaRoot
 * @param {string} gid
 * @param {string} word
 * @returns {{ok:boolean, reason?:string}}
 */
export function removeSlang(personaRoot, gid, word) {
  const w = String(word || '').trim();
  if (!w) return { ok: false, reason: 'empty-word' };
  const dir = groupDir(personaRoot, gid);
  if (!dir) return { ok: false, reason: 'bad-gid' };

  const existing = readSlang(personaRoot, gid);
  const next = existing.filter((s) => s.word !== w);
  if (next.length === existing.length) return { ok: false, reason: 'not-found' };

  const md = renderSlang(next, gid.slice(0, 8));
  const ok = writeAtomic(join(dir, '黑话.md'), md);
  return ok ? { ok: true } : { ok: false, reason: 'write-failed' };
}

/**
 * 从候选文件里移除一个词（确认后清理）。
 *
 * @param {string} personaRoot
 * @param {string} gid
 * @param {string} word
 * @returns {boolean}
 */
export function dropCandidate(personaRoot, gid, word) {
  const dir = groupDir(personaRoot, gid);
  if (!dir) return false;
  const f = join(dir, '候选.md');
  if (!existsSync(f)) return false;
  try {
    const t = readFileSync(f, 'utf8');
    const lines = t.split('\n');
    const out = [];
    let skip = false;
    for (const line of lines) {
      const h = /^##\s+(.+)$/.exec(line.trim());
      if (h) {
        skip = h[1].trim() === String(word).trim();
        if (skip) continue;
      }
      if (!skip) out.push(line);
    }
    return writeAtomic(f, out.join('\n'));
  } catch {
    return false;
  }
}

export default { parseCandidates, listCandidates, approveCandidate, removeSlang, dropCandidate };
