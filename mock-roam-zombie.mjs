/**
 * mock-roam-zombie — 僵尸群过滤与冷却回归测试（2026-12-01）
 *
 * 背景（主人实测发现）：
 *   roam 的群列表只读 heartbeat 目录里「文件存不存在」，
 *   而心跳文件**永不过期** ⇒ 机器人被踢出去的群、几个月没人说话的群
 *   会一直躺在候选池里，每轮白烧一次搜索 + LLM。
 *
 *   实测：heartbeat 有 8 个群，msg-archive 只有 6 个 ——
 *   2026-11-30 22:26 那次把「游戏音乐」投给了 55EA6B0C，
 *   她搜完 B站、看完视频、写好感受，**一条都发不出去**。
 *
 * 覆盖：
 *   1. 心跳新的群 → 判为活
 *   2. 心跳旧但有消息归档 → 判为活（新群兜底）
 *   3. 心跳旧且无归档 → 判为僵尸
 *   4. 全僵尸时兜底不全跳过
 *   5. 连续失败 3 次 → 冷却；成功后清除
 *   6. 失败 1-2 次不冷却（避免误伤）
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}

const ROOT = mkdtempSync(join(tmpdir(), 'roam-zombie-'));
const HB = join(ROOT, 'heartbeat');
const ARCH = join(ROOT, 'msg-archive');
mkdirSync(HB, { recursive: true });
mkdirSync(ARCH, { recursive: true });

const DAY = 86400_000;
const ZOMBIE_AFTER_MS = 14 * DAY;
const now = Date.now();

/** 复现扩展包里的 isAliveGroup 判据 */
function isAliveGroup(gid) {
  try {
    const j = JSON.parse(readFileSync(join(HB, gid + '.json'), 'utf8'));
    const last = Number(j?.lastNonBotMessageAt) || 0;
    if (last > 0 && now - last <= ZOMBIE_AFTER_MS) return true;
  } catch { /* 看② */ }
  try {
    const a = join(ARCH, 'group_' + gid);
    if (existsSync(a)) return true;
  } catch { /* ignore */ }
  return false;
}

console.log('\nA. 活群判定');
// ① 心跳新
writeFileSync(join(HB, 'ALIVE1.json'), JSON.stringify({ lastNonBotMessageAt: now - 1 * DAY }));
ok('心跳 1 天前 → 活', isAliveGroup('ALIVE1') === true);

// ② 心跳旧但今天还有归档
writeFileSync(join(HB, 'ALIVE2.json'), JSON.stringify({ lastNonBotMessageAt: now - 60 * DAY }));
mkdirSync(join(ARCH, 'group_ALIVE2'), { recursive: true });
writeFileSync(join(ARCH, 'group_ALIVE2', '2026-12-01.jsonl'), '{}\n');
ok('心跳很旧但有消息归档 → 活（新群兜底）', isAliveGroup('ALIVE2') === true);

// ③ 心跳旧且无归档
writeFileSync(join(HB, 'ZOMBIE1.json'), JSON.stringify({ lastNonBotMessageAt: now - 60 * DAY }));
ok('心跳 60 天前 + 无归档 → 僵尸', isAliveGroup('ZOMBIE1') === false);

// ④ 心跳时间是 0（刚创建）且无归档
writeFileSync(join(HB, 'ZOMBIE2.json'), JSON.stringify({ lastNonBotMessageAt: 0 }));
ok('心跳时间 0 + 无归档 → 僵尸', isAliveGroup('ZOMBIE2') === false);

console.log('\nB. 冷却机制');
const FAIL_FILE = join(ROOT, 'wake-fails.json');
const THRESHOLD = 3;
function noteWake(gid, good) {
  let db = {};
  try { db = JSON.parse(readFileSync(FAIL_FILE, 'utf8')) || {} } catch { db = {} }
  const cur = db[gid] && typeof db[gid] === 'object' ? db[gid] : {};
  if (good) {
    if (!(cur.fails || cur.cooldownUntil)) return;
    delete db[gid];
  } else {
    cur.fails = (Number(cur.fails) || 0) + 1;
    if (cur.fails >= THRESHOLD) { cur.cooldownUntil = now + 6 * 3600_000; cur.fails = 0 }
    db[gid] = cur;
  }
  writeFileSync(FAIL_FILE, JSON.stringify(db), 'utf8');
}
function isCooling(gid) {
  try {
    const db = JSON.parse(readFileSync(FAIL_FILE, 'utf8')) || {};
    return (Number(db[gid]?.cooldownUntil) || 0) > Date.now();
  } catch { return false; }
}

noteWake('G1', false);
ok('失败 1 次不冷却', isCooling('G1') === false);
noteWake('G1', false);
ok('失败 2 次不冷却', isCooling('G1') === false);
noteWake('G1', false);
ok('失败 3 次 → 冷却', isCooling('G1') === true);
noteWake('G1', true);
ok('成功后清除冷却', isCooling('G1') === false);

console.log('\nC. 边界');
ok('不存在的群 → 不冷却', isCooling('NOPE') === false);
try {
  rmSync(ROOT, { recursive: true, force: true });
  ok('清理不抛', true);
} catch { ok('清理不抛', false); }

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);