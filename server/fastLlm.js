import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import { MODEL_TEST_TIMEOUT_MS } from '../shared/protocol.js';

const NATIVE_FETCH = globalThis.fetch;
let customDnsLookup = null;
const MAX_SAFE_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function setDnsLookupForTest(fn) {
  customDnsLookup = typeof fn === 'function' ? fn : null;
}

const VALID_THINKING_EFFORTS = new Set(['none', 'low', 'medium', 'high', 'max', 'auto']);
const THINKING_TOKEN_HEADROOM = { low: 2200, medium: 3400, high: 4500, max: 6500 };
const THINKING_TIMEOUT_BONUS_MS = { low: 10000, medium: 12000, high: 16000, max: 20000 };
const alwaysThinkingModels = new Set();
const noReasoningEffortModels = new Set();
const useMaxCompletionTokensModels = new Set();
const fixedTemperatureModels = new Set();

function detectModelProfile(url, model) {
  const m = String(model || '').trim();
  const host = url.hostname.toLowerCase();
  const isDeepSeek = url.origin === 'https://api.deepseek.com' || /^deepseek/i.test(m);
  const isQwen = host.includes('dashscope') || /^qwen/i.test(m);
  const isZhipu = host.includes('bigmodel.cn') || host.includes('z.ai') || host.includes('zhipu') || /^glm/i.test(m);
  const isKimiAlwaysThink = /^kimi-k3/i.test(m);
  const isGemini3Plus = /^gemini-[34]/i.test(m);
  const isGrokAlwaysThink = /^grok-4\.7/i.test(m);
  const isOpenAiReasoning = /^(?:gpt-5|o1|o3|o4)(?:$|[.-])/i.test(m);
  const isAnthropic = host.includes('anthropic.com') || /^claude/i.test(m);
  return {
    isDeepSeek,
    isQwen,
    isZhipu,
    isKimiAlwaysThink,
    isGemini3Plus,
    isGrokAlwaysThink,
    isOpenAiReasoning,
    isAnthropic
  };
}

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

function isPrivateIpv4(ip) {
  const parts = String(ip || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function extractMappedIpv4(ipv6) {
  const dotted = ipv6.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
  if (dotted) return dotted[1];
  const hex = ipv6.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return '';
}

export function isPrivateOrLoopbackIp(ip) {
  const clean = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const ver = net.isIP(clean);
  if (ver === 4) return isPrivateIpv4(clean);
  if (ver === 6) {
    if (clean === '::' || clean === '::1' || clean === '0:0:0:0:0:0:0:0' || clean === '0:0:0:0:0:0:0:1') return true;
    const mapped = extractMappedIpv4(clean);
    if (mapped) return isPrivateIpv4(mapped);
    if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('ff')) return true;
    if (/^fe[89ab][0-9a-f]:/.test(clean)) return true;
    return false;
  }
  return false;
}

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === 'metadata.google.internal') {
    return true;
  }
  if (net.isIP(h)) return isPrivateOrLoopbackIp(h);
  return false;
}

function matchesAllowedHosts(hostname) {
  const raw = String(process.env.ALLOWED_LLM_HOSTS || '').trim();
  if (!raw) return true;
  const host = String(hostname || '').trim().toLowerCase();
  const entries = raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!entries.length) return true;
  return entries.some((entry) => (entry.startsWith('.') ? host.endsWith(entry) : host === entry || host.endsWith(`.${entry}`)));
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
  if (process.env.ALLOW_PRIVATE_LLM_URL !== '1' && !matchesAllowedHosts(url.hostname)) {
    throw new Error('安全限制：当前服务器仅允许访问白名单内的模型服务商地址。');
  }
  return url;
}

export async function resolveSafeHost(urlObj, lookupFn = null) {
  const url = validateSafeBaseUrl(urlObj instanceof URL ? urlObj.href : String(urlObj || ''));
  if (process.env.ALLOW_PRIVATE_LLM_URL === '1') return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literalVer = net.isIP(host);
  if (literalVer) {
    if (isPrivateOrLoopbackIp(host)) {
      throw new Error('安全限制：不允许将 Base URL 指向本机或内网地址，请填写公网模型厂商地址。');
    }
    return { address: host, family: literalVer };
  }
  const doLookup = lookupFn || customDnsLookup || ((h) => dns.lookup(h, { all: true, verbatim: true }));
  let records;
  try {
    records = await doLookup(host);
  } catch (err) {
    throw new Error(`域名解析失败，无法校验目标地址：${String(err?.code || err?.message || 'DNS error')}`);
  }
  const list = Array.isArray(records) ? records : records ? [records] : [];
  if (!list.length) {
    throw new Error('域名解析为空，无法连接该模型地址。');
  }
  for (const rec of list) {
    const addr = typeof rec === 'string' ? rec : rec?.address;
    if (!addr || isPrivateOrLoopbackIp(addr)) {
      throw new Error('安全限制：目标域名解析到了本机或内网地址，已拦截连接。');
    }
  }
  const first = typeof list[0] === 'string' ? { address: list[0], family: net.isIP(list[0]) || 4 } : list[0];
  return { address: first.address, family: first.family || net.isIP(first.address) || 4 };
}

