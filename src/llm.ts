import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { createInterface } from 'node:readline';
import { ApiError, GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { UserError } from './config.js';
import { say } from './log.js';

const MAX_ATTEMPTS = 4;
const OLLAMA_ATTEMPTS = 2;

const env = (name: string) => process.env[name]?.trim() || undefined;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Gemini can't help right now, but a backup model could. */
class GeminiUnavailable extends UserError {}

let client: GoogleGenAI | undefined;
let useOllama = false;

const geminiReady = () => Boolean(env('GEMINI_API_KEY') && env('GEMINI_MODEL'));

export function checkModelConfig(): void {
  if (geminiReady() || env('OLLAMA_MODEL')) return;
  throw new UserError(
    'No AI model is set up. Add GEMINI_API_KEY and GEMINI_MODEL to .env (keys: https://aistudio.google.com/apikey), or OLLAMA_MODEL to use Ollama.',
  );
}

/** The model that answers at the moment, for the report. */
export const currentModel = () =>
  useOllama || !geminiReady() ? `Ollama (${env('OLLAMA_MODEL')})` : `Gemini (${env('GEMINI_MODEL')})`;

/**
 * Ask for JSON matching the schema. Gemini goes first. If it stays unavailable and OLLAMA_MODEL is set,
 * Ollama answers this and all later requests of the run, so each job doesn't wait for Gemini again.
 */
export async function generateJson<T extends z.ZodType>(schema: T, prompt: string): Promise<z.infer<T>> {
  checkModelConfig();
  if (!useOllama && geminiReady()) {
    try {
      return await askGemini(schema, prompt);
    } catch (error) {
      if (!(error instanceof GeminiUnavailable) || !env('OLLAMA_MODEL')) throw error;
      useOllama = true;
      say(`  ${error.message}`);
      say(`  Switching to ${currentModel()} on this computer. This can take several minutes per job.`);
    }
  }
  return askOllama(schema, prompt);
}

const isBadReply = (error: unknown) => error instanceof SyntaxError || error instanceof z.ZodError;

async function askGemini<T extends z.ZodType>(schema: T, prompt: string): Promise<z.infer<T>> {
  client ??= new GoogleGenAI({ apiKey: env('GEMINI_API_KEY')!, httpOptions: { timeout: 120_000 } });
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await client.models.generateContent({
        model: env('GEMINI_MODEL')!,
        contents: prompt,
        config: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseJsonSchema: z.toJSONSchema(schema),
        },
      });
      return schema.parse(JSON.parse(response.text ?? ''));
    } catch (error) {
      // A wrong key or model name is a setup mistake: report it instead of hiding it behind the backup.
      if (error instanceof ApiError && error.status !== 429 && error.status < 500) throw error;
      const badReply = isBadReply(error);
      if (attempt < MAX_ATTEMPTS) {
        await sleep(badReply ? 500 : 4000 * 2 ** (attempt - 1));
        continue;
      }
      if (badReply) throw new GeminiUnavailable('Gemini kept returning a reply in the wrong format.');
      if (error instanceof ApiError && error.status === 429) {
        throw new GeminiUnavailable('Gemini rate limit or quota reached. Try again later.');
      }
      throw new GeminiUnavailable('Gemini is overloaded or cannot be reached. Try again later.');
    }
  }
}

async function askOllama<T extends z.ZodType>(schema: T, prompt: string): Promise<z.infer<T>> {
  for (let attempt = 1; ; attempt++) {
    const reply = await ollamaChat(prompt, z.toJSONSchema(schema));
    try {
      return schema.parse(JSON.parse(reply));
    } catch (error) {
      if (!isBadReply(error)) throw error;
      if (attempt >= OLLAMA_ATTEMPTS) throw new UserError('Ollama kept returning a reply in the wrong format.');
    }
  }
}

async function ollamaChat(prompt: string, format: unknown): Promise<string> {
  const model = env('OLLAMA_MODEL')!;
  const url = env('OLLAMA_URL') ?? 'http://127.0.0.1:11434';
  const body = JSON.stringify({
    model,
    messages: [{ role: 'user', content: prompt }],
    format,
    think: false,
    stream: true,
    // Ollama silently cuts prompts that don't fit, so leave room for resume, job and reply.
    options: { temperature: 0.2, num_ctx: Math.max(8192, Math.ceil(prompt.length / 3) + 4096) },
  });

  let response: IncomingMessage;
  try {
    response = await post(new URL('/api/chat', url), body);
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (code === 'ECONNREFUSED') {
      throw new UserError(`Ollama is not running at ${url}. Start the Ollama app and run again.`);
    }
    throw new UserError(`The connection to Ollama failed: ${message || code}`);
  }
  response.setEncoding('utf8');
  if (response.statusCode === 404) {
    response.resume();
    throw new UserError(`Ollama does not have "${model}". Run: ollama pull ${model}`);
  }

  // One JSON object per line.
  let text = '';
  for await (const line of createInterface({ input: response })) {
    if (!line.trim()) continue;
    const part = JSON.parse(line) as { message?: { content?: string }; error?: string };
    if (part.error) throw new UserError(`Ollama failed: ${part.error}`);
    text += part.message?.content ?? '';
  }
  return text;
}

/** Plain http instead of fetch, which gives up when a slow computer needs over 5 minutes to start replying. */
function post(url: URL, body: string): Promise<IncomingMessage> {
  const send = url.protocol === 'https:' ? https.request : http.request;
  return new Promise((resolve, reject) => {
    const request = send(url, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, resolve);
    request.on('error', reject);
    request.end(body);
  });
}
