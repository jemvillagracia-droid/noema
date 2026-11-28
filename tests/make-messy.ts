// Realistic "messy textbook" fixtures: front matter, printed TOC, two-column body, running heads,
// captions, objectives, review questions, citations, ligatures, references; plus a DOCX with no heading styles.
import { writeFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { SAMPLE_TEXT } from '../src/sample/counseling';
const out = process.argv[2];
const chapters = SAMPLE_TEXT.split('\f').map((p) => p.split(/\n\s*\n/).map((b) => b.trim()).filter((b) => b && !b.startsWith('# ')));
const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
const W = 612, H = 792;
let page = 1;
const head = (title: string) => { pdf.setFontSize(8); pdf.text(`COUNSELING THEORIES   |   ${title.toUpperCase()}`, 50, 30); pdf.text(String(page), W - 60, H - 30); };
// cover
pdf.setFontSize(28); pdf.text('Counseling Theories', 120, 250); pdf.setFontSize(14); pdf.text('A Concise Reference — Second Edition', 120, 285); pdf.text('Maria Santos, PhD', 120, 330);
// copyright
pdf.addPage(); page++; pdf.setFontSize(8);
['Copyright © 2024 by Example Press. All rights reserved.', 'ISBN 978-1-23456-789-0', 'Printed in the Philippines.', 'No part of this publication may be reproduced without permission.', 'www.examplepress.com'].forEach((l, i) => pdf.text(l, 60, 120 + i * 14));
// TOC
pdf.addPage(); page++; pdf.setFontSize(16); pdf.text('Contents', 60, 80); pdf.setFontSize(10);
chapters.forEach((c, i) => pdf.text(`${c[0]} .................................................. ${5 + i * 2}`, 60, 120 + i * 18));
pdf.text('References ........................................................ 17', 60, 120 + 6 * 18);
// preface
pdf.addPage(); page++; pdf.setFontSize(16); pdf.text('Preface', 60, 80); pdf.setFontSize(10);
pdf.text(pdf.splitTextToSize('This book is written for students preparing for licensure examinations. In this book, you will find concise summaries of the major theories. We thank our colleagues for their support. Each chapter ends with review questions that you should answer.', 480), 60, 110);
// chapters: two columns
for (const c of chapters) {
  pdf.addPage(); page++; head(c[0]);
  pdf.setFontSize(18); pdf.text(c[0], 50, 70);
  pdf.setFontSize(9); pdf.text(pdf.splitTextToSize('Learning Objectives: After reading this chapter, you should be able to describe the key concepts and explain how they apply in practice.', 500), 50, 92);
  let col = 0, y = 125; const colX = [50, 320], colW = 240;
  const put = (txt: string, size: number, gap: number) => {
    pdf.setFontSize(size);
    for (const l of pdf.splitTextToSize(txt, colW)) {
      if (y > H - 60) { if (col === 0) { col = 1; y = 125; } else { pdf.addPage(); page++; head(c[0]); col = 0; y = 60; } }
      pdf.text(l, colX[col], y); y += size + 3;
    }
    y += gap;
  };
  for (const b of c.slice(1)) {
    const isH = b.split(' ').length < 7 && !/[.]$/.test(b);
    put(isH ? b : b + ' (Corey, 2017; Sharf, 2016)', isH ? 12 : 9.5, isH ? 2 : 6);
  }
  put('Figure 2.1 A diagram showing the relationships described above.', 8, 6);
  put('Review Questions', 12, 2);
  put('1. What is the main idea of this chapter? 2. Explain the concepts discussed above in your own words. 3. Which theorist would you prefer and why?', 9.5, 6);
}
pdf.addPage(); page++; pdf.setFontSize(16); pdf.text('References', 60, 80); pdf.setFontSize(9);
['Corey, G. (2017). Theory and practice of counseling and psychotherapy. Cengage.', 'Sharf, R. S. (2016). Theories of psychotherapy and counseling. Cengage.'].forEach((l, i) => pdf.text(l, 60, 110 + i * 14));
writeFileSync(`${out}/messy.pdf`, Buffer.from(pdf.output('arraybuffer')));

// DOCX with NO heading styles: headings are just bold/large runs
const paras: Paragraph[] = [];
for (const c of chapters) {
  paras.push(new Paragraph({ children: [new TextRun({ text: c[0], bold: true, size: 32 })] }));
  for (const b of c.slice(1)) {
    const isH = b.split(' ').length < 7 && !/[.]$/.test(b);
    paras.push(new Paragraph({ children: [new TextRun({ text: b, bold: isH, size: isH ? 26 : 22 })] }));
  }
}
writeFileSync(`${out}/plain-headings.docx`, Buffer.from(await (await Packer.toBlob(new Document({ sections: [{ children: paras }] }))).arrayBuffer()));
console.log('messy fixtures written');
