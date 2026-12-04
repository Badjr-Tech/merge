// Builds PDF and DOCX versions of a project's merged narrative.
const PDFDocument = require('pdfkit');
const { formatNumberAnswer } = require('./numbers.cjs');

// pdfkit reaches its standard-font metrics through `#standard-fonts/*` subpath imports, which
// Vercel's file tracer cannot follow, so they were left out of the deployed bundle and every
// PDF failed with MODULE_NOT_FOUND. Requiring them by their public path puts them back in the
// trace. Nothing uses these bindings; the requires are the point.
require('pdfkit/standard-fonts/Courier');
require('pdfkit/standard-fonts/CourierBold');
require('pdfkit/standard-fonts/CourierBoldOblique');
require('pdfkit/standard-fonts/CourierOblique');
require('pdfkit/standard-fonts/Helvetica');
require('pdfkit/standard-fonts/HelveticaBold');
require('pdfkit/standard-fonts/HelveticaBoldOblique');
require('pdfkit/standard-fonts/HelveticaOblique');
require('pdfkit/standard-fonts/Symbol');
require('pdfkit/standard-fonts/TimesBold');
require('pdfkit/standard-fonts/TimesBoldItalic');
require('pdfkit/standard-fonts/TimesItalic');
require('pdfkit/standard-fonts/TimesRoman');
require('pdfkit/standard-fonts/ZapfDingbats');
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Footer, Header, ImageRun, PageBreak, PageNumber } = require('docx');

// Word needs to be told how big a picture is, so the logo has to be measured before it can be
// placed. Only the two formats both documents can actually carry: pdfkit cannot draw a WebP or
// an SVG either, so an unmeasurable logo is left off rather than guessed at.
function imageSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { type: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i += 1; continue; }
      const marker = buf[i + 1];
      // The frame headers carry the dimensions; everything else is skipped by its own length.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: 'jpg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

// The logo as Word wants it: capped at 170x54 points, the same box the PDF cover uses, scaled
// to whichever side hits the cap first so it is never stretched.
function logoRun(logo) {
  const size = imageSize(logo);
  if (!size || !size.width || !size.height) {
    if (logo) console.error('Could not measure the workspace logo, so it was left off the Word export.');
    return null;
  }
  const scale = Math.min(170 / size.width, 54 / size.height, 1);
  return new ImageRun({ data: logo, type: size.type, transformation: { width: Math.round(size.width * scale), height: Math.round(size.height * scale) } });
}

