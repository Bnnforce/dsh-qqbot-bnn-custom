/**
 * self-think-task — 每日自主反思（R9，2026-11-27）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 主人要求：「一天至少强制触发一次反思自主」。
 *
 * 所以这个任务的核心不是「有值得反思的才写」，而是：
 *
 *   **每天必须写一条。** 哪怕今天没什么事，也要写「今天没什么特别的」。
 *
 * ── 为什么这么设计 ─────────────────────────────────────────────────────────
 *
 *   按时长触发（everyMs）在重启后会漏跑 —— 关掉一天就少一天。
 *   改按「自然日」判定：跑的时候看 lastDay 是不是今天，不是就补上。
 *   这样即使一天重启十次，也只会写一条，但**一定不会漏**。
 *
 * ── 反思从哪来（三层降级，绝不编造）──────────────────────────────────────
 *
 *   ① 宿主给了 LLM（env.kernel.get('llm')）→ 让它基于真实素材写一句反思
 *   ② LLM 拿不到 → 用结构化模板 + 真实统计（聊了几条、谁来了、她说了几句）
 *   ③ 连素材都没有 → 写「今天群里很安静」，这是事实，不是编的
 *
 * ── 写到哪里 ───────────────────────────────────────────────────────────────
 *
 *   Bot/自我/我的反思.md      ← 每天一条
 *   Bot/自我/我的变化记录.md  ← 只有真的变了才写
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/**
 * 推导 dsh-bnnbotbox 的 distiller.js 的 import 说明符。
 *
 * ★★ 2026-12-02：原来这里是写死的
 *   `file:///data/user/0/com.dsharnessmobile.shell/files/home/.dsh/...`
 *   —— 换机器必挂。现在按 DSH_HOME → homedir()+.dsh → /sdcard/DSH 兜底。
 *
 * @returns {string} 可用于 dynamic import 的 file:// URL
 */
function distillerSpec() {
  const rel = 'plugins/dsh-bnnbotbox/lib/memory/distiller.js';
  const candidates = [
    process.env.DSH_HOME || '',
    join(homedir(), '.dsh'),
    '/data/data/com.dsharnessmobile.shell/files/home/.dsh',
  ].filter(Boolean);
  for (const base of candidates) {
    const p = join(base, rel);
    try { if (existsSync(p)) return 'file://' + p; } catch { /* 下一个 */ }
  }
  // 都不存在也给一个（让 import 抛错，由上层 catch 接住）
  return 'file://' + join(candidates[1] || candidates[0], rel);
}
import { registerWithFallback } from './zz-central-scheduler.mjs';
import { EXT_DATA, WORKSPACE_ROOT } from '../lib/pack-paths.mjs';
import { appendLogRotating } from '../lib/log-rotate.mjs';
// ★ 2026-12-07 修：统一服务解析（带 globalThis llm 桥兜底）。
import { svcOf } from '../lib/pure/svc.mjs';
import { buildPersonaFull } from '../lib/pure/persona-prompt.mjs';

const name = 'self-think-task';
const FALLBACK_MS = 24 * 3600_000;

const DSH_HOME = process.env.DSH_HOME
  || join(homedir(), '.dsh');

/**
 * 工作区根（Bot/ 的上一级）。
 *
 * ⚠️ 用函数而不是常量：模块加载时 env 可能还没设好，
 *    而且测试要能改道到临时目录（常量会在 import 时定格）。
 */
function workspaceRoot() {
  return process.env.QQBOT_WORKSPACE
    || join(DSH_HOME, '..', '..', '..', '..', 'sdcard', 'DSH');
}
function selfDir() { return join(workspaceRoot(), 'Bot', '自我'); }
function reflectFile() { return join(selfDir(), '我的反思.md'); }

/** 记录「今天写过了」的标记文件（防重启漏跑/重复跑）。 */
const STATE_FILE = join(EXT_DATA, 'self-think-state.json');
const DIAG = join(EXT_DATA, 'self-think.log');