function pinnedNodeFetch(url, init, resolved) {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const headers = { ...(init.headers || {}) };
    const bodyBuf = init.body !== undefined && init.body !== null ? Buffer.from(String(init.body), 'utf8') : null;
    if (bodyBuf && headers['Content-Length'] === undefined && headers['content-length'] === undefined) {
      headers['Content-Length'] = String(bodyBuf.byteLength);
    }
    const reqOpts = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: init.method || 'GET',
      headers,
      signal: init.signal
    };
    if (url.protocol === 'https:') {
      reqOpts.servername = url.hostname;
    }
    if (resolved?.address) {
      reqOpts.lookup = (_h, opts, cb) => {
        if (typeof opts === 'function') return opts(null, resolved.address, resolved.family);
        if (opts?.all) return cb(null, [{ address: resolved.address, family: resolved.family }]);
        return cb(null, resolved.address, resolved.family);
      };
    }
    const req = mod.request(reqOpts, (res) => {
      const status = res.statusCode || 0;
      const hdrs = new Headers();
      for (const [k, v] of Object.entries(res.headers || {})) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) hdrs.append(k, item);
        } else {
          hdrs.set(k, String(v));
        }
      }
      const webBody = Readable.toWeb(res);
      resolve({
        ok: status >= 200 && status < 300,
        status,
        headers: hdrs,
        body: webBody,
        async text() {
          const chunks = [];
          const reader = webBody.getReader();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            chunks.push(Buffer.from(value));
          }
          return Buffer.concat(chunks).toString('utf8');
        },
        async json() {
          return JSON.parse(await this.text());
        }
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function safeFetch(initialUrl, init = {}) {
  let currentUrl = validateSafeBaseUrl(initialUrl instanceof URL ? initialUrl.href : String(initialUrl || ''));
  let method = init.method || 'GET';
  let body = init.body;
  let headers = { ...(init.headers || {}) };
  const usingNativeFetch = globalThis.fetch === NATIVE_FETCH;

  for (let hop = 0; hop <= MAX_SAFE_REDIRECTS; hop++) {
    const resolved = usingNativeFetch || customDnsLookup ? await resolveSafeHost(currentUrl) : null;
    const res = usingNativeFetch
      ? await pinnedNodeFetch(currentUrl, { method, headers, body, signal: init.signal }, resolved)
      : await globalThis.fetch(currentUrl.href, { method, headers, body, signal: init.signal, redirect: 'manual' });

    if (!REDIRECT_STATUSES.has(res.status)) return res;

    const location = res.headers?.get?.('location') || '';
    if (!location || hop === MAX_SAFE_REDIRECTS) {
      throw new Error('安全限制：模型接口重定向次数过多或目标无效。');
    }
    res.body?.cancel?.().catch(() => {});
    const nextUrl = validateSafeBaseUrl(new URL(location, currentUrl).href);
    if (nextUrl.origin !== currentUrl.origin) {
      // Never forward caller API Key to a different origin after redirect!
      delete headers.Authorization;
      delete headers.authorization;
    }
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
      delete headers['Content-Type'];
      delete headers['content-type'];
    }
    currentUrl = nextUrl;
  }
  throw new Error('安全限制：模型接口重定向次数过多。');
}

function buildApiUrl(baseUrl, endpoint) {
  const url = validateSafeBaseUrl(baseUrl);
  const cleanPath = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  url.pathname = `${cleanPath}/${endpoint.replace(/^\/+/, '')}`;
  return url;
}

function isKnownAlwaysThinkingModel(url, model) {
  const key = modelCapabilityKey(url, model);
  const { isKimiAlwaysThink, isGrokAlwaysThink } = detectModelProfile(url, model);
  return alwaysThinkingModels.has(key) || isKimiAlwaysThink || isGrokAlwaysThink;
}

