import { MODEL_TEST_TIMEOUT_MS } from '../shared/protocol.js';

const VALID_THINKING_EFFORTS = new Set(['none', 'low', 'medium', 'high', 'max', 'auto']);
const THINKING_TOKEN_HEADROOM = { low: 2200, medium: 3400, high: 4500, max: 6500 };
const THINKING_TIMEOUT_BONUS_MS = { low: 10000, medium: 12000, high: 16000, max: 20000 };
const alwaysThinkingModels = new Set();
const noReasoningEffortModels = new Set();

function modelCapabilityKey(url, model) {
  return `${url.origin}|${String(model || '').trim().toLowerCase()}`;
}

function isThinkingEnabledEffort(cfg) {
  const eff = normalizeThinkingEffort(cfg?.thinkingEffort);
  return eff === 'low' || eff === 'medium' || eff === 'high' || eff === 'max';
}

function apiToken(value) {
  return String(value || '').trim().replace(/^(?:Authorization:\s*)?Bearer(?:\s+|$)/i, '').trim();
}

export function normalizeThinkingEffort(value) {
  const v = String(value || '').trim().toLowerCase();
  return VALID_THINKING_EFFORTS.has(v) ? v : '';
}

function resolveEffectiveEffort(cfg, url, model) {
  const explicit = normalizeThinkingEffort(cfg?.thinkingEffort);
  if (explicit) return explicit;
  // Backward-compatible default: keep deepseek-flash ultra-fast with thinking disabled unless explicitly chosen
  if (url.origin === 'https://api.deepseek.com' && model === 'deepseek-flash') return 'none';
  return 'auto';
}

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === 'metadata.google.internal') {
    return true;
  }
  if (h === '::1' || h === '0:0:0:0:0:0:0:1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function validateSafeBaseUrl(baseUrl) {
  let url;
  try {
    url = new URL(String(baseUrl || '').trim());
  } catch {
    throw new Error('Base URL 格式不正确，请填写以 https:// 开头的完整接口地址。');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Base URL 仅支持 https:// 或 http:// 协议。');
  }
  if (process.env.ALLOW_PRIVATE_LLM_URL !== '1' && isPrivateOrLoopbackHost(url.hostname)) {
    throw new Error('安全限制：不允许将 Base URL 指向本机或内网地址，请填写公网模型厂商地址。');
  }
  return url;
}

function buildApiUrl(baseUrl, endpoint) {
  const url = validateSafeBaseUrl(baseUrl);
  const cleanPath = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  url.pathname = `${cleanPath}/${endpoint.replace(/^\/+/, '')}`;
  return url;
}

function applyThinkingParams(body, url, cfg, { allowAlwaysThinkingUpgrade = true } = {}) {
  const key = modelCapabilityKey(url, body.model);
  let eff = resolveEffectiveEffort(cfg, url, body.model);
  if (eff === 'none' && allowAlwaysThinkingUpgrade && alwaysThinkingModels.has(key)) {
    eff = 'low';
  }
  const isDeepSeek = url.origin === 'https://api.deepseek.com' || /^deepseek/i.test(body.model);
  const isQwen = url.hostname.includes('dashscope') || /^qwen/i.test(body.model);
  const isZhipu =
    url.hostname.includes('bigmodel.cn') ||
    url.hostname.includes('z.ai') ||
    url.hostname.includes('zhipu') ||
    /^glm/i.test(body.model);

  if (eff === 'none') {
    if (isDeepSeek || isZhipu) body.thinking = { type: 'disabled' };
    else if (isQwen) body.enable_thinking = false;
  } else if (eff === 'low' || eff === 'medium' || eff === 'high' || eff === 'max') {
    if (isDeepSeek) {
      body.thinking = { type: 'enabled' };
      body.reasoning_effort = eff;
      delete body.temperature;
    } else if (isZhipu) {
      body.thinking = { type: 'enabled' };
      if ((/^glm-5/i.test(body.model) || alwaysThinkingModels.has(key)) && !noReasoningEffortModels.has(key)) {
        body.reasoning_effort = eff === 'medium' ? 'high' : eff;
      }
    } else if (isQwen) {
      body.enable_thinking = true;
      body.thinking_budget = { low: 512, medium: 1536, high: 3072, max: 6144 }[eff];
    } else {
      body.reasoning_effort = eff;
    }
    const headroom = THINKING_TOKEN_HEADROOM[eff] || 650;
    body.max_tokens = (body.max_tokens || 64) + headroom;
  }
  return eff;
}

function getTimeoutBonus(cfg) {
  const eff = normalizeThinkingEffort(cfg?.thinkingEffort);
  return THINKING_TIMEOUT_BONUS_MS[eff] || 0;
}

