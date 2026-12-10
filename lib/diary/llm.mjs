/**
 * diary/llm — 调宿主 LLM 生成一篇日记（R6.5）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么不复用 lib/pure/llm-host.mjs 的 createHostLlm().polish()
 *
 *   那个是「润色一句话」，prompt 是"只润色不新增"。日记是「生成一篇」，
 *   完全不同的任务。但它的**底层收流逻辑**（llm.stream + collectStreamText +
 *   超时）是通用的，这里照抄同一套，避免重复踩坑。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 关键约束（照抄 llm-host 头部注释的教训）：
 *
 *   · `kernel.get('llm')` 在 **handler / 定时任务**里能拿到，在**按钮回调**里拿不到。
 *     日记只在定时任务（diary-task hook）里调，所以安全。
 *   · `llm.stream({provider, model, system, messages, maxTokens})` 是唯一正确入口。
 *   · 失败必须静默降级（返回 null），绝不抛、绝不影响主链。
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { svcOf, resolveDefaultRoute } from '../pure/llm-host.mjs';
import { readFileSync as _rfDiary } from 'node:fs';
import { join as _joinDiary } from 'node:path';
import { appendLogRotating } from '../log-rotate.mjs';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { EXT_DATA } from '../pack-paths.mjs';
import { buildPersonaFull } from '../pure/persona-prompt.mjs';

/** 诊断日志：LLM 失败时写一行，方便定位「无服务/无路由/超时/空文本」哪一环断了。 */
function diag(event, detail = '') {
  try {
    const file = join(EXT_DATA, 'diary-diag.log');
    mkdirSync(dirname(file), { recursive: true });
    const line = `${new Date().toISOString()} [diary] ${event}${detail ? ' ' + detail : ''}\n`;
    appendLogRotating(file, line, 256 * 1024);
  } catch { /* 日志失败绝不影响主流程 */ }
}

/**
 * 最终兜底路由：读 model-default.json（主人在那儿配了 provider/model）。
 *
 * ★ 2026-12-10 修：日记 diag 里 `no-route` 出现 46 次 —— 有 llm 服务但
 *   `resolveDefaultRoute()` 返回空（它走远程 typert 调用，实测会返回空或抛错）。
 *   编年史那边（lib/pure/llm-call.mjs）早有这层兜底，日记这边漏了，
 *   于是同一个进程里「编年史写得出、日记写不出」。
 *   这个文件的配置本来就是生效的默认模型，直接用它最稳。
 */
function routeFromModelDefault() {
  try {
    const p = _joinDiary(EXT_DATA, 'model-default.json');
    const cfg = JSON.parse(_rfDiary(p, 'utf8'));
    if (cfg?.enabled === false) return null;
    const provider = String(cfg?.provider ?? '').trim();
    const model = String(cfg?.model ?? '').trim();
    if (!provider || !model) return null;
    return { provider, model };
  } catch {
    return null;
  }
}

/**
 * 下钻 ctx：hook 的 env 本身可能没有 kernel/caps，真正的服务容器在 env.ctx 上。
 * 兼容两种传法：传 env 或传 env.ctx 都能拿到 llm。
 */
function llmCtxOf(p) {
  if (!p) return undefined;
  // ① 直接传了能拿服务的 ctx
  if (p.ctx) return p.ctx;
  // ② 传的是 env，服务容器在 env.ctx
  if (p.env?.ctx) return p.env.ctx;
  // ③ 传的是 env，但 env 本身就是 ctx
  if (p.env) return p.env;
  return undefined;
}

/** 收流（同 llm-host.collectStreamText）。 */
async function collectStreamText(stream) {
  let out = '';
  for await (const chunk of stream) {
    if (typeof chunk === 'string') { out += chunk; continue; }
    if (!chunk || typeof chunk !== 'object') continue;
    // ★★ 2026-12-07 修（真机实证：编年史正文变成了英文思考过程）：
    //
    //   llm.stream 产出的是「带 type 的 delta」，其中 `reasoning-delta` 是模型的
    //   **思考过程**，不是正文。原实现只看 `chunk.text` 有没有值就拼进去 ⇒
    //   思考块和正文混在一起落盘（chronicle.md 里出现
    //   「Write a short paragraph, under 150 Chinese characters…」）。
    //
    //   官方 dsh-llm 的 joinAssistantStreamText() 明确只取 text-delta：
    //     「reasoning and Tool-call fragments are excluded」
    //   这里对齐：按 type 排除思考/工具块，再取文本。
    const t = String(chunk.type || '');
    if (t === 'reasoning-delta' || t === 'reasoning') continue;
    if (t === 'tool-call' || t === 'tool-call-delta') continue;
    if (typeof chunk.text === 'string') { out += chunk.text; continue; }
    if (typeof chunk.delta === 'string') { out += chunk.delta; continue; }
    if (chunk.delta && typeof chunk.delta.text === 'string') { out += chunk.delta.text; continue; }
  }
  return out;
}

