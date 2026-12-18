import * as cheerio from 'cheerio';

/** Convert HTML to readable plain text, keeping line breaks, bullets and (optionally) link targets. */
export function htmlToText(html: string, options: { keepLinks?: boolean } = {}): string {
  const $ = cheerio.load(html);
  $('script, style, noscript, svg, nav, header, footer, form, iframe').remove();
  if (options.keepLinks) {
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href')!.replace(/^mailto:/, '');
      const text = $(el).text();
      if (/^(https?:|[^\s:]+@)/.test(href) && !text.includes(href) && !href.includes(text.trim())) $(el).text(`${text} (${href})`);
    });
  }
  $('br').replaceWith('\n');
  $('li').prepend('- ');
  $('p, div, li, tr, section, article, h1, h2, h3, h4, h5, h6').append('\n');
  $('td, th').append(' ');
  return $('body')
    .text()
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface Posting {
  title?: string;
  company?: string;
  location?: string;
  closes?: string;
  description: string;
}

/** Find schema.org JobPosting data, which many job sites embed for search engines. */
export function extractJobPosting(html: string): Posting | undefined {
  const $ = cheerio.load(html);
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    let data: unknown;
    try {
      data = JSON.parse($(el).text());
    } catch {
      continue;
    }
    const posting = findPosting(data);
    if (!posting) continue;
    // Some sites escape the HTML in the description once more; parsing it as text undoes that.
    const raw = String(posting.description ?? '');
    const description = htmlToText(/&lt;\w/.test(raw) ? cheerio.load(raw).text() : raw);
    if (!description) continue;

    const result: Posting = { description };
    const place = [posting.jobLocation].flat()[0]?.address;
    const location = typeof place === 'string' ? place : (place?.addressLocality ?? place?.addressRegion);
    const company = posting.hiringOrganization?.name ?? posting.hiringOrganization;
    if (typeof posting.title === 'string') result.title = posting.title;
    if (typeof company === 'string') result.company = company;
    if (typeof location === 'string') result.location = location;
    const closes = String(posting.validThrough ?? '').match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    if (closes) result.closes = closes;
    return result;
  }
  return undefined;
}

function findPosting(node: any): any {
  if (!node || typeof node !== 'object') return undefined;
  if ([node['@type']].flat().includes('JobPosting')) return node;
  for (const child of Array.isArray(node) ? node : [node['@graph'], node.mainEntity]) {
    const found = findPosting(child);
    if (found) return found;
  }
  return undefined;
}
