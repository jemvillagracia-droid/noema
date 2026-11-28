import type { DocModel, El } from './model';

// ─────────────────────────── Word (.docx) ───────────────────────────
export async function toDocx(m: DocModel): Promise<Blob> {
  const d = await import('docx');
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, Footer, Header, PageNumber, PageOrientation, BorderStyle } = d;
  const tpl = m.template;
  const size = tpl.fontSize * 2;
  const run = (text: string, o: { bold?: boolean; italic?: boolean; small?: boolean; size?: number } = {}) =>
    new TextRun({ text, bold: o.bold, italics: o.italic, font: tpl.font, size: o.size ?? (o.small ? size - 4 : size) });
  const lines = (text: string, o: Parameters<typeof run>[1] = {}) => {
    const parts = text.split('\n');
    return parts.map((p, i) => new TextRun({ text: p, bold: o?.bold, italics: o?.italic, font: tpl.font, size: o?.small ? size - 4 : size, break: i > 0 ? 1 : undefined }));
  };
  const children: (InstanceType<typeof Paragraph> | InstanceType<typeof Table>)[] = [];
  const cellBorder = { style: BorderStyle.SINGLE, size: 4, color: '888888' };
  for (const el of m.els as El[]) {
    switch (el.t) {
      case 'title':
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [run(el.text, { bold: true, size: size + 8 })] }));
        break;
      case 'subtitle':
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 160 }, children: [run(el.text, { bold: true, size: size + 4 })] }));
        break;
      case 'h':
        children.push(new Paragraph({ spacing: { before: 240, after: 80 }, children: [run(el.text, { bold: true, size: size + 2 })] }));
        break;
      case 'p':
        children.push(new Paragraph({ spacing: { after: 80 }, children: lines(el.text, el) }));
        break;
      case 'fields':
        children.push(new Paragraph({ spacing: { after: 160 }, children: el.items.flatMap((t, i) => [run(t), ...(i < el.items.length - 1 ? [run('     ')] : [])]) }));
        break;
      case 'q': {
        children.push(new Paragraph({ spacing: { before: 120, after: 40 }, keepNext: true, children: [run(`${el.num}. `, { bold: true }), ...lines(el.stem), ...(el.points ? [run(`  (${el.points})`, { italic: true, small: true })] : [])] }));
        for (const o of el.options || []) children.push(new Paragraph({ indent: { left: 540 }, spacing: { after: 20 }, children: [run(o)] }));
        for (let i = 0; i < (el.lines || 0); i++) children.push(new Paragraph({ indent: { left: 360 }, children: [run('_______________________________________________________________________________')] }));
        break;
      }
      case 'table': {
        const widths = el.widths || el.head.map(() => 100 / el.head.length);
        const mk = (cells: string[], head: boolean) =>
          new TableRow({
            tableHeader: head,
            children: cells.map((c, i) => new TableCell({
              width: { size: widths[i] ?? 10, type: WidthType.PERCENTAGE },
              borders: { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder },
              shading: head ? { fill: 'E8E4F0' } : undefined,
              children: [new Paragraph({ children: [run(c, { bold: head, small: true })] })],
            })),
          });
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [mk(el.head, true), ...el.rows.map((r) => mk(r, false))] }));
        children.push(new Paragraph({ children: [] }));
        break;
      }
      case 'break':
        children.push(new Paragraph({ pageBreakBefore: true, children: [] }));
        break;
    }
  }
  const margin = Math.round(tpl.marginIn * 1440);
  const footerChildren = [
    ...(tpl.footerText ? [run(tpl.footerText, { small: true }), run('    ', { small: true })] : []),
    ...(tpl.pageNumbers ? [new TextRun({ children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], font: tpl.font, size: size - 4 })] : []),
  ];
  const doc = new Document({
    creator: 'NOEMA',
    title: m.title,
    styles: { default: { document: { run: { font: tpl.font, size } } } },
    sections: [
      {
        properties: { page: { margin: { top: margin, bottom: margin, left: margin, right: margin }, size: m.landscape ? { orientation: PageOrientation.LANDSCAPE } : undefined } },
        headers: tpl.headerText ? { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [run(tpl.headerText, { small: true, italic: true })] })] }) } : undefined,
        footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: footerChildren })] }) },
        children,
      },
    ],
  });
  return Packer.toBlob(doc);
}

