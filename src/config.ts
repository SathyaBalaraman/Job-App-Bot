import * as dotenv from 'dotenv';

dotenv.config({ quiet: true });

export const DEFAULT_MIN_SCORE = 60;
export const DEFAULT_LIMIT = 5;
export const OUTPUT_DIR = process.env.OUTPUT_DIR || 'output';
export const RESUME_PATH = process.env.RESUME_PATH || 'resume.docx';

/** An error whose message is enough for the user to fix the problem. */
export class UserError extends Error {}

export function requireEnv(name: string, hint: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new UserError(`${name} is missing from .env. ${hint}`);
  return value;
}