function sections(project) {
  if (project.narrativeText) {
    // Edited narrative: split on numbered headings "1. Question" produced by merge, else fall back to one block
    const parts = project.narrativeText.split(/\n(?=\d+\.\s|## )/).map(t => t.trim()).filter(Boolean);
    return parts.map((block, i) => {
      const h = block.match(/^##\s+(.+)$/m);
      if (h && block.trim().split('\n').length === 1) return { heading: h[1].trim() };
      const m = block.match(/^(\d+)\.\s+([^\n]+)\n+([\s\S]*)$/);
      if (m) return { n: parseInt(m[1], 10), question: m[2].trim(), answer: m[3].trim() || '[No answer provided]' };
      return { n: i + 1, question: '', answer: block };
    });
  }
  const out = [];
  let section = null;
  (project.questions || []).forEach((q, i) => {
    if ((q.section || null) !== section) { section = q.section || null; if (section) out.push({ heading: section }); }
    out.push({
      n: i + 1,
      question: String(q.text == null ? '' : q.text),
      answer: q.type === 'upload'
        ? (q.file ? `[Attachment: ${q.file.filename}]` : '[Attachment not uploaded yet]')
        : q.type === 'number'
          ? (formatNumberAnswer(q.answer, q.numberUnit) || '[No answer provided]')
          : (String(q.answer == null ? '' : q.answer).trim() || '[No answer provided]'),
    });
  });
  return out;
}

// Merge's own colors, used until a workspace sets its own on the Organization page.
const DEFAULT_PRIMARY = '#0b2d65';
const DEFAULT_ACCENT = '#7fab61';
const HEADING = '#476c2e';

function brandOf(company) {
  const b = (company && company.brand) || {};
  const hex = (v, fallback) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim() : fallback);
  const primary = hex(b.primary, DEFAULT_PRIMARY);
  const accent = hex(b.accent, DEFAULT_ACCENT);
  // Section headings followed the accent before branding existed; keep that relationship
  // rather than leaving them on a green that clashes with a chosen palette.
  return { primary, accent, heading: b.accent ? accent : HEADING };
}

function meta(project, company) {
  const parts = [];
  if (company && company.name) parts.push(company.name);
  if (project.deadlineDate) parts.push(`Due ${new Date(project.deadlineDate).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`);
  parts.push(`Exported ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`);
  return parts.join('  ·  ');
}

// `logo` is the raw bytes of the workspace logo, or null. A PNG, JPEG or nothing: pdfkit
// cannot place an SVG, so one is skipped rather than failing the export.
function buildPdf(project, company, logo) {
  // An RFP response is read and scored by a committee, so it gets a cover page, a contents
  // page and numbered sections. A grant keeps the plain document a program officer expects.
  if (project.kind === 'rfp') return buildRfpPdf(project, company, logo);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ bufferPages: true, size: 'LETTER', margins: { top: 72, bottom: 72, left: 72, right: 72 }, info: { Title: project.name, Author: company ? company.name : 'Merge' } });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const brand = brandOf(company);

    if (logo) {
      // A broken or unsupported image must not cost someone their document.
      try { doc.image(logo, 72, 60, { fit: [160, 48], align: 'left' }); doc.moveDown(3); }
      catch (e) { console.error('Could not place the workspace logo on the export:', e.message); }
    }
    doc.font('Helvetica-Bold').fontSize(20).fillColor(brand.primary).text(project.name);
    doc.moveDown(0.3);
    doc.font('Helvetica').fontSize(10).fillColor('#6b6b6e').text(meta(project, company));
    if (project.description) { doc.moveDown(0.8); doc.font('Helvetica-Oblique').fontSize(11).fillColor('#3b3b3d').text(project.description); }
    doc.moveDown(0.5);
    doc.moveTo(72, doc.y).lineTo(540, doc.y).strokeColor(brand.accent).lineWidth(1.5).stroke();
    doc.moveDown(1);

    sections(project).forEach(s => {
      if (doc.y > 660) doc.addPage();
      if (s.heading) { doc.font('Helvetica-Bold').fontSize(14).fillColor(brand.heading).text(s.heading); doc.moveDown(0.6); return; }
      if (s.question) { doc.font('Helvetica-Bold').fontSize(12).fillColor(brand.primary).text(`${s.n}. ${s.question}`); doc.moveDown(0.3); }
      doc.font('Helvetica').fontSize(11).fillColor('#3b3b3d').text(s.answer, { lineGap: 3 });
      doc.moveDown(1);
    });

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // let the footer sit inside the margin without spawning a page
      doc.font('Helvetica').fontSize(9).fillColor('#9a9a9e').text(`${project.name}  ·  Page ${i - range.start + 1} of ${range.count}`, 72, 740, { width: 468, align: 'center' });
    }
    doc.end();
  });
}

async function buildDocx(project, company, logo) {
  if (project.kind === 'rfp') return buildRfpDocx(project, company, logo);
  // The Organization page promises the logo on exported proposals, and until now only the PDF
  // kept that promise: Word quietly left it off.
  const mark = logoRun(logo);
  const children = [
    ...(mark ? [new Paragraph({ children: [mark], spacing: { after: 240 } })] : []),
    new Paragraph({ text: project.name, heading: HeadingLevel.TITLE }),
    new Paragraph({ children: [new TextRun({ text: meta(project, company), color: '6B6B6E', size: 20 })], spacing: { after: 200 } }),
  ];
  if (project.description) children.push(new Paragraph({ children: [new TextRun({ text: project.description, italics: true })], spacing: { after: 300 } }));
  sections(project).forEach(s => {
    if (s.heading) { children.push(new Paragraph({ text: s.heading, heading: HeadingLevel.HEADING_1, spacing: { before: 400, after: 160 } })); return; }
    if (s.question) children.push(new Paragraph({ text: `${s.n}. ${s.question}`, heading: HeadingLevel.HEADING_2, spacing: { before: 300, after: 120 } }));
    s.answer.split(/\n{2,}/).forEach(par => {
      children.push(new Paragraph({ children: [new TextRun({ text: par.replace(/\n/g, ' ') })], spacing: { after: 160 }, alignment: AlignmentType.LEFT }));
    });
  });
  const brand = brandOf(company);
  const bare = (hex) => hex.replace('#', '').toUpperCase();
  const doc = new Document({
    creator: company ? company.name : 'Merge',
    title: project.name,
    styles: {
      default: { document: { run: { font: 'Calibri', size: 22 } } },
      paragraphStyles: [
        { id: 'Title', name: 'Title', basedOn: 'Normal', run: { size: 40, bold: true, color: bare(brand.primary), font: 'Calibri' }, paragraph: { spacing: { after: 120 } } },
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 30, bold: true, color: bare(brand.heading), font: 'Calibri' } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 26, bold: true, color: bare(brand.primary), font: 'Calibri' } },
      ],
    },
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}

