import type { CommandProvider } from './types.ts';

const format = {
  type: 'object',
  properties: { command: { type: 'string', maxLength: 12000 } },
  required: ['command'],
  additionalProperties: false,
};

const instructions = [
  'Translate exactly one AgentPilot office request in English or Bengali into a command from this grammar.',
  'Preserve the exact names, titles, dates and requests. An empty command means unsupported, incomplete or multiple requests.',
  'Do not invent an employee or department. Do not convert a general question into a mutation.',
  'Grammar: create company NAME | create department NAME | create agent NAME in DEPARTMENT',
  'assign TITLE to NAME [in DEPARTMENT] | assign existing TITLE to NAME [in DEPARTMENT]',
  'ask NAME [in DEPARTMENT] to REQUEST (the agent does written work with AI)',
  'update TITLE prompt to TEXT | reassign TITLE to NAME [in DEPARTMENT]',
  'schedule TITLE manual | schedule TITLE once YYYY-MM-DDTHH:mm | schedule TITLE daily HH:mm-HH:mm',
  'schedule TITLE weekends HH:mm-HH:mm | schedule TITLE weekdays DAY,DAY HH:mm-HH:mm | schedule TITLE continuous every SECONDS',
  'status [NAME_OR_TITLE] | add ₹AMOUNT DESCRIPTION expense to Office Cash Book [for NAME in DEPARTMENT]',
  'draft reply for email SOURCE_ID [to NAME in DEPARTMENT]',
  `Return only JSON fitting this schema: ${JSON.stringify(format)}`,
].join('\n');

/** Configuration for explicitly requested command translation on a local Ollama server. */
export interface OllamaOptions {
  url: string;
  model: string;
  timeoutMs?: number;
  fetcher?: typeof fetch;
}

async function readProviderResponse(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('The configured Ollama model did not respond.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 128 * 1024) throw new Error('Provider response exceeded its size limit.');
      buffer += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(buffer + decoder.decode());
  } finally {
    await reader.cancel();
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid provider response.');
  return value as Record<string, unknown>;
}

/** Create a loopback-only Ollama provider with no model tools or direct access to office records. */
export function createOllamaCommandProvider({ url, model, timeoutMs = 20_000, fetcher = fetch }: OllamaOptions): CommandProvider {
  const base = new URL(url);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || !['http:', 'https:'].includes(base.protocol)
    || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new Error('Ollama must use a loopback origin such as http://127.0.0.1:11434.');
  }
  if (!model.trim() || /[-:]cloud$/iu.test(model.trim())) throw new Error('Configure an installed local Ollama model.');
  const endpoint = new URL('api/chat', base);
  return {
    async translate(request) {
      const response = await fetcher(endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({ model: model.trim(), stream: false, format, options: { temperature: 0, num_predict: 1000 },
          messages: [{ role: 'system', content: instructions }, { role: 'user', content: request }] }),
      });
      const data = object(await readProviderResponse(response));
      const content = object(data.message).content;
      if (typeof content !== 'string') throw new Error('The provider returned an invalid message.');
      const answer = object(JSON.parse(content));
      if (typeof answer.command !== 'string' || Object.keys(answer).length !== 1 || answer.command.length > format.properties.command.maxLength) {
        throw new Error('The provider returned an invalid command.');
      }
      return answer.command.trim() || null;
    },
  };
}
