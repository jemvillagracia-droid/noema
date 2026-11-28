import { writeFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import { SAMPLE_TEXT } from '../src/sample/counseling';
const chapters = SAMPLE_TEXT.split('\f').map((p) => p.split(/\n\s*\n/).map((b) => b.trim()).filter((b) => b && !b.startsWith('# ')));
const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
let first = true, n = 0;
for (let rep = 0; rep < 10; rep++) for (const c of chapters) {
  n++;
  if (!first) pdf.addPage(); first = false;
  let y = 70; pdf.setFontSize(18); pdf.text(`Chapter ${n}: ${c[0].replace(/^Chapter \d+: /, '')} ${rep ? `(Part ${rep + 1})` : ''}`, 50, y); y += 30;
  for (let k = 0; k < 4; k++) for (const b of c.slice(1)) {
    const isH = b.split(' ').length < 7 && !/[.]$/.test(b);
    pdf.setFontSize(isH ? 13 : 10);
    for (const l of pdf.splitTextToSize(isH ? `${b} ${k + 1}` : b, 500)) { if (y > 740) { pdf.addPage(); y = 60; } pdf.text(l, 50, y); y += isH ? 18 : 13; }
    y += 6;
  }
}
writeFileSync(process.argv[2], Buffer.from(pdf.output('arraybuffer')));
console.log('pages', pdf.getNumberOfPages());