// ─────────────────────────── PDF ───────────────────────────
function pdfFont(name: string) {
  const n = name.toLowerCase();
  if (n.includes('courier') || n.includes('mono')) return 'courier';
  if (n.includes('times') || n.includes('georgia') || n.includes('garamond') || n.includes('cambria') || n.includes('book')) return 'times';
  return 'helvetica';
}
/** Standard PDF fonts use WinAnsi encoding; map characters outside it. */
function safe(s: string) {
  return s
    .replace(/[≥]/g, '>=').replace(/[≤]/g, '<=').replace(/[–]/g, '-').replace(/[—]/g, ' - ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...')
    .replace(/[^\x09\x0a\x0d\x20-\x7e -ÿ•€]/g, '');
}

export async function toPdf(m: DocModel): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const tpl = m.template;
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation: m.landscape ? 'landscape' : 'portrait' });
  const font = pdfFont(tpl.font);
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = tpl.marginIn * 72;
  const width = W - 2 * M;
  let y = M;
  const fs = tpl.fontSize;
  const ensure = (h: number) => {
    if (y + h > H - M) {
      doc.addPage();
      y = M;
    }
  };
  const write = (text: string, o: { size?: number; bold?: boolean; italic?: boolean; align?: 'center' | 'left'; indent?: number; gap?: number } = {}) => {
    const size = o.size ?? fs;
    doc.setFont(font, o.bold && o.italic ? 'bolditalic' : o.bold ? 'bold' : o.italic ? 'italic' : 'normal');
    doc.setFontSize(size);
    const lines = doc.splitTextToSize(safe(text), width - (o.indent || 0)) as string[];
    const lh = size * 1.25;
    for (const ln of lines) {
      ensure(lh);
      if (o.align === 'center') doc.text(ln, W / 2, y + size, { align: 'center' });
      else doc.text(ln, M + (o.indent || 0), y + size);
      y += lh;
    }
    y += o.gap ?? 3;
  };
  for (const el of m.els) {
    switch (el.t) {
      case 'title': write(el.text, { size: fs + 5, bold: true, align: 'center' }); break;
      case 'subtitle': write(el.text, { size: fs + 3, bold: true, align: 'center', gap: 8 }); break;
      case 'h': y += 6; write(el.text, { size: fs + 1, bold: true }); break;
      case 'p': write(el.text, { size: el.small ? fs - 2 : fs, bold: el.bold, italic: el.italic }); break;
      case 'fields': write(el.items.join('      '), { gap: 8 }); break;
      case 'q': {
        y += 4;
        ensure(fs * 3);
        write(`${el.num}. ${el.stem}${el.points ? `  (${el.points})` : ''}`);
        for (const o of el.options || []) write(o, { indent: 22, gap: 1 });
        for (let i = 0; i < (el.lines || 0); i++) {
          ensure(fs * 1.8);
          y += fs * 1.5;
          doc.setDrawColor(150);
          doc.line(M + 18, y, W - M, y);
        }
        if (el.lines) y += 6;
        break;
      }
      case 'table': {
        const widths = el.widths || el.head.map(() => 100 / el.head.length);
        autoTable(doc, {
          startY: y, head: [el.head.map(safe)], body: el.rows.map((r) => r.map(safe)), margin: { left: M, right: M },
          styles: { font, fontSize: fs - 2, cellPadding: 3, overflow: 'linebreak', lineColor: 160, lineWidth: 0.5 },
          headStyles: { fillColor: [232, 228, 240], textColor: 20, fontStyle: 'bold' },
          columnStyles: Object.fromEntries(widths.map((w, i) => [i, { cellWidth: (w / 100) * width }])),
        });
        y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
        break;
      }
      case 'break': doc.addPage(); y = M; break;
    }
  }
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setFont(font, 'normal');
    doc.setFontSize(fs - 3);
    const footer = [tpl.footerText, tpl.pageNumbers ? `Page ${i} of ${n}` : ''].filter(Boolean).join('    ');
    if (footer) doc.text(safe(footer), W / 2, H - M / 2, { align: 'center' });
    if (tpl.headerText) doc.text(safe(tpl.headerText), W - M, M / 2, { align: 'right' });
  }
  return doc.output('blob');
}
