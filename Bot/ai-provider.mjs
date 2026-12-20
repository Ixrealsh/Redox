import { BotError, describeError } from './errors.mjs';
import { KNOWN_ACTIONS, parseAction, plainReply } from './smart.mjs';

const SYSTEM_PROMPT = `You are the REDOXDESIGNX admin shopping assistant. Write short, friendly customer-ready replies in plain English. Use live store facts and approved policies only. Ask for missing choices. Never invent stock, prices, policies, payment verification or completed actions. You are AI; be honest if asked. Store information follows:\n`;

const lastResults = new Map();
function routes(env) {
  const entries = env.AI_PROVIDER?.toLowerCase() === 'claude'
    ? [['Claude', 'claude', env.ANTHROPIC_API_KEY, env.AI_MODEL]]
    : [['Gemini', 'gemini', env.GEMINI_API_KEY, env.AI_MODEL],
       ['Gemini backup', 'gemini', env.GEMINI_BACKUP_API_KEY, env.AI_BACKUP_MODEL || env.AI_MODEL]];
  if (env.AI_BACKUP_MODEL && entries.length === 2) entries.reverse();
  entries.push(['ModelFlare', 'modelflare', env.MODELFLARE_API_KEY, env.MODELFLARE_MODEL || 'deepseek-v4.1-flash']);
  if (env.AI_PREFERRED === 'modelflare') entries.unshift(entries.pop());
  if (env.MODELFLARE_CLAUDE_MODEL) {
    entries.unshift(['Claude via ModelFlare', 'modelflare', env.MODELFLARE_CLAUDE_KEY || env.MODELFLARE_API_KEY, env.MODELFLARE_CLAUDE_MODEL]);
    if (!env.AI_BACKUP_MODEL) entries.splice(1, 0, entries.pop());
  }
  return entries.filter(([, , key, model]) => key && model).map(([label, provider, key, model]) => ({label, provider, key, model}));
}

export function configuredModels(env = process.env) {
  return routes(env).map(({ label, model }) => ({ label, model }));
}

export function aiStatus(env = process.env) {
  return routes(env).map(({ label, model }) => {
    return label + ' - ' + model + ' - ' + (lastResults.get(label) || 'configured');
  }).join('\n');
}

