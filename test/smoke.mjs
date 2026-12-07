/**
 * bnn-custom 冒烟测试套件（2026-12-02 新建）
 *
 * 为什么要建：这个包有 **278 个 js 文件、0 个测试**，是四个仓库里唯一裸奔的。
 * 开源扫描把「全包零测试」列为待办，这里先补最关键的：
 *
 *   1. **模块可加载**：所有 lib/pure 下模块能 import 成功（防语法/循环依赖）
 *   2. **纯函数行为**：选几个逻辑最容易写错、且不依赖 IO 的函数做真断言
 *   3. **错误码契约**：ERR/DEGRADE 的键必须稳定（外部靠它判断）
 *
 * 不做的事（留给各自专项测试）：
 *   · 需要真实群数据/网络的（那在 Bot/维护/04-测试/ 里已有 135 个）
 *   · 卡片渲染的像素级断言（那在 mock-card-theme 里）
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

/*
 * 2026-12-06 修（结构缺陷）：本文件原来在**模块顶层直接执行**测试。
 * 任何 `import()` 它都会跑整套测试并 `process.exit()` ——
 * 实测：全量 import 扫描被这里打断，后面的检测全丢。
 *
 * 现在整段执行逻辑收进 main()，只在**直接运行**时调用。
 */
const __isMain = (() => {
  try { if (typeof import.meta.main === "boolean") return import.meta.main; } catch { /* ignore */ }
  try {
    const a = String(process.argv?.[1] ?? "");
    const b = decodeURIComponent(new URL(import.meta.url).pathname);
    return a ? (a === b || a.endsWith(b.split("/").pop())) : false;
  } catch { return false; }
})();


const HERE = dirname(fileURLToPath(import.meta.url));
const PURE = join(HERE, '..', 'lib', 'pure');

let pass = 0;
let fail = 0;
const failures = [];

function ok(cond, name, extra) {
  if (cond) { pass++; return; }
  fail++;
  failures.push(name + (extra ? ' | ' + extra : ''));
}
function eq(a, b, name) {
  ok(Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b), name,
    '实际 ' + JSON.stringify(a) + ' 期望 ' + JSON.stringify(b));
}