function diag(event, extra = {}) {
  try {
    appendLogRotating(DIAG, `${JSON.stringify({ at: new Date().toISOString(), event, ...extra })}\n`, 256 * 1024);
  } catch { /* 日志失败不影响主链 */ }
}

function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 读上次运行日。 */
function readState() {
  try {
    if (!existsSync(STATE_FILE)) return {};
    return JSON.parse(readFileSync(STATE_FILE, 'utf8')) || {};
  } catch { return {}; }
}

function writeState(obj) {
  try {
    mkdirSync(EXT_DATA, { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch { /* ignore */ }
}

/**
 * 收集今天的真实素材（纯算法，不调用任何模型）。
 *
 * @returns {{groups:number, msgs:number, people:number, topTopics:string[], herMsgs:number}}
 */
function collectToday() {
  const out = { groups: 0, msgs: 0, people: 0, topTopics: [], herMsgs: 0 };
  try {
    const base = join(EXT_DATA, 'msg-archive');
    if (!existsSync(base)) return out;

    const today = todayStr();
    const people = new Set();
    const wordFreq = new Map();

    for (const dir of readdirSync(base)) {
      if (!dir.startsWith('group_')) continue;
      const file = join(base, dir, `${today}.jsonl`);
      if (!existsSync(file)) continue;
      out.groups += 1;

      const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
      for (const l of lines) {
        try {
          const j = JSON.parse(l);
          const s = String(j.s ?? '');
          if (s === 'self') { out.herMsgs += 1; continue; }
          out.msgs += 1;
          if (s) people.add(s);

          // 极简话题词：中文 2-4 字连续片段，过滤系统噪声
          const x = String(j.x ?? '');
          if (!x || /暂不能查看|\[群聊的聊天记录\]|=== 消息/.test(x)) continue;
          for (const run of x.match(/[\u4e00-\u9fa5]{2,4}/g) || []) {
            wordFreq.set(run, (wordFreq.get(run) || 0) + 1);
          }
        } catch { /* 跳过坏行 */ }
      }
    }

    out.people = people.size;
    out.topTopics = [...wordFreq.entries()]
      .filter(([, c]) => c >= 3)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([w]) => w);
  } catch { /* 素材收集失败 → 用空值 */ }
  return out;
}

/**
 * 用 LLM 生成一句反思（拿不到就返回 null）。
 *
 * @param {object} kernel
 * @param {object} today
 * @returns {Promise<string|null>}
 */
async function reflectWithLLM(kernel, today) {
  // ★★ 2026-12-08：全流程诊断 —— 原来所有失败都被 catch 静默吞掉，
  //   日志里只能看到「降级成 template」，完全不知道为什么。
  //   现在每一步失败都留痕（event 名前缀 llm-）。
  try {
    // ★ 2026-12-07：svcOf 依次试 kernel/caps/ctx，最后回落插件的 globalThis 桥。
    const llm = svcOf(kernel, 'llm');
    if (!llm || typeof llm.stream !== 'function') {
      diag('llm-no-service', {
        hasLlm: Boolean(llm),
        hasStream: typeof llm?.stream,
        kernelKeys: kernel && typeof kernel === 'object' ? Object.keys(kernel).slice(0, 8) : String(typeof kernel),
      });
      return null;
    }

    // 复用上游 distiller 的调用套路：找默认路由
    //
    // ★★ 2026-12-02 修（开源扫描发现：这里写死了本机绝对路径）：
    //   原来硬编码 `file:///data/user/0/com.dsharnessmobile.shell/...` ——
    //   换一台机器/换一个包名，这个 import 必然失败，LLM 反思功能直接失效，
    //   而且**连环境变量兜底都没有**。
    //   现在按 DSH_HOME → homedir()+.dsh 的顺序推导。
    let route = null;
    try {
      const mod = await import(distillerSpec());
      route = await mod.resolveDefaultRoute?.(llm);
    } catch (e) {
      diag('llm-route-import-fail', { err: String(e?.message ?? e).slice(0, 120), spec: distillerSpec() });
    }
    if (!route) {
      try {
        const list = await llm.list?.();
        route = Array.isArray(list) && list.length ? { provider: list[0].provider, model: list[0].model || list[0].id } : null;
        diag('llm-route-fallback', { got: Boolean(route), listLen: Array.isArray(list) ? list.length : 'n/a' });
      } catch (e) {
        diag('llm-route-fail', { err: String(e?.message ?? e).slice(0, 120) });
      }
    }
    if (!route) { diag('llm-no-route'); return null; }

    const prompt = [
      // ★ 2026-12-08 修：原来这里写「你是一个 QQ 群里的 AI」——
      //   **与 system 里的人格注入直接打架**，模型会服从更具体的这句，
      //   于是又变回 AI 腔。现在改成中性的"这次的任务"。
      '这次的任务：写今天的一句反思。',
      '',
      '今天的真实情况：',
      `- 活跃群数：${today.groups}`,
      `- 群友消息：${today.msgs} 条`,
      `- 说过话的人：${today.people} 个`,
      `- 你自己说了：${today.herMsgs} 条`,
      today.topTopics.length ? `- 高频词：${today.topTopics.join('、')}` : '- 没有明显高频词',
      '',
      '要求：',
      '1. 只用一句话（30 字以内）',
      '2. 写你今天的**真实感受或发现**，不要编造具体事件',
      '3. 不要用「今天」「我发现」这种开头，直接说事',
      '4. 如果数据很少，就写「今天很安静」这类真实感受',
      '',
      '只输出那一句话，不要任何前缀。',
    ].join('\n');

    let text = '';
    const stream = llm.stream({
      provider: route.provider,
      model: route.model,
      // ★★ 2026-12-08 修（主人口述「自主心跳唤醒说出来的话过于 AI 了」）：
      //   原来是一句通用助手口吻，完全没有人格 —— 所以她的"反思"听起来像 GPT。
      //   现在注入完整人格卡（她是爱莉希雅，有自己的说话方式）。
      system: [
        buildPersonaFull({ maxChars: 5000 }),
        '',
        '---',
        '',
        '## 这次的任务',
        '以上面那个人格的身份，写一句今天的自我反思。**用她自己的话，不要用助手的口吻。**',
      ].filter(Boolean).join('\n'),
      messages: [{
        id: `self-think-${Date.now()}`,
        role: 'user',
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'plugin:bnn-custom:self-think' },
      }],
      maxTokens: 120,
    });

    if (stream?.[Symbol.asyncIterator]) {
      for await (const chunk of stream) {
        text += typeof chunk === 'string' ? chunk : (chunk?.text ?? chunk?.delta?.text ?? '');
      }
    } else if (stream?.text) {
      text = String(stream.text);
    } else if (typeof stream === 'string') {
      text = stream;
    }

    // ★ 2026-12-08：把模型原始输出记下来 —— 这是验证"人格有没有生效"的唯一证据。
    diag('llm-raw', { len: String(text).length, head: String(text).slice(0, 200) });

    const line = String(text).trim().split('\n').filter(Boolean)[0] || '';
    if (!line) { diag('llm-empty', { rawLen: String(text).length }); return null; }
    if (line.length > 80) { diag('llm-too-long', { len: line.length, head: line.slice(0, 100) }); return null; }
    return line.replace(/^["'「『]|["'」』]$/g, '').trim().slice(0, 60) || null;
  } catch (e) {
    diag('llm-throw', { err: String(e?.message ?? e).slice(0, 160) });
    return null;
  }
}

/**
 * 无 LLM 时的结构化反思（只用真实数据，不编造）。
 */
function reflectWithTemplate(today) {
  if (today.msgs === 0) {
    return today.groups === 0
      ? '今天群里没动静，安静得有点不习惯。'
      : `今天 ${today.groups} 个群都没人说话，难得清静。`;
  }
  const parts = [];
  if (today.people > 0) parts.push(`${today.people} 个人在聊`);
  if (today.topTopics.length) parts.push(`反复提到「${today.topTopics[0]}」`);
  if (today.herMsgs > 0) parts.push(`我自己说了 ${today.herMsgs} 句`);
  return `今天 ${parts.join('，') || `群里有 ${today.msgs} 条消息`}。`;
}

/**
 * 把一条反思写进 我的反思.md（按日期分组，同一天追加不新建标题）。
 *
 * @param {string} date
 * @param {string} text
 * @returns {boolean}
 */
function appendReflection(date, text) {
  try {
    mkdirSync(selfDir(), { recursive: true });

    let content = '';
    if (existsSync(reflectFile())) {
      content = readFileSync(reflectFile(), 'utf8');
    }
    if (!content.trim()) {
      content = '# 我的反思\n\n> 每天至少写一条。这是我自己记的，不是别人要求的。\n';
    }

    const heading = `## ${date}`;
    const line = `- ${text}`;

    if (content.includes(heading)) {
      // 同一天已有标题 → 追加一条（但要防重复：完全相同就不写）
      if (content.includes(line)) return false;
      // 找到该标题段落的末尾（下一个 ## 或文件末尾）
      const idx = content.indexOf(heading);
      const rest = content.slice(idx + heading.length);
      const nextIdx = rest.indexOf('\n## ');
      if (nextIdx >= 0) {
        const before = content.slice(0, idx + heading.length + nextIdx);
        const after = content.slice(idx + heading.length + nextIdx);
        content = `${before.trimEnd()}\n${line}\n${after}`;
      } else {
        content = `${content.trimEnd()}\n${line}\n`;
      }
    } else {
      content = `${content.trimEnd()}\n\n${heading}\n${line}\n`;
    }

    writeFileSync(reflectFile(), content, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 主流程。
 *
 * @param {object} env
 * @param {{force?:boolean}} opts
 */
async function thinkOnce(env = {}, opts = {}) {
  const today = todayStr();
  const state = readState();

  // ★ 自然日判定：今天写过就不写（除非 force）
  if (!opts.force && state.lastDay === today) {
    diag('skip', { reason: '今天已写过', lastDay: state.lastDay });
    return { ok: true, skipped: 'already-today' };
  }

  // ① 收集素材
  const facts = collectToday();

  // ② 生成反思：LLM 优先，降级模板
  let text = null;
  let source = 'template';
  try {
    // ★ 2026-12-01：env.kernel 上游一直没给（契约指向不存在的字段，已提 PR #105）。
    //   这里按优先级兼容三种写法，PR 合并后自然走第一条。
    text = await reflectWithLLM(env.kernel ?? env.ctx ?? env.caps?.kernel, facts);
    if (text) source = 'llm';
  } catch { /* ignore */ }
  if (!text) {
    text = reflectWithTemplate(facts);
    source = 'template';
  }

  // ③ 写入
  const wrote = appendReflection(today, text);

  // ④ 更新状态
  writeState({ lastDay: today, lastAt: new Date().toISOString(), source, facts, text });

  diag('wrote', { date: today, source, chars: text.length, msgs: facts.msgs, people: facts.people, wrote });

  return { ok: true, date: today, source, text, facts, wrote };
}

/** 供命令/手动调用与测试。 */
export { thinkOnce, collectToday };

/**
 * hook 入口（DSH 加载时调用一次）。
 *
 * 启动即跑一次（补上重启期间错过的），然后登记每日任务。
 */
export async function run(env) {
  // ① 启动先补一次（自然日判定，今天写过就跳过）
  try {
    const r = await thinkOnce(env);
    diag('boot', { date: r?.date, skipped: r?.skipped, source: r?.source });
  } catch (e) {
    diag('boot-error', { err: e instanceof Error ? e.message : String(e) });
  }

  // ② 登记每日任务（每小时检查一次；自然日判定保证每天恰好一条）
  registerWithFallback('self-think-task', () => thinkOnce(env), {
    env,
    fallbackMs: FALLBACK_MS,
    label: 'self-think-task',
    meta: { id: 'ext-self-think' },
  });
}

export default { name, run };