function applyThinkingParams(body, url, cfg, { allowAlwaysThinkingUpgrade = true } = {}) {
  const key = modelCapabilityKey(url, body.model);
  const profile = detectModelProfile(url, body.model);
  const { isDeepSeek, isQwen, isZhipu, isKimiAlwaysThink, isGemini3Plus, isGrokAlwaysThink, isOpenAiReasoning } = profile;
  let eff = resolveEffectiveEffort(cfg, url, body.model);
  if (eff === 'none' && allowAlwaysThinkingUpgrade && isKnownAlwaysThinkingModel(url, body.model)) {
    eff = 'low';
  }

  if (eff === 'none') {
    if (isDeepSeek || isZhipu) body.thinking = { type: 'disabled' };
    else if (isQwen) body.enable_thinking = false;
    else if (isGemini3Plus) {
      // Gemini 3/4 cannot turn thinking fully off; 'minimal' is the lowest supported tier.
      body.reasoning_effort = 'minimal';
      body.max_tokens = (body.max_tokens || 64) + 512;
    }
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
    } else if (isKimiAlwaysThink) {
      body.reasoning_effort = eff === 'medium' ? 'high' : eff;
    } else if (isGemini3Plus) {
      body.reasoning_effort = eff === 'max' && /^gemini-3/i.test(body.model) ? 'high' : eff;
    } else if (isOpenAiReasoning || isGrokAlwaysThink) {
      body.reasoning_effort = eff === 'max' ? 'xhigh' : eff;
    } else {
      body.reasoning_effort = eff;
    }
    const headroom = THINKING_TOKEN_HEADROOM[eff] || 650;
    body.max_tokens = (body.max_tokens || 64) + headroom;
  }

  if (isKimiAlwaysThink || fixedTemperatureModels.has(key)) {
    delete body.temperature;
  }
  if ((isOpenAiReasoning || useMaxCompletionTokensModels.has(key)) && body.max_tokens !== undefined) {
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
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
  const res = await safeFetch(url, {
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
      if (body.max_tokens !== undefined && /max_completion_tokens|unsupported parameter.*max_tokens/i.test(detail)) {
        useMaxCompletionTokensModels.add(key);
        return requestCompletion(cfg, messages, {
          maxTokens,
          temperature,
          stream,
          signal,
          allowAlwaysThinkingUpgrade,
          _retried: true
        });
      }
      if (body.temperature !== undefined && /temperature.*(?:only|must|unsupported|not supported|fixed|1\.0)/i.test(detail)) {
        fixedTemperatureModels.add(key);
        return requestCompletion(cfg, messages, {
          maxTokens,
          temperature,
          stream,
          signal,
          allowAlwaysThinkingUpgrade,
          _retried: true
        });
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
      const alwaysOn = isKnownAlwaysThinkingModel(new URL(cfg.baseUrl.trim()), cfg.model.trim());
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
  { maxTokens = 130, temperature = 0.8, timeoutMs = 4800, onDelta = () => {}, signal = null, _retried = false } = {}
) {
  const startedAt = Date.now();
  let firstTokenMs = 0;
  const controller = new AbortController();
  const totalTimeout = timeoutMs + getTimeoutBonus(cfg);
  const timer = setTimeout(() => controller.abort(), totalTimeout);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }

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
    let sawDone = false;

    const processLine = (rawLine) => {
      if (sawDone) return;
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload) return;
      if (payload === '[DONE]') {
        sawDone = true;
        return;
      }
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
    };

    try {
      while (!sawDone) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          if (buffer.trim()) processLine(buffer);
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const rawLine of lines) {
          processLine(rawLine);
          if (sawDone) break;
        }
        // Handle a complete `data: [DONE]` arriving without a trailing newline while the socket stays open.
        if (!sawDone && /^data:\s*\[DONE\]\s*$/.test(buffer.trim())) {
          sawDone = true;
          buffer = '';
        }
      }
    } finally {
      clearTimeout(timer);
      if (sawDone) {
        void reader.cancel().catch(() => {});
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }

    if (!full.trim() && isThinkingEnabledEffort(cfg) && !_retried) {
      clearTimeout(timer);
      const alwaysOn = isKnownAlwaysThinkingModel(new URL(cfg.baseUrl.trim()), cfg.model.trim());
      const retry = await streamChatCompletion(
        { ...cfg, thinkingEffort: alwaysOn ? 'low' : 'none' },
        messages,
        {
          maxTokens: alwaysOn ? Math.max(maxTokens, 320) + 1600 : maxTokens,
          temperature,
          timeoutMs: Math.min(timeoutMs, 10000),
          onDelta,
          signal,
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
    if (signal) signal.removeEventListener('abort', onExternalAbort);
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
    const res = await safeFetch(url, {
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
  const { isDeepSeek, isQwen, isZhipu, isKimiAlwaysThink, isGemini3Plus, isGrokAlwaysThink, isAnthropic } =
    detectModelProfile(url, model);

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
    let alwaysThinking = alwaysThinkingModels.has(key) || isKimiAlwaysThink || isGrokAlwaysThink;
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
    const baseLevels = isDeepSeek || isKimiAlwaysThink || alwaysThinking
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
    const mode = isDeepSeek
      ? 'deepseek'
      : isZhipu
        ? 'zhipu'
        : isQwen
          ? 'qwen'
          : isKimiAlwaysThink
            ? 'kimi'
            : isGemini3Plus
              ? 'gemini'
              : isGrokAlwaysThink
                ? 'grok'
                : isAnthropic
                  ? 'anthropic'
                  : 'openai';
    return {
      ok: true,
      supported: true,
      mode,
      levels,
      recommended: observedReasoning ? 'low' : 'none',
      observedReasoning,
      alwaysThinking,
      probeLatencyMs: probe.latencyMs,
      note: alwaysThinking
        ? `已实测该模型始终开启思考（不支持关闭，低思考耗时 ${probe.latencyMs}ms），推荐选“低思考”兼顾速度与推理！`
        : observedReasoning
          ? `已实测支持思考深度（低思考耗时 ${probe.latencyMs}ms，已检测到思维链），推荐选“低思考”增强推理！`
          : isDeepSeek || isZhipu || isQwen || isGemini3Plus
            ? `接口接受思考参数（耗时 ${probe.latencyMs}ms），短题未展开思维链字段，仍可在推理局选“低思考”或“关闭”。`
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