// ── 1. 所有 lib/pure 模块必须能加载 ──────────────────────────
async function main() {
  {
    const files = readdirSync(PURE).filter((f) => f.endsWith('.mjs'));
    ok(files.length > 0, 'lib/pure 下有模块', '找到 ' + files.length + ' 个');
    for (const f of files) {
      try {
        await import(pathToFileURL(join(PURE, f)).href);
        pass++;
      } catch (e) {
        fail++;
        failures.push('加载失败 ' + f + ' | ' + (e instanceof Error ? e.message.slice(0, 80) : String(e).slice(0, 80)));
      }
    }
  }

  // ── 2. card-theme：视觉宽度与进度条 ─────────────────────────
  {
    const T = await import(pathToFileURL(join(PURE, 'card-theme.mjs')).href);

    // bar()：0 → 全空，1 → 全满，超界要夹紧
    if (typeof T.bar === 'function') {
      const b0 = T.bar(0);
      const b1 = T.bar(1);
      ok(b0.length === b1.length, 'bar 长度一致', '0→' + b0.length + ' 1→' + b1.length);
      ok(!/[█]/.test(b0), 'bar(0) 不应含实心块');
      ok(!/[░]/.test(b1), 'bar(1) 不应含空心块');
      eq(T.bar(-1).length, b0.length, 'bar(-1) 应夹紧到 0');
      eq(T.bar(2).length, b1.length, 'bar(2) 应夹紧到 1');
    }

    // stars()：0 分无星，满分全星
    if (typeof T.stars === 'function') {
      const s0 = T.stars(0);
      const s10 = T.stars(10);
      ok(typeof s0 === 'string' && s0.length >= 0, 'stars(0) 返回字符串');
      ok(s10.length >= s0.length, 'stars(10) 不短于 stars(0)');
    }

    // visualWidth：emoji 占 2 列（这是 row() 对齐的基础）
    // ⚠️ 实测发现：visualWidth 的设计是「半角 0.5、全角 1」（不是终端列数）。
    //    第一版测试按「ASCII=1 列」写，被断言抓住 —— 记下来避免下次又写错。
    if (typeof T.visualWidth === 'function') {
      eq(T.visualWidth('abc'), 1.5, 'visualWidth 纯 ASCII（半角 0.5/字）');
      ok(T.visualWidth('🌸') >= 1, 'visualWidth emoji 全角 1', String(T.visualWidth('🌸')));
      ok(T.visualWidth('a🌸b') > T.visualWidth('ab'), 'visualWidth 含 emoji 更宽');
      eq(T.visualWidth(''), 0, 'visualWidth 空串为 0');
      eq(T.visualWidth(null), 0, 'visualWidth null 不崩');
    }
  }

  // ── 3. face-safe：表情占位符必须能还原 ──────────────────────
  {
    const F = await import(pathToFileURL(join(PURE, 'face-safe.mjs')).href);

    if (typeof F.maskFaces === 'function' && typeof F.hasFace === 'function') {
      const plain = '没有表情的普通文本';
      ok(!F.hasFace(plain), 'hasFace 普通文本应为 false');
      // ⚠️ 实测：maskFaces 返回 {text, faces, restore}，不是字符串。
      const masked = F.maskFaces(plain);
      ok(masked && typeof masked === 'object', 'maskFaces 返回对象');
      eq(masked.text, plain, 'maskFaces 无表情时 text 原样');
      eq(masked.faces.length, 0, 'maskFaces 无表情时 faces 为空');
      const restored = masked.restore(masked.text);
      eq(restored, plain, 'maskFaces restore 可还原');
    }

    // restoreEach：空输入不应崩
    if (typeof F.restoreEach === 'function') {
      try {
        F.restoreEach([], () => '');
        pass++;
      } catch (e) {
        fail++;
        failures.push('restoreEach 空数组不应抛 | ' + String(e).slice(0, 60));
      }
    }
  }

  // ── 4. errors：错误码契约必须稳定 ───────────────────────────
  {
    const E = await import(pathToFileURL(join(PURE, 'errors.mjs')).href);

    ok(E.ERR && typeof E.ERR === 'object', 'ERR 存在');
    ok(E.DEGRADE && typeof E.DEGRADE === 'object', 'DEGRADE 存在');

    // 这些码被外部代码按字符串判断，改了就是破坏性变更
    const mustHave = ['INVALID_ARG', 'CONFIG_INVALID'];
    for (const k of mustHave) {
      ok(typeof E.ERR[k] === 'string', 'ERR.' + k + ' 应是字符串', String(E.ERR[k]));
    }

    // shopErr 应产出带 code 的 Error
    if (typeof E.shopErr === 'function') {
      const err = E.shopErr(E.ERR.INVALID_ARG, '测试消息');
      ok(err instanceof Error, 'shopErr 返回 Error');
      eq(err.code, E.ERR.INVALID_ARG, 'shopErr 带上 code');
      ok(String(err.message).includes('测试消息'), 'shopErr 保留消息');
    }

    // shouldWarn：不应崩
    if (typeof E.shouldWarn === 'function') {
      try {
        E.shouldWarn(E.shopErr(E.ERR.INVALID_ARG, 'x'));
        pass++;
      } catch (e) {
        fail++;
        failures.push('shouldWarn 不应抛 | ' + String(e).slice(0, 60));
      }
    }
  }

  // ── 5. envs：数据根推导 ─────────────────────────────────────
  {
    const V = await import(pathToFileURL(join(PURE, 'envs.mjs')).href);
    if (typeof V.dataRootOf === 'function') {
      const r1 = V.dataRootOf({ dataRoot: '/x/y' });
      eq(r1, '/x/y', 'dataRootOf 直接取字段');
      const r2 = V.dataRootOf({});
      ok(typeof r2 === 'string', 'dataRootOf 空对象返回字符串', typeof r2);
      const r3 = V.dataRootOf(null);
      ok(typeof r3 === 'string', 'dataRootOf null 不崩', typeof r3);
    }
  }

  // ── 汇总 ────────────────────────────────────────────────────
  console.log('');
  console.log('[bnn-custom-test] ' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail > 0) {
    console.log('失败项:');
    for (const f of failures) console.log('  ❌ ' + f);
    process.exit(1);
  }
  console.log('[bnn-custom-test] 全部通过');
}

if (__isMain) { await main(); }
