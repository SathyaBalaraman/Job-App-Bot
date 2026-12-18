import fs from 'node:fs/promises';
import mammoth from 'mammoth';
import { RESUME_PATH, UserError } from './config.js';
import { htmlToText } from './html.js';

export async function loadResume(file = RESUME_PATH): Promise<string> {
  let buffer: Buffer;
  try {
    buffer = await fs.readFile(file);
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'was not found' : 'could not be opened';
    throw new UserError(`Your resume ${reason}. Save it as ${file} in the project folder (a .docx Word file).`);
  }
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer })).value;
  } catch {
    throw new UserError(`${file} is not a valid .docx file. In Word, use Save As and pick "Word Document (.docx)".`);
  }
  // Tabs separate labels from values and titles from dates, so keep them visible.
  const text = htmlToText(html.replace(/\t+/g, ' | '), { keepLinks: true });
  if (text.length < 100) {
    throw new UserError(`Almost no text could be read from ${file}. It may be an image or use text boxes.`);
  }
  if (!/\S+@\S+\.\S+/.test(text)) {
    console.warn(
      `Warning: no email address found in ${file}. Word headers and footers are not read, so move your contact details into the main page.`,
    );
  }
  return text;
}