async function generateAttempt({ message, history = [], storeContext, systemPrompt, fetchImpl = fetch, lenient = false, maxTokens = 1200 }, {provider, model, key}) {
  history = history.slice(-30);
  // Weak models follow what they read last, and the store data is long: restate the format at the end.
  const system = `${systemPrompt || SYSTEM_PROMPT}${JSON.stringify(storeContext)}${systemPrompt ? '\n\nOUTPUT FORMAT: exactly one JSON object and nothing else, for example {"action":"reply","reply":"..."}' : ''}`;
  const timeout = AbortSignal.timeout(35000);
  let response;
  let reply;

  if (provider === 'modelflare') {
    response = await fetchImpl('https://modelflare.dev/v1/chat/completions', {
      method: 'POST', signal: timeout, redirect: 'error',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, max_completion_tokens: maxTokens,
        messages: [{role: 'system', content: system}, ...history, {role: 'user', content: message}],
        ...(systemPrompt ? { response_format: { type: 'json_object' } } : {}) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw providerError(response, data, 'ModelFlare');
    if (data.choices?.[0]?.finish_reason === 'length') throw new BotError('AI_TRUNCATED', 'Reply cut short. Send /retry.');
    reply = data.choices?.[0]?.message?.content;
  } else if (provider === 'claude') {
    response = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: timeout,
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [...history, { role: 'user', content: message }] }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw providerError(response, data, 'Claude');
    if (data.stop_reason === 'max_tokens') throw new BotError('AI_TRUNCATED', 'The AI reply was incomplete. Send /retry.');
    reply = data.content?.filter(part => part.type === 'text').map(part => part.text).join('\n');
  } else {
    response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal: timeout,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [...history, { role: 'user', content: message }].map(item => ({ role: item.role === 'assistant' ? 'model' : 'user', parts: [{ text: typeof item.content === 'string' ? item.content : item.content.map(part => part.text || '').join('') }] })),
        generationConfig: { maxOutputTokens: 2200, ...(['gemini-4-hydrogen', 'gemini-3.8-flash'].includes(model) ? { thinkingConfig: { thinkingLevel: 'low' } } : {}), ...(model === 'gemini-3.1-flash-lite' ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {}), temperature: 0.2, ...(systemPrompt ? { responseMimeType: 'application/json' } : {}) },
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw providerError(response, data, 'Gemini');
    if (data.candidates?.[0]?.finishReason === 'MAX_TOKENS') throw new BotError('AI_TRUNCATED', 'The AI reply was incomplete. Send /retry.');
    reply = data.candidates?.[0]?.content?.parts?.filter(part => !part.thought).map(part => part.text || '').join('\n');
  }
  const cleaned = String(reply || '').trim();
  if (!cleaned) throw new BotError('AI_EMPTY', 'The AI returned no reply. Your details are kept. Send /retry.');
  if (systemPrompt) {
    // Small models wrap JSON in prose or fences, or rename keys. Repair that
    // here so only genuinely unusable output costs a retry.
    const action = parseAction(cleaned);
    if (action && KNOWN_ACTIONS.has(action.action)) return JSON.stringify(action);
    // Some models (DeepSeek on ModelFlare) ignore JSON mode and still write a good
    // answer. After one JSON retry, use that answer instead of failing over.
    const plain = lenient && plainReply(cleaned);
    if (plain) return JSON.stringify({ action: 'reply', reply: plain });
    throw new BotError('AI_JSON', 'The AI response was incomplete. Send /retry.');
  }
  return cleaned;
}


function providerError(response, data, provider) {
  const details = data.error?.details || [];
  const daily = details.some(d => d.violations?.some(v => /PerDay|daily/i.test(v.quotaId || '')));
  const retrySeconds = Number.parseFloat(details.find(d => d['@type']?.endsWith('RetryInfo'))?.retryDelay || response.headers?.get('retry-after') || '2');
  if (response.status === 429 && (daily || retrySeconds > 120)) return new BotError('AI_DAILY_QUOTA', `${provider}'s quota is used up. Enable quota/billing, choose an available model, or wait for its reset. Your details are kept; then send /retry.`, retrySeconds);
  if (response.status === 429) return new BotError('AI_RATE_LIMIT', `${provider} is busy. Wait a moment, then send /retry.`, retrySeconds);
  if (response.status === 403 && /no access to model/i.test(data.error?.message || '')) return new BotError('AI_ACCESS', provider + ' does not allow this model.');
  if ([401, 403].includes(response.status)) return new BotError('AI_AUTH', `${provider} rejected the API key or access. Check the AI key on the bot service, then send /retry.`);
  if (response.status === 404) return new BotError('AI_MODEL', `${provider} could not find AI_MODEL. Check the model name, then send /retry.`);
  if (response.status >= 500) return new BotError('AI_UNAVAILABLE', `${provider} is temporarily unavailable. Send /retry.`);
  return new BotError('AI_REQUEST', `${provider} could not accept the request (${response.status}). Check the model configuration, then send /retry.`);
}

export async function generateReply(args) {
  const env = args.env || process.env;
  const configured = routes(env);
  if (!configured.length) throw new BotError('AI_CONFIG', 'No AI configured.');
  const failures = [];
  // Prefer a healthy route over one that failed. No local lockout or cached errors.
  const states = env === process.env ? lastResults : new Map();
  const failed = route => states.has(route.label) && states.get(route.label) !== 'OK';
  configured.sort((a, b) => Number(failed(a)) - Number(failed(b)));
  for (const route of configured) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const input = attempt && args.systemPrompt ? {
          ...args, lenient: true, systemPrompt: 'Respond with exactly one JSON action. No commentary or code fences.\n' + args.systemPrompt
        } : args;
        const reply = await generateAttempt(input, route);
        states.set(route.label, 'OK');
        return reply;
      } catch (error) {
        const code = error.name === 'TimeoutError' ? 'TIMEOUT' : error.code || 'CONNECTION';
        states.set(route.label, code);
        console.warn('[AI]', route.label, code, code === 'CONNECTION' ? describeError(error) : '');
        if (!attempt && (['AI_JSON', 'AI_EMPTY', 'AI_TRUNCATED'].includes(code)
            || (configured.length === 1 && code === 'AI_UNAVAILABLE'))) continue;
        failures.push({ label: route.label, error, code });
        break;
      }
    }
  }
  if (failures.length === 1) throw failures[0].error;
  const reasons = new Set(failures.map(f => ({
    AI_ACCESS: 'model access denied', AI_AUTH: 'access denied', AI_DAILY_QUOTA: 'daily quota used',
    AI_RATE_LIMIT: 'provider limit', AI_JSON: 'invalid reply', AI_TRUNCATED: 'short reply',
    AI_EMPTY: 'empty reply', TIMEOUT: 'timeout'
  })[f.code] || 'service unavailable'));
  throw new BotError('AI_FAILED', 'No provider answered (' + [...reasons].join(', ') + '). Details saved. Use /ai for status.');
}