async function requestCompletion(
  cfg,
  messages,
  { maxTokens, temperature, stream, signal, allowAlwaysThinkingUpgrade = true, _retried = false }
) {
  const url = validateSafeBaseUrl(cfg.baseUrl);
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith('/chat/completions') ? path : path + '/chat/completions';
  const body = { model: cfg.model.trim(), messages, max_tokens: maxTokens, temperature, stream };
  const eff = applyThinkingParams(body, url, cfg, { allowAlwaysThinkingUpgrade });
  const key = modelCapabilityKey(url, body.model);
  const res = await fetch(url.href, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiToken(cfg.apiKey)}` },
    signal,
    body: JSON.stringify(body)
  });
  if (res.status === 401) throw new Error('HTTP 401：密钥验证失败，请确认 API Key 完整，并且由当前 Base URL 对应的服务商签发。');
  if (res.status === 408 || res.status === 504) throw new Error(`HTTP ${res.status}：模型服务或其网关返回超时，请稍后重试。`);
  if (!res.ok) {
    let detail = '';
    try {
      const errJson = await res.json();
      detail = errJson?.error?.message || errJson?.message || '';
    } catch {
      // ignore non-json error body
    }
    if ((res.status === 400 || res.status === 422) && !_retried) {
      if (allowAlwaysThinkingUpgrade && eff === 'none' && /始终思考|不支持关闭思考|always.*think|cannot disable thinking/i.test(detail)) {
        alwaysThinkingModels.add(key);
        return requestCompletion(
          { ...cfg, thinkingEffort: 'low' },
          messages,
          { maxTokens, temperature, stream, signal, allowAlwaysThinkingUpgrade, _retried: true }
        );
      }
      if (body.reasoning_effort && /reasoning_effort/i.test(detail)) {
        noReasoningEffortModels.add(key);
        return requestCompletion(cfg, messages, {
          maxTokens,
          temperature,
          stream,
          signal,
          allowAlwaysThinkingUpgrade,
          _retried: true
        });
      }
    }
    throw new Error(detail ? `HTTP ${res.status}：${String(detail).slice(0, 120)}` : `HTTP ${res.status}`);
  }
  return res;
}

export function hasValidLlmConfig(cfg) {
  return Boolean(cfg?.enabled && apiToken(cfg.apiKey) && cfg.baseUrl && cfg.model);
}

export async function fastSingleCompletion(
  cfg,
  messages,
  { maxTokens = 80, temperature = 0.65, timeoutMs = 1500, allowAlwaysThinkingUpgrade = true, _retried = false } = {}
) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const totalTimeout = timeoutMs + getTimeoutBonus(cfg);
  const timer = setTimeout(() => controller.abort(), totalTimeout);
  try {
    const res = await requestCompletion(cfg, messages, {
      maxTokens,
      temperature,
      stream: false,
      signal: controller.signal,
      allowAlwaysThinkingUpgrade
    });
    const data = await res.json();
    const msg = data?.choices?.[0]?.message || {};
    const content = msg.content || '';
    const reasoning = msg.reasoning_content || msg.reasoning || '';
    const reasoningTokens = data?.usage?.completion_tokens_details?.reasoning_tokens || 0;
    if (!content.trim() && isThinkingEnabledEffort(cfg) && !_retried) {
      clearTimeout(timer);
      const key = modelCapabilityKey(new URL(cfg.baseUrl.trim()), cfg.model.trim());
      const alwaysOn = alwaysThinkingModels.has(key);
      const retry = await fastSingleCompletion(
        { ...cfg, thinkingEffort: alwaysOn ? 'low' : 'none' },
        messages,
        {
          maxTokens: alwaysOn ? Math.max(maxTokens, 320) + 1600 : maxTokens,
          temperature,
          timeoutMs: Math.min(timeoutMs, 10000),
          _retried: true
        }
      );
      return { ...retry, latencyMs: Date.now() - startedAt };
    }
    return { content, reasoning, reasoningTokens, latencyMs: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
  }
}

export async function streamChatCompletion(
  cfg,
  messages,
  { maxTokens = 130, temperature = 0.8, timeoutMs = 4800, onDelta = () => {}, _retried = false } = {}
) {
  const startedAt = Date.now();
  let firstTokenMs = 0;
  const controller = new AbortController();
  const totalTimeout = timeoutMs + getTimeoutBonus(cfg);
  const timer = setTimeout(() => controller.abort(), totalTimeout);

  try {
    const res = await requestCompletion(cfg, messages, { maxTokens, temperature, stream: true, signal: controller.signal });

    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.body || ctype.includes('application/json')) {
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content || '';
      if (!content.trim() && isThinkingEnabledEffort(cfg) && !_retried) {
        clearTimeout(timer);
        const key = modelCapabilityKey(new URL(cfg.baseUrl.trim()), cfg.model.trim());
        const alwaysOn = alwaysThinkingModels.has(key);
        const retry = await streamChatCompletion(
          { ...cfg, thinkingEffort: alwaysOn ? 'low' : 'none' },
          messages,
          {
            maxTokens: alwaysOn ? Math.max(maxTokens, 320) + 1600 : maxTokens,
            temperature,
            timeoutMs: Math.min(timeoutMs, 10000),
            onDelta,
            _retried: true
          }
        );
        const totalMs = Date.now() - startedAt;
        return { content: retry.content, firstTokenMs: retry.firstTokenMs || totalMs, totalMs };
      }
      firstTokenMs = Date.now() - startedAt;
      if (content) onDelta(content, content);
      return { content, firstTokenMs, totalMs: firstTokenMs };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let full = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          const delta = parsed?.choices?.[0]?.delta?.content || '';
          if (delta) {
            if (!firstTokenMs) firstTokenMs = Date.now() - startedAt;
            full += delta;
            onDelta(delta, full);
          }
        } catch {
          // ignore malformed SSE chunk
        }
      }
    }

    if (!full.trim() && isThinkingEnabledEffort(cfg) && !_retried) {
      clearTimeout(timer);
      const key = modelCapabilityKey(new URL(cfg.baseUrl.trim()), cfg.model.trim());
      const alwaysOn = alwaysThinkingModels.has(key);
      const retry = await streamChatCompletion(
        { ...cfg, thinkingEffort: alwaysOn ? 'low' : 'none' },
        messages,
        {
          maxTokens: alwaysOn ? Math.max(maxTokens, 320) + 1600 : maxTokens,
          temperature,
          timeoutMs: Math.min(timeoutMs, 10000),
          onDelta,
          _retried: true
        }
      );
      const totalMs = Date.now() - startedAt;
      return { content: retry.content, firstTokenMs: retry.firstTokenMs || totalMs, totalMs };
    }
    const totalMs = Date.now() - startedAt;
    return { content: full, firstTokenMs: firstTokenMs || totalMs, totalMs };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLlmModels(cfg) {
  if (![cfg?.baseUrl, cfg?.apiKey].every((v) => typeof v === 'string' && v.trim()) || !apiToken(cfg.apiKey)) {
    return { ok: false, error: '请先填写 Base URL 和 API Key' };
  }
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const url = buildApiUrl(cfg.baseUrl, '/models');
    const res = await fetch(url.href, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiToken(cfg.apiKey)}` },
      signal: controller.signal
    });
    if (res.status === 401) {
      return { ok: false, error: 'HTTP 401：密钥验证失败，请确认 API Key 与 Base URL 匹配。' };
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}：该接口暂不支持读取模型列表` };
    const data = await res.json();
    const rawList = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    const models = rawList
      .map((item) => {
        const id = typeof item === 'string' ? item : String(item?.id || item?.name || '').trim();
        if (!id) return null;
        return { id, ownedBy: item?.owned_by || '' };
      })
      .filter(Boolean)
      .sort((a, b) => a.id.localeCompare(b.id));
    if (!models.length) return { ok: false, error: '接口返回了空的模型列表，请手动输入模型名。' };
    return { ok: true, models, latencyMs: Date.now() - startedAt };
  } catch (err) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? '获取模型列表超时（15 秒）' : String(err?.message || '获取模型列表失败')
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function detectThinkingSupport(cfg) {
  if (![cfg?.baseUrl, cfg?.model, cfg?.apiKey].every((v) => typeof v === 'string' && v.trim()) || !apiToken(cfg.apiKey)) {
    return { ok: false, error: '请先填写 Base URL、模型名和 API Key' };
  }
  const model = cfg.model.trim();
  let url;
  try {
    url = validateSafeBaseUrl(cfg.baseUrl);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const isDeepSeek = url.origin === 'https://api.deepseek.com' || /^deepseek/i.test(model);
  const isQwen = url.hostname.includes('dashscope') || /^qwen/i.test(model);
  const isZhipu =
    url.hostname.includes('bigmodel.cn') ||
    url.hostname.includes('z.ai') ||
    url.hostname.includes('zhipu') ||
    /^glm/i.test(model);

  try {
    const probe = await fastSingleCompletion(
      { ...cfg, thinkingEffort: 'low' },
      [{ role: 'user', content: '用一句话回答：17+28等于几？只回复数字。' }],
      { maxTokens: 24, temperature: 0.1, timeoutMs: 20000 }
    );
    const observedReasoning = Boolean((probe.reasoning && probe.reasoning.trim()) || probe.reasoningTokens > 0);
    if (!probe.content.trim() && !observedReasoning) {
      return { ok: false, error: '探测接口已返回，但内容为空，请确认模型名正确。' };
    }
    const key = modelCapabilityKey(url, model);
    let alwaysThinking = alwaysThinkingModels.has(key);
    if (observedReasoning && !alwaysThinking) {
      try {
        await fastSingleCompletion(
          { ...cfg, thinkingEffort: 'none' },
          [{ role: 'user', content: '回复：好' }],
          { maxTokens: 8, temperature: 0.1, timeoutMs: 10000, allowAlwaysThinkingUpgrade: false }
        );
      } catch (noneErr) {
        if (/始终思考|不支持关闭思考|always.*think|cannot disable thinking/i.test(String(noneErr?.message || ''))) {
          alwaysThinking = true;
          alwaysThinkingModels.add(key);
        }
      }
    }
    const baseLevels = isDeepSeek || alwaysThinking
      ? [
          { value: 'none', label: '关闭（极速）' },
          { value: 'low', label: '低思考（推荐推理）' },
          { value: 'high', label: '高思考（深度推演）' },
          { value: 'max', label: '最高思考（极深）' },
          { value: 'auto', label: '跟随模型默认' }
        ]
      : [
          { value: 'none', label: '关闭（极速）' },
          { value: 'low', label: '低思考（推荐推理）' },
          { value: 'medium', label: '中思考（平衡）' },
          { value: 'high', label: '高思考（深度推演）' },
          { value: 'auto', label: '跟随模型默认' }
        ];
    const levels = alwaysThinking ? baseLevels.filter((l) => l.value !== 'none') : baseLevels;
    return {
      ok: true,
      supported: true,
      mode: isDeepSeek ? 'deepseek' : isZhipu ? 'zhipu' : isQwen ? 'qwen' : 'openai',
      levels,
      recommended: observedReasoning ? 'low' : 'none',
      observedReasoning,
      alwaysThinking,
      probeLatencyMs: probe.latencyMs,
      note: alwaysThinking
        ? `已实测该模型始终开启思考（不支持关闭，低思考耗时 ${probe.latencyMs}ms），推荐选“低思考”兼顾速度与推理！`
        : observedReasoning
          ? `已实测支持思考深度（低思考耗时 ${probe.latencyMs}ms，已检测到思维链），推荐选“低思考”增强推理！`
          : `接口接受思考参数（耗时 ${probe.latencyMs}ms），但未返回思维链字段，可能该模型本身为非思考模型。`
    };
  } catch (err) {
    const msg = String(err?.message || '');
    if (/401/.test(msg)) return { ok: false, error: msg };
    // Model rejected thinking parameters (e.g. HTTP 400 unsupported parameter) -> report cleanly
    if (/400|422/.test(msg)) {
      return {
        ok: true,
        supported: false,
        mode: 'none',
        levels: [
          { value: 'none', label: '关闭（该模型不支持思考深度）' },
          { value: 'auto', label: '跟随模型默认' }
        ],
        recommended: 'none',
        observedReasoning: false,
        note: `当前模型 ${model} 不支持思考深度参数（${msg}），已建议保持“关闭”。`
      };
    }
    return { ok: false, error: msg || '探测思考深度失败' };
  }
}

export async function testLlmLatency(cfg) {
  if (![cfg?.baseUrl, cfg?.model, cfg?.apiKey].every(v => typeof v === 'string' && v.trim()) || !apiToken(cfg.apiKey)) {
    return { ok: false, error: '请先填写 Base URL、模型名和 API Key' };
  }
  const startedAt = Date.now();
  try {
    const res = await fastSingleCompletion(
      cfg,
      [{ role: 'user', content: '只回复一个字：好' }],
      { maxTokens: 16, temperature: 0.1, timeoutMs: MODEL_TEST_TIMEOUT_MS }
    );
    if (!res.content.trim()) return { ok: false, error: '接口已连接，但模型没有返回文字。请检查模型名和接口格式。' };
    return {
      ok: true,
      latencyMs: res.latencyMs,
      observedReasoning: Boolean((res.reasoning && res.reasoning.trim()) || res.reasoningTokens > 0),
      sample: String(res.content || '').trim().slice(0, 12)
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err?.name === 'AbortError'
        ? `游戏已等待 ${MODEL_TEST_TIMEOUT_MS / 1000} 秒，仍未收到完整回复。`
        : err?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT' || err?.cause?.code === 'ETIMEDOUT'
          ? '游戏服务器连接模型接口超时，请检查 Base URL 和服务器网络。'
          : String(err?.message || '连接失败')
    };
  }
}
