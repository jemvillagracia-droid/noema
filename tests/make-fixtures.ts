// Builds DOCX, PDF and PPTX fixtures from the sample text for extractor tests.
import { writeFileSync } from 'node:fs';
import { Document, Packer, Paragraph, HeadingLevel, TextRun, PageBreak } from 'docx';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import { SAMPLE_TEXT } from '../src/sample/counseling';
const out = process.argv[2];
const pages = SAMPLE_TEXT.split('\f');
// DOCX with heading styles and page breaks
const children: Paragraph[] = [];
pages.forEach((pg, pi) => {
  for (const block of pg.split(/\n\s*\n/)) {
    const t = block.trim();
    if (!t || t.startsWith('# ')) continue;
    if (/^Chapter \d/.test(t)) children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(t)], pageBreakBefore: pi > 0 }));
    else if (t.split(' ').length < 7 && !/[.]$/.test(t)) children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(t)] }));
    else children.push(new Paragraph({ children: [new TextRun(t)] }));
  }
});
const doc = new Document({ title: 'Counseling Theories (DOCX)', creator: 'Test Author', sections: [{ children }] });
writeFileSync(`${out}/sample.docx`, Buffer.from(await (await Packer.toBlob(doc)).arrayBuffer()));
// PDF with larger heading fonts
const pdf = new jsPDF({ unit: 'pt' });
pdf.setProperties({ title: 'Counseling Theories (PDF)', author: 'PDF Author' });
pages.forEach((pg, pi) => {
  if (pi) pdf.addPage();
  let y = 60;
  for (const block of pg.split(/\n\s*\n/)) {
    const t = block.trim();
    if (!t || t.startsWith('# ')) continue;
    const isH1 = /^Chapter \d/.test(t), isH2 = !isH1 && t.split(' ').length < 7 && !/[.]$/.test(t);
    pdf.setFontSize(isH1 ? 20 : isH2 ? 15 : 11);
    const lines = pdf.splitTextToSize(t, 480);
    for (const l of lines) { if (y > 760) { pdf.addPage(); y = 60; } pdf.text(l, 60, y); y += isH1 ? 26 : isH2 ? 20 : 15; }
    y += 8;
  }
  pdf.setFontSize(9); pdf.text(`Counseling Theories — page ${pi + 1}`, 60, 800);
});
writeFileSync(`${out}/sample.pdf`, Buffer.from(pdf.output('arraybuffer')));
console.log('fixtures written');
