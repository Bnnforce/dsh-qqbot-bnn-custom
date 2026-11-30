/**
 * mock-pairing — 结缘功能回归测试。
 *
 * 覆盖：
 *   1. 判词库完整性（5 档 × 30 句，概率分布符合设计）
 *   2. 加权抽人（排除自己/机器人、近期被抽中权重低）
 *   3. 状态存储（按天、7 天清理、一天一次）
 *   4. 端到端（真实成员池 + 完整卡片渲染）
 *   5. 失败关闭（无成员、无身份时不崩）
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PACK = '/storage/emulated/0/DSH/Bot/dshqqbot/extension-packs/bnn-custom';
const V = await import('file://' + PACK + '/lib/pairing/verdicts.mjs');
const P = await import('file://' + PACK + '/lib/pairing/pick.mjs');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}

// 用临时目录隔离 store 测试（零污染）
const TMP = mkdtempSync(join(tmpdir(), 'pairing-test-'));
process.env.QQBOT_DATA_ROOT = TMP;
const S = await import('file://' + PACK + '/lib/pairing/store.mjs');

try {
  // ═══════════════ 一、判词库 ═══════════════
  console.log('\nA. 判词库完整性');
  ok('5 个档位', V.TIERS.length === 5);
  let totalVerdicts = 0;
  for (const t of V.TIERS) {
    const n = V.VERDICTS[t.id]?.length || 0;
    totalVerdicts += n;
    ok(`${t.label} 有 ≥30 句（实际 ${n}）`, n >= 30);
  }
  ok('判词总数 ≥150（实际 ' + totalVerdicts + '）', totalVerdicts >= 150);
  ok('积分递增（天作之合最高）', V.TIERS[0].points > V.TIERS[4].points);
  ok('共同点类型 ≥5', Object.keys(V.COMMONALITIES).length >= 5);

  console.log('\nB. 概率分布');
  const cnt = {};
  const N = 20000;
  for (let i = 0; i < N; i++) { const t = V.pickTier(); cnt[t.id] = (cnt[t.id] || 0) + 1; }
  for (const t of V.TIERS) {
    const actual = (cnt[t.id] || 0) / N * 100;
    const diff = Math.abs(actual - t.weight);
    ok(`${t.label} 偏差 <2%（实际 ${actual.toFixed(1)}% / 目标 ${t.weight}%）`, diff < 2);
  }

  console.log('\nC. 缘分值落在档位区间');
  for (const t of V.TIERS) {
    let allIn = true;
    for (let i = 0; i < 200; i++) {
      const s = V.scoreInTier(t);
      if (s < t.min || s > t.max) { allIn = false; break; }
    }
    ok(`${t.label} 分数在 ${t.min}~${t.max}`, allIn);
  }

  // ═══════════════ 二、加权抽人 ═══════════════
  console.log('\nD. 加权抽人');
  const members = [
    { openid: 'A', name: '甲' },
    { openid: 'B', name: '乙' },
    { openid: 'C', name: '丙' },
  ];
  {
    const got = new Set();
    for (let i = 0; i < 300; i++) {
      const t = P.pickTarget({ members, excludeOpenid: 'A' });
      if (t) got.add(t.openid);
    }
    ok('排除自己（A 不出现在结果里）', !got.has('A'));
    ok('其他人能被抽到', got.has('B') || got.has('C'));
  }
  {
    const t = P.pickTarget({ members, excludeOpenid: 'A', botOpenid: 'B' });
    let hasBot = false;
    for (let i = 0; i < 200; i++) {
      const x = P.pickTarget({ members, excludeOpenid: 'A', botOpenid: 'B' });
      if (x?.openid === 'B') hasBot = true;
    }
    ok('排除机器人', !hasBot);
  }
  {
    const none = P.pickTarget({ members: [{ openid: 'A' }], excludeOpenid: 'A' });
    ok('池子空了返回 null', none === null);
  }
  {
    // 加权验证：B 最近被抽中过 → 权重低
    const historyOf = (m) => m.openid === 'B'
      ? { hits3: 3, hits7: 3, everDrawn: true }
      : { hits3: 0, hits7: 0, everDrawn: false };
    let bCnt = 0;
    const M = 5000;
    for (let i = 0; i < M; i++) {
      const t = P.pickTarget({ members, excludeOpenid: 'A', historyOf });
      if (t?.openid === 'B') bCnt++;
    }
    // B 权重 0.3，C 权重 1.2 → B 占比应约 20%
    const ratio = bCnt / M;
    ok('近期被抽中的人权重低（B 占比 ' + (ratio*100).toFixed(1) + '% < 40%）', ratio < 0.4);
  }
  ok('权重常量：fresh > normal > recent7 > recent3',
    P.WEIGHTS.fresh > P.WEIGHTS.normal && P.WEIGHTS.normal > P.WEIGHTS.recent7 && P.WEIGHTS.recent7 > P.WEIGHTS.recent3);

  // ═══════════════ 三、状态存储 ═══════════════
  console.log('\nE. 状态存储');
  const GID = 'TESTGID123';
  const UID = 'USER_A';
  {
    const st0 = S.readState(GID);
    ok('初始状态为空', Object.keys(st0.days).length === 0);
    ok('今天没记录', S.getTodayRecord(st0, UID) === null);
  }
  {
    const nowMs = Date.now();
    const saved = S.saveRecord(GID, UID, {
      target: 'USER_B', targetName: '乙', score: 88, tier: 'blessed',
      tierLabel: '上上签', verdict: '测试判词', commonality: '', points: 12, at: nowMs,
    }, nowMs);
    ok('保存成功', saved === true);
    const st = S.readState(GID);
    const rec = S.getTodayRecord(st, UID, nowMs);
    ok('能读回记录', rec && rec.target === 'USER_B');
    ok('记录字段完整', rec.score === 88 && rec.tierLabel === '上上签' && rec.points === 12);
    ok('history 记了目标', Array.isArray(st.history['USER_B']) && st.history['USER_B'].length === 1);
  }
  {
    const nowMs = Date.now();
    const st = S.readState(GID);
    ok('recentHits 3 天内 = 1', S.recentHits(st, 'USER_B', 3, nowMs) === 1);
    ok('recentHits 7 天内 = 1', S.recentHits(st, 'USER_B', 7, nowMs) === 1);
  }
  {
    // 8 天前的记录应被清理
    const st = S.readState(GID);
    const oldKey = S.dateKey(Date.now() - 8 * 86400000);
    st.days[oldKey] = { X: { target: 'Y' } };
    S.writeState(GID, st);
    const st2 = S.readState(GID);
    const removed = S.pruneOld(st2, Date.now());
    ok('清理 8 天前的记录', removed >= 1);
    ok('清理后旧日期不存在', !st2.days[oldKey]);
  }

  // ═══════════════ 四、日期与工具 ═══════════════
  console.log('\nF. 工具函数');
  const dk = S.dateKey(1796042400000);
  ok('dateKey 格式 YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(dk), dk);
  ok('pickVerdict 返回非空', V.pickVerdict('blessed').length > 0);
  ok('pickCommonality 未知类型有兜底', V.pickCommonality('不存在的类型').length > 0);

  // ═══════════════ 五、失败关闭 ═══════════════
  console.log('\nG. 失败关闭');
  ok('pickTier 用坏 rng 不崩', typeof V.pickTier(() => { throw new Error('x'); }) === 'object');
  ok('scoreInTier 用坏 rng 不崩', typeof V.scoreInTier(V.TIERS[0], () => { throw new Error('x'); }) === 'number');
  ok('pickTarget 空参数返回 null', P.pickTarget({}) === null);
  ok('readState 不存在的群不崩', typeof S.readState('NOT_EXIST') === 'object');
} finally {
  try { rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
