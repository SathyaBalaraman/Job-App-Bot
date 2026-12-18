import { ApiError, GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { requireEnv, UserError } from './config.js';

const MAX_ATTEMPTS = 4;
let client: GoogleGenAI | undefined;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function checkGeminiConfig(): void {
  requireEnv('GEMINI_API_KEY', 'Create one at https://aistudio.google.com/apikey');
  requireEnv('GEMINI_MODEL', 'Set it to a Gemini model name.');
}

/** Ask Gemini for JSON matching the schema. Retries temporary failures and malformed replies. */
export async function generateJson<T extends z.ZodType>(schema: T, prompt: string): Promise<z.infer<T>> {
  checkGeminiConfig();
  client ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

  for (let attempt = 1; ; attempt++) {
    try {
      const response = await client.models.generateContent({
        model: process.env.GEMINI_MODEL!,
        contents: prompt,
        config: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseJsonSchema: z.toJSONSchema(schema),
        },
      });
      return schema.parse(JSON.parse(response.text ?? ''));
    } catch (error) {
      const badReply = error instanceof SyntaxError || error instanceof z.ZodError;
      const temporary = error instanceof ApiError && (error.status === 429 || error.status >= 500);
      if ((badReply || temporary) && attempt < MAX_ATTEMPTS) {
        await sleep(badReply ? 500 : 4000 * 2 ** (attempt - 1));
        continue;
      }
      if (badReply) throw new Error('Gemini kept returning a reply in the wrong format.');
      if (error instanceof ApiError && error.status === 429) {
        throw new UserError('Gemini rate limit or quota reached. Try again later.');
      }
      throw error;
    }
  }
}
