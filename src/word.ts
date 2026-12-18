import { AlignmentType, BorderStyle, Document, HeadingLevel, Packer, Paragraph, TabStopType, TextRun } from 'docx';
import type { Documents } from './tailor.js';

const MARGIN = 1000;
const PAGE = { width: 11906, height: 16838 }; // A4
const ACCENT = '1F3A5F';

const heading = (text: string) =>
  new Paragraph({
    heading: HeadingLevel.HEADING_2,
    keepNext: true,
    spacing: { before: 220, after: 80 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '999999', space: 2 } },
    children: [new TextRun({ text, bold: true, size: 24, color: ACCENT })],
  });
const para = (text: string, after = 80, bold = false) =>
  new Paragraph({ spacing: { after }, children: [new TextRun({ text, bold })] });
const bullet = (text: string) => new Paragraph({ text, bullet: { level: 0 }, spacing: { after: 40 } });

const skillLine = ({ group, items }: Documents['skills'][number]) =>
  new Paragraph({
    spacing: { after: 40 },
    children: [new TextRun({ text: group ? `${group}: ` : '', bold: true }), new TextRun(items.join(', '))],
  });

function letterhead(docs: Documents): Paragraph[] {
  return [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: docs.name, bold: true, size: 36, color: ACCENT })],
    }),
    ...(docs.headline
      ? [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 40 }, children: [new TextRun(docs.headline)] })]
      : []),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 160 },
      children: [new TextRun({ text: docs.contact.join('  |  '), size: 19 })],
    }),
  ];
}

function entries(title: string, items: Documents['experience']): Paragraph[] {
  if (!items.length) return [];
  return [
    heading(title),
    ...items.flatMap((item) => [
      new Paragraph({
        keepNext: item.bullets.length > 0 || Boolean(item.organization),
        spacing: { before: 100, after: 40 },
        tabStops: [{ type: TabStopType.RIGHT, position: PAGE.width - 2 * MARGIN }],
        children: [
          new TextRun({ text: item.organization || item.heading, bold: true }),
          new TextRun(item.dates ? `\t${item.dates}` : ''),
        ],
      }),
      // Titles get their own line because one job can have several, each with its own dates.
      ...(item.organization && item.heading
        ? [
            new Paragraph({
              keepNext: item.bullets.length > 0,
              spacing: { after: 40 },
              children: [new TextRun({ text: item.heading, italics: true })],
            }),
          ]
        : []),
      ...item.bullets.map(bullet),
    ]),
  ];
}

const toBuffer = (children: Paragraph[]) =>
  Packer.toBuffer(
    new Document({
      styles: { default: { document: { run: { font: 'Calibri', size: 21 } } } },
      sections: [
        {
          properties: { page: { size: PAGE, margin: { top: 800, bottom: 800, left: MARGIN, right: MARGIN } } },
          children,
        },
      ],
    }),
  );

export function resumeDocx(docs: Documents): Promise<Buffer> {
  return toBuffer([
    ...letterhead(docs),
    heading('Summary'),
    para(docs.summary),
    ...(docs.skills.length ? [heading('Skills'), ...docs.skills.map(skillLine)] : []),
    ...entries('Experience', docs.experience),
    ...entries('Projects', docs.projects),
    ...entries('Education', docs.education),
    ...(docs.other.length ? [heading('Additional'), ...docs.other.map(bullet)] : []),
  ]);
}

export function coverLetterDocx(docs: Documents, title: string, company: string, date: Date): Promise<Buffer> {
  const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return toBuffer([
    ...letterhead(docs),
    para(day, 200),
    ...(title ? [para(`Application for ${title}`, 200, true)] : []),
    para(company ? `Dear ${company} hiring team,` : 'Dear hiring team,', 160),
    ...docs.coverLetter.map((p) => para(p, 160)),
    para('Kind regards,', 40),
    para(docs.name),
  ]);
}