// ---------------------------------------------------------------------------------------------
// RFP response format
//
// Grants are read by one program officer who wants the answers and nothing else. An RFP response
// is scored by a committee against a checklist, passed around, printed, and referred to by
// section number in their notes. So it needs a cover page with the facts they check first, a
// contents page, numbered sections, and a page number on every page.
// ---------------------------------------------------------------------------------------------

const longDate = (d) => new Date(d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
const PAGE = { left: 72, right: 540, width: 468 };

// Numbering: sections get 1, 2, 3 and the questions inside them 1.1, 1.2. A response with no
// sections at all reads better as a flat 1, 2, 3 than as 1.1, 1.2, 1.3.
function rfpOutline(project) {
  const items = sections(project);
  const hasHeadings = items.some(s => s.heading);
  let sec = 0;
  let sub = 0;
  return items.map(s => {
    if (s.heading) { sec += 1; sub = 0; return { ...s, label: String(sec) }; }
    if (!hasHeadings) { sub += 1; return { ...s, label: String(sub) }; }
    // An answer before the first heading still belongs somewhere, so it opens section 1.
    if (sec === 0) sec = 1;
    sub += 1;
    return { ...s, label: `${sec}.${sub}` };
  });
}

// Contents lines are one line each: a question long enough to wrap would push the page numbers
// out of alignment, so it is cut rather than wrapped.
const tocTitle = (t) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > 72 ? `${x.slice(0, 69)}...` : x; };

function rfpCover(doc, project, company, brand, logo) {
  if (logo) {
    // A broken or unsupported image must not cost someone their document.
    try { doc.image(logo, PAGE.left, 72, { fit: [170, 54] }); }
    catch (e) { console.error('Could not place the workspace logo on the export:', e.message); }
  }
  doc.font('Helvetica-Bold').fontSize(10).fillColor(brand.accent)
    .text('RESPONSE TO REQUEST FOR PROPOSAL', PAGE.left, 210, { width: PAGE.width, characterSpacing: 1.6 });
  doc.moveDown(0.9);
  doc.font('Helvetica-Bold').fontSize(28).fillColor(brand.primary).text(project.name, { width: PAGE.width, lineGap: 2 });
  doc.moveDown(0.5);
  doc.moveTo(PAGE.left, doc.y).lineTo(PAGE.left + 120, doc.y).strokeColor(brand.accent).lineWidth(3).stroke();
  if (project.description) {
    doc.moveDown(1.2);
    // Capped, because the block below sits at a fixed height on the page and a long description
    // would otherwise run straight through it.
    doc.font('Helvetica').fontSize(12).fillColor('#3b3b3d').text(project.description, { width: PAGE.width, height: 170, lineGap: 3, ellipsis: true });
  }
  // The three things a committee checks before reading a word of it. Dropping the bottom margin
  // first keeps the block on the cover: pdfkit would otherwise push the last line onto a page
  // of its own, which is how a one-page cover turns into two.
  doc.page.margins.bottom = 0;
  const facts = [['Submitted by', (company && company.name) || 'Merge']];
  if (project.deadlineDate) facts.push(['Response due', longDate(project.deadlineDate)]);
  facts.push(['Submitted', longDate(new Date())]);
  let y = 566;
  facts.forEach(([k, v]) => {
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#9a9a9e').text(k.toUpperCase(), PAGE.left, y, { width: PAGE.width, characterSpacing: 1.2 });
    doc.font('Helvetica').fontSize(12).fillColor(brand.primary).text(v, PAGE.left, y + 14, { width: PAGE.width });
    y += 46;
  });
}

