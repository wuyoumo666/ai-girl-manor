function buildUrl(baseUrl) {
  return String(baseUrl || '').trim().replace(/\/+$/, '') + '/chat/completions';
}

export function hasValidLlmConfig(cfg) {
  return Boolean(cfg?.enabled && cfg.apiKey && cfg.baseUrl && cfg.model);
}

export async function fastSingleCompletion(
  cfg,
  messages,
  { maxTokens = 80, temperature = 0.65, timeoutMs = 1500 } = {}
) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(buildUrl(cfg.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: cfg.model,
        temperature,
        max_tokens: maxTokens,
        stream: false,
        messages
      })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || '';
    return { content, latencyMs: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
  }
}

export async function streamChatCompletion(
  cfg,
  messages,
  { maxTokens = 130, temperature = 0.8, timeoutMs = 4800, onDelta = () => {} } = {}
) {
  const startedAt = Date.now();
  let firstTokenMs = 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(buildUrl(cfg.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: cfg.model,
        temperature,
        max_tokens: maxTokens,
        stream: true,
        messages
      })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.body || ctype.includes('application/json')) {
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content || '';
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

    const totalMs = Date.now() - startedAt;
    return { content: full, firstTokenMs: firstTokenMs || totalMs, totalMs };
  } finally {
    clearTimeout(timer);
  }
}

export async function testLlmLatency(cfg) {
  if (!cfg?.baseUrl || !cfg?.model || !cfg?.apiKey) {
    return { ok: false, error: '请先填写 Base URL、模型名和 API Key' };
  }
  const startedAt = Date.now();
  try {
    const res = await fastSingleCompletion(
      cfg,
      [{ role: 'user', content: '只回复一个字：好' }],
      { maxTokens: 8, temperature: 0.1, timeoutMs: 5000 }
    );
    return {
      ok: true,
      latencyMs: res.latencyMs,
      sample: String(res.content || '').trim().slice(0, 12)
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err?.name === 'AbortError' ? '接口超时（>5s）' : String(err?.message || '连接失败')
    };
  }
}
