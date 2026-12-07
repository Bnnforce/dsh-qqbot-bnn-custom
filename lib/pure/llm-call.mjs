/**
 * pure/llm-call — 扩展 hook 直调宿主 LLM 的唯一入口（2026-12-07）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 为什么需要这一层
 *
 *   扩展 hook 的 ctx 是 qqbot 插件的子 ctx，其 fiber 树里**没有 llm**
 *   （dsh-llm 在另一条 fiber 分支）⟹ 直接 ctx.get('llm') 抛
 *   "cannot get property llm without inject"。
 *
 *   解法：插件 dsh-bnnbotbox（inject 含 'llm'）把真服务挂到
 *   globalThis[Symbol.for('bnnbotbox.llm.v1')]，svcOf 会读到它。
 *   本模块在此基础上补齐「选路由 + 组消息 + 收流 + 超时」。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 契约（与 lib/diary/llm.mjs 一致，改一处要同步另一处）
 *
 *   · 失败一律返回 null，绝不抛
 *   · 拿不到服务 / 无路由 / 超时 / 空文本 都要写诊断
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { svcOf, resolveDefaultRoute } from './llm-host.mjs';
import { EXT_DATA } from '../pack-paths.mjs';

/**
 * 最终兜底路由：读 model-default.json（主人在这儿配了 provider/model）。
 *
 * 为什么需要：llm 服务的 listProviders()/listModels() 走的是远程
 * typert 调用，实测返回空或抛错时 resolveDefaultRoute 返回 null，
 * 于是「有 llm 服务却没有可用路由」。而这个文件的配置本来就是生效的
 * 默认模型，直接用它最稳。
 */
function routeFromModelDefault() {
  try {
    const p = join(EXT_DATA, 'model-default.json');
    const cfg = JSON.parse(readFileSync(p, 'utf8'));
    if (cfg?.enabled === false) return null;
    const provider = String(cfg?.provider ?? '').trim();
    const model = String(cfg?.model ?? '').trim();
    if (!provider || !model) return null;
    return { provider, model };
  } catch {
    return null;
  }
}

/** 收流成文本（兼容字符串 / {text} / {delta} / {delta:{text}} 四种 chunk）。 */
async function collect(stream) {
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

/** 带超时的收流：超时返回 null（不取消流，由 GC 处理）。 */
async function collectWithTimeout(stream, ms) {
  let timer;
  try {
    return await Promise.race([
      collect(stream),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 调宿主 LLM 生成一段文本。
 *
 * @param {object} ctxOrEnv   hook 的 env 或 ctx（内部经 svcOf 兜底）
 * @param {{system?:string, prompt:string, maxTokens?:number, timeoutMs?:number, tag?:string}} p
 * @returns {Promise<string|null>} 文本；任何失败返回 null
 */
export async function callHostLlm(ctxOrEnv, p = {}) {
  const timeoutMs = Number(p.timeoutMs) > 0 ? Number(p.timeoutMs) : 20_000;
  const maxTokens = Number(p.maxTokens) > 0 ? Number(p.maxTokens) : 400;
  try {
    const llm = svcOf(ctxOrEnv?.ctx ?? ctxOrEnv, 'llm');
    if (!llm || typeof llm.stream !== 'function') return null;

    const route = (await resolveDefaultRoute(llm)) || routeFromModelDefault();
    if (!route) return null;

    const stream = llm.stream({
      provider: route.provider,
      model: route.model,
      system: String(p.system ?? ''),
      messages: [{
        id: `${p.tag || 'ext'}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        content: [{ type: 'text', text: String(p.prompt ?? '') }],
        source: { kind: `plugin:bnn-custom-${p.tag || 'llm'}` },
      }],
      maxTokens,
    });

    const text = await collectWithTimeout(stream, timeoutMs);
    if (!text || !String(text).trim()) return null;
    return String(text).trim();
  } catch {
    return null;
  }
}

export default { callHostLlm };