/** 带超时收集。超时返回 null。 */
async function collectWithTimeout(stream, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('__timeout__'), Math.max(1, ms));
    timer.unref?.();
  });
  try {
    const r = await Promise.race([
      collectStreamText(stream).then((t) => ({ text: t })),
      timeout,
    ]);
    if (r === '__timeout__') return null;
    return r.text;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 拼接日记生成 prompt。 */
function buildPrompt(persona, events, meta) {
  const lines = [];
  lines.push(`你是在给「${persona}」写今天（${meta.date}）的日记。`);
  lines.push('');
  lines.push('今天这个群里发生了这些事（按时间顺序）：');
  if (!events || !events.length) {
    lines.push('（今天群里很安静，没什么人说话）');
  } else {
    for (const e of events) lines.push(`- ${e}`);
  }
  lines.push('');
  lines.push('用「' + persona + '」的口吻，写一篇 150-250 字的日记。');
  lines.push('');
  lines.push('铁律：');
  lines.push('· 第一人称（"我"），像她自己晚上睡前写的');
  lines.push('· 只写这个群里真实发生的事，不编造、不脑补');
  lines.push('· 不出现群友的真实昵称或编号，用"有人""大家""他/她"代指');
  lines.push('· 不写敏感内容、不写隐私、不写具体争吵细节');
  lines.push('· 结尾可以有一句她自己的小情绪或小想法');
  lines.push('· 直接输出日记正文，不加"今天的日记："这类标题，不加引号，不加旁白');
  return lines.join('\n');
}

/**
 * 调 LLM 生成一篇日记。
 *
 * @param {object} p
 * @param {any} p.ctx         定时任务的 ctx（能拿到 llm 服务）
 * @param {string} p.persona   人格名（爱莉希雅）
 * @param {string[]} p.events  脱敏后的群聊事件列表
 * @param {{date:string, timeoutMs?:number}} p.meta
 * @returns {Promise<string|null>} 日记正文；失败/超时/无模型 → null
 */
export async function generateDiary(p) {
  try {
    const ctx = llmCtxOf(p);
    const llm = svcOf(ctx, 'llm');
    if (!llm || typeof llm.stream !== 'function') {
      // ★ 2026-12-08：带上更细的原因 —— 光说"拿不到"没法定位。
      //   桥是否存在、ctx 有没有 get、globalThis 桥读没读到，三条线分开说。
      let bridge = 'n/a';
      try {
        const b = globalThis[Symbol.for('bnnbotbox.llm.v1')];
        bridge = b ? ('exists:' + typeof b?.llm?.stream) : 'absent';
      } catch { bridge = 'throw'; }
      diag('no-llm', [
        ctx === undefined ? 'ctx=undefined' : 'ctx存在',
        'hasGet=' + (typeof ctx?.get),
        'bridge=' + bridge,
      ].join(' '));
      return null;
    }

    // ★ 2026-12-10：resolveDefaultRoute 为空时回落 model-default.json（见 routeFromModelDefault 注释）
    const route = (await resolveDefaultRoute(llm)) || routeFromModelDefault();
    if (!route) {
      diag('no-route', 'resolveDefaultRoute 与 model-default.json 都拿不到路由');
      return null;
    }

    const timeoutMs = Number(p.meta?.timeoutMs) > 0 ? Number(p.meta.timeoutMs) : 15_000;

    // ★★ 2026-12-08 修（主人口述「自主任务说出来的话过于 AI 了」）：
    //
    //   原来是泛化描述（"温柔、细腻、会写日记的角色"）—— 谁都能套。
    //   但日记是**她**在写，应该带着她的视角和语气。
    //
    //   现在注入完整人格卡 + 保留原有的日记风格约束。
    //   （prompt 里原本就传了 p.persona，但那只给了个名字，没给"她是谁"）
    const personaBlock = buildPersonaFull({ name: p.persona, maxChars: 4500 });
    const system = [
      personaBlock,
      '',
      '---',
      '',
      '## 这次的任务：写今天的日记',
      '以上面那个人格的身份，写今天这篇日记。',
      '**用她自己的口吻。** 自然、不煽情、不刻意，像真实的人睡前随手写的。',
      '不写标题、不写日期、不复述这些要求。',
    ].filter(Boolean).join('\n');

    const prompt = buildPrompt(p.persona, p.events, p.meta);

    const stream = llm.stream({
      provider: route.provider,
      model: route.model,
      system,
      messages: [{
        id: `diary-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'plugin:bnn-custom-diary' },
      }],
      maxTokens: 400,
    });

    const text = await collectWithTimeout(stream, timeoutMs);
    if (!text || !text.trim()) {
      diag('empty', `timeoutMs=${timeoutMs} route=${route.provider}/${route.model}`);
      return null;
    }

    // 清理：去掉可能残留的标题/引号/首尾空白
    const clean = text
      .replace(/^#+\s*/g, '')
      .replace(/^["'「『]+|["'」』]+$/g, '')
      .trim();
    if (!clean) { diag('empty-after-clean'); return null; }
    return clean;
  } catch (e) {
    diag('exception', e instanceof Error ? e.message : String(e));
    return null;
  }
}

export default { generateDiary };
