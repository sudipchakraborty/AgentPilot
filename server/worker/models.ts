import Anthropic from '@anthropic-ai/sdk';

/** One saved piece of agent work. Outputs of consecutive steps form the deliverable. */
export interface WorkStep { status: 'continue' | 'done' | 'blocked'; output: string; note: string }
export interface WorkRequest { system: string; messages: { role: 'user' | 'assistant'; content: string }[] }

/** A text model that performs one step. It has no tools and no access to office records. */
export interface WorkModel {
  label: string;
  step(request: WorkRequest, signal: AbortSignal): Promise<WorkStep>;
}

/** A setup problem a person must fix. Retrying the same request cannot resolve it. */
export class WorkModelSetupError extends Error {}

const schema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['continue', 'done', 'blocked'] },
    output: { type: 'string' },
    note: { type: 'string' },
  },
  required: ['status', 'output', 'note'],
  additionalProperties: false,
};
const outputLimit = 200_000;

/** Validate model text strictly before any of it is stored. */
export function parseStep(text: string): WorkStep {
  const value = JSON.parse(text) as Partial<WorkStep> | null;
  if (!value || typeof value !== 'object' || !['continue', 'done', 'blocked'].includes(String(value.status))
    || typeof value.output !== 'string' || typeof value.note !== 'string' || value.output.length > outputLimit) {
    throw new Error('The model returned an invalid work step.');
  }
  return { status: value.status!, output: value.output.replaceAll('\0', ''), note: value.note.replaceAll('\0', '').slice(0, 2000) };
}

/** Use a model installed on this computer. Task text stays on the machine. */
export function ollamaWorkModel({ url, model, fetcher = fetch }: { url: string; model: string; fetcher?: typeof fetch }): WorkModel {
  const base = new URL(url);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || !['http:', 'https:'].includes(base.protocol) || base.username || base.pathname !== '/') {
    throw new Error('Ollama must use a loopback origin such as http://127.0.0.1:11434.');
  }
  if (!model.trim() || /[-:]cloud$/iu.test(model.trim())) throw new Error('Configure an installed local Ollama model.');
  return {
    label: `Ollama · ${model.trim()}`,
    async step({ system, messages }, signal) {
      const response = await fetcher(new URL('api/chat', base), {
        method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal,
        body: JSON.stringify({ model: model.trim(), stream: true, format: schema, options: { num_ctx: 16_384, num_predict: 6000 },
          messages: [{ role: 'system', content: system }, ...messages] }),
      });
      if (response.status === 404) throw new WorkModelSetupError('The configured Ollama model is not installed.');
      if (!response.ok || !response.body) throw new Error('Ollama did not respond.');
      // Streaming avoids the client's header timeout during long local generations.
      const decoder = new TextDecoder();
      let pending = '';
      let content = '';
      let complete = false;
      const read = (line: string) => {
        if (!line.trim()) return;
        const chunk = JSON.parse(line) as { message?: { content?: string }; done?: boolean; done_reason?: string; error?: string };
        if (chunk.error) throw new Error('Ollama stopped with an error.');
        content += chunk.message?.content ?? '';
        if (content.length > outputLimit * 2) throw new Error('The model response exceeded its size limit.');
        if (chunk.done) {
          if (chunk.done_reason === 'length') throw new Error('The model response was cut off.');
          complete = true;
        }
      };
      for await (const bytes of response.body) {
        const lines = (pending + decoder.decode(bytes, { stream: true })).split('\n');
        pending = lines.pop()!;
        lines.forEach(read);
      }
      read(pending + decoder.decode());
      if (!complete) throw new Error('The model response ended early.');
      return parseStep(content);
    },
  };
}

/** Use the Claude API. Task text is sent to Anthropic, so configuration must select it explicitly. */
export function claudeWorkModel(model: string, client = new Anthropic()): WorkModel {
  return {
    label: `Claude · ${model}`,
    async step({ system, messages }, signal) {
      try {
        const reply = await client.beta.messages.stream({
          model, max_tokens: 64_000, system, messages, cache_control: { type: 'ephemeral' },
          output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
          betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        }, { signal }).finalMessage();
        if (reply.stop_reason === 'refusal') return { status: 'blocked', output: '', note: 'The model declined this request. Revise the task instructions.' };
        if (reply.stop_reason !== 'end_turn') throw new Error('The model response was incomplete.');
        return parseStep(reply.content.map(block => block.type === 'text' ? block.text : '').join(''));
      } catch (error) {
        if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
          throw new WorkModelSetupError('Claude rejected the configured credentials.');
        }
        if (error instanceof Anthropic.NotFoundError) throw new WorkModelSetupError('The configured Claude model is unavailable.');
        if (error instanceof Anthropic.BadRequestError) throw new WorkModelSetupError('Claude rejected the request. Check the model name, account billing and task size.');
        if (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError)) {
          throw new WorkModelSetupError('Claude credentials are missing or the request could not be prepared.');
        }
        throw error;
      }
    },
  };
}

/** Select the agents' model from the environment. A Claude key alone never enables sending data out. */
export function configuredWorkModel(env: NodeJS.ProcessEnv): WorkModel | undefined {
  const provider = env.AGENTPILOT_AI_PROVIDER || (env.AGENTPILOT_OLLAMA_MODEL ? 'ollama' : '');
  try {
    if (provider === 'claude') return claudeWorkModel(env.AGENTPILOT_CLAUDE_MODEL || 'claude-opus-5-6');
    if (provider === 'ollama') return ollamaWorkModel({ url: env.AGENTPILOT_OLLAMA_URL || 'http://127.0.0.1:11434', model: env.AGENTPILOT_OLLAMA_MODEL ?? '' });
    if (provider) console.error('AGENTPILOT_AI_PROVIDER must be ollama or claude. Agent AI work is disabled.');
  } catch (error) {
    console.error('Agent AI work is disabled.', error instanceof Error ? error.message : 'Check the provider settings.');
  }
}