function rfpContents(doc, entries, brand) {
  doc.font('Helvetica-Bold').fontSize(17).fillColor(brand.primary).text('Contents', PAGE.left, 110, { width: PAGE.width });
  doc.moveTo(PAGE.left, 140).lineTo(PAGE.right, 140).strokeColor(brand.accent).lineWidth(1.5).stroke();
  let y = 164;
  entries.forEach(e => {
    // A contents page that spills onto a second page is worse than one that stops.
    if (y > 690) return;
    doc.font('Helvetica').fontSize(11).fillColor('#3b3b3d').text(`${e.label}.  ${tocTitle(e.title)}`, PAGE.left, y, { width: PAGE.width - 40 });
    doc.font('Helvetica').fontSize(11).fillColor('#6b6b6e').text(String(e.page), PAGE.right - 30, y, { width: 30, align: 'right' });
    y += 23;
  });
}

function buildRfpPdf(project, company, logo) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      bufferPages: true, size: 'LETTER',
      margins: { top: 96, bottom: 84, left: PAGE.left, right: 72 },
      info: { Title: project.name, Author: company ? company.name : 'Merge', Subject: 'Response to request for proposal' },
    });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const brand = brandOf(company);

    rfpCover(doc, project, company, brand, logo);
    // The contents page is reserved now and drawn at the end, once the body has told us what
    // page each section landed on.
    doc.addPage();
    const tocPage = doc.bufferedPageRange().count - 1;
    doc.addPage();
    const bodyStart = doc.bufferedPageRange().count - 1;

    const outline = rfpOutline(project);
    const hasHeadings = outline.some(s => s.heading);
    const entries = [];
    // Page as the reader counts it: the cover and contents are not numbered.
    const bodyPage = () => doc.bufferedPageRange().count - bodyStart;

    outline.forEach(s => {
      if (s.heading) {
        // Every numbered section opens a page of its own, the way a response that gets passed
        // around a selection committee is expected to read. It also means the page recorded for
        // the contents is the page the section actually starts on.
        if (entries.length) doc.addPage();
        else if (doc.y > 600) doc.addPage();
        entries.push({ label: s.label, title: s.heading, page: bodyPage() });
        doc.font('Helvetica-Bold').fontSize(15).fillColor(brand.heading).text(`${s.label}.  ${s.heading}`, { width: PAGE.width });
        doc.moveDown(0.3);
        doc.moveTo(PAGE.left, doc.y).lineTo(PAGE.right, doc.y).strokeColor(brand.accent).lineWidth(1).stroke();
        doc.moveDown(0.9);
        return;
      }
      if (doc.y > 650) doc.addPage();
      // With no sections to list, the contents page lists the questions instead of being empty.
      if (!hasHeadings && s.question) entries.push({ label: s.label, title: s.question, page: bodyPage() });
      if (s.question) {
        doc.font('Helvetica-Bold').fontSize(11.5).fillColor(brand.primary).text(`${s.label}  ${s.question}`, { width: PAGE.width });
        doc.moveDown(0.35);
      }
      doc.font('Helvetica').fontSize(11).fillColor('#3b3b3d').text(s.answer, { width: PAGE.width, lineGap: 3.5 });
      doc.moveDown(1.1);
    });

    doc.switchToPage(tocPage);
    rfpContents(doc, entries, brand);

    // Running head and page numbers, drawn once every page exists. They sit in the margins, so
    // the margins are dropped first to stop pdfkit treating them as overflowing content.
    const range = doc.bufferedPageRange();
    const last = range.start + range.count;
    const bodyCount = last - bodyStart;
    const runningHead = [company && company.name, project.name].filter(Boolean).join('  ·  ');
    for (let i = bodyStart; i < last; i += 1) {
      doc.switchToPage(i);
      doc.page.margins.top = 0;
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8.5).fillColor('#9a9a9e').text(runningHead, PAGE.left, 48, { width: PAGE.width });
      doc.moveTo(PAGE.left, 66).lineTo(PAGE.right, 66).strokeColor('#e3e3e6').lineWidth(0.8).stroke();
      doc.font('Helvetica').fontSize(9).fillColor('#9a9a9e').text(`Page ${i - bodyStart + 1} of ${bodyCount}`, PAGE.left, 742, { width: PAGE.width, align: 'center' });
    }
    doc.end();
  });
}

async function buildRfpDocx(project, company, logo) {
  const brand = brandOf(company);
  const bare = (hex) => hex.replace('#', '').toUpperCase();
  const outline = rfpOutline(project);
  const hasHeadings = outline.some(s => s.heading);
  const mark = logoRun(logo);

  const cover = [
    ...(mark ? [new Paragraph({ children: [mark] })] : []),
    new Paragraph({ children: [new TextRun({ text: 'RESPONSE TO REQUEST FOR PROPOSAL', bold: true, size: 20, color: bare(brand.accent) })], spacing: { before: mark ? 2200 : 2600, after: 260 } }),
    new Paragraph({ children: [new TextRun({ text: project.name, bold: true, size: 56, color: bare(brand.primary) })], spacing: { after: 200 } }),
  ];
  if (project.description) cover.push(new Paragraph({ children: [new TextRun({ text: project.description, size: 24, color: '3B3B3D' })], spacing: { after: 400 } }));
  const facts = [['Submitted by', (company && company.name) || 'Merge']];
  if (project.deadlineDate) facts.push(['Response due', longDate(project.deadlineDate)]);
  facts.push(['Submitted', longDate(new Date())]);
  facts.forEach(([k, v]) => {
    cover.push(new Paragraph({ children: [new TextRun({ text: k.toUpperCase(), bold: true, size: 16, color: '9A9A9E' })], spacing: { before: 360, after: 40 } }));
    cover.push(new Paragraph({ children: [new TextRun({ text: v, size: 24, color: bare(brand.primary) })] }));
  });
  cover.push(new Paragraph({ children: [new PageBreak()] }));

  // A static list, not a Word table-of-contents field: a field arrives empty and makes Word ask
  // the reader to update it, which is not what you want a selection committee to see first.
  cover.push(new Paragraph({ children: [new TextRun({ text: 'Contents', bold: true, size: 34, color: bare(brand.primary) })], spacing: { after: 240 } }));
  outline.filter(s => (hasHeadings ? s.heading : s.question)).forEach(s => {
    cover.push(new Paragraph({ children: [new TextRun({ text: `${s.label}.  ${tocTitle(s.heading || s.question)}`, size: 22 })], spacing: { after: 110 } }));
  });

  const body = [];
  let started = false;
  outline.forEach(s => {
    if (s.heading) {
      // Matches the PDF: a new page per numbered section, except the first, which would
      // otherwise leave a blank page between the contents and section 1.
      body.push(new Paragraph({ text: `${s.label}.  ${s.heading}`, heading: HeadingLevel.HEADING_1, pageBreakBefore: started, spacing: { before: 400, after: 160 } }));
      started = true;
      return;
    }
    if (s.question) body.push(new Paragraph({ text: `${s.label}  ${s.question}`, heading: HeadingLevel.HEADING_2, spacing: { before: 300, after: 120 } }));
    s.answer.split(/\n{2,}/).forEach(par => {
      body.push(new Paragraph({ children: [new TextRun({ text: par.replace(/\n/g, ' ') })], spacing: { after: 160 }, alignment: AlignmentType.LEFT }));
    });
  });

  const styles = {
    default: { document: { run: { font: 'Calibri', size: 22 } } },
    paragraphStyles: [
      { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 30, bold: true, color: bare(brand.heading), font: 'Calibri' } },
      { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 25, bold: true, color: bare(brand.primary), font: 'Calibri' } },
    ],
  };
  const runningHead = [company && company.name, project.name].filter(Boolean).join('  ·  ');
  const doc = new Document({
    creator: company ? company.name : 'Merge',
    title: project.name,
    description: 'Response to request for proposal',
    styles,
    sections: [
      // The cover and contents carry no running head and no page number, the same as the PDF.
      { children: cover },
      {
        properties: { page: { pageNumbers: { start: 1 } } },
        headers: { default: new Header({ children: [new Paragraph({ children: [new TextRun({ text: runningHead, size: 17, color: '9A9A9E' })] })] }) },
        footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES_IN_SECTION], size: 18, color: '9A9A9E' })] })] }) },
        children: body,
      },
    ],
  });
  return Packer.toBuffer(doc);
}

function safeName(name) { return (name || 'proposal').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 80) || 'proposal'; }

module.exports = { buildPdf, buildDocx, safeName };
