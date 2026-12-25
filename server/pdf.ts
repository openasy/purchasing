// A purchase order as a PDF, written by hand: A4 pages, Helvetica, no library and nothing that runs. The standard fonts
// have no Turkish ğ, ı, İ and ş in WinAnsiEncoding, so the font's encoding adds them by glyph name (Differences), which
// every reader's Helvetica has. An order longer than a page continues on the next.

const W = 595;
const H = 842;
const M = 42;

// Helvetica's advance widths (per 1000) for what amounts and dates are made of; letters are given an average.
const WIDTHS: Record<string, number> = {
  " ": 278,
  ".": 278,
  ",": 278,
  "-": 333,
  "%": 889,
  ":": 278,
  "/": 278,
  "(": 333,
  ")": 333,
  "*": 389,
  T: 611,
  L: 556,
  i: 222,
  l: 222,
  I: 278,
  "·": 278,
};
const width = (s: string, size: number) =>
  ([...s].reduce((n, c) => n + (/\d/.test(c) ? 556 : (WIDTHS[c] ?? (c === c.toUpperCase() ? 667 : 520))), 0) * size) / 1000;

// Byte codes of the characters outside WinAnsiEncoding that Turkish needs, and of the few WinAnsi has above Latin-1.
const EXTRA: Record<string, number> = {
  Ğ: 0x81,
  ğ: 0x82,
  İ: 0x83,
  ı: 0x84,
  Ş: 0x85,
  ş: 0x86,
  "€": 0x80,
  "–": 0x96,
  "’": 0x92,
  "‘": 0x91,
  "“": 0x93,
  "”": 0x94,
};
const DIFFERENCES = "[128 /Euro /Gbreve /gbreve /Idotaccent /dotlessi /Scedilla /scedilla 145 /quoteleft /quoteright /quotedblleft /quotedblright 150 /endash]";

/** A string as the bytes of the font's encoding, escaped for a PDF string. */
function encode(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFC")) {
    const code = EXTRA[ch] ?? ch.codePointAt(0)!;
    const b = code < 0x20 || (code > 0x7e && code < 0xa0 && !Object.values(EXTRA).includes(code)) || code > 0xff ? 0x3f : code;
    out += b === 0x28 || b === 0x29 || b === 0x5c ? `\\${String.fromCharCode(b)}` : b > 0x7e ? `\\${b.toString(8).padStart(3, "0")}` : String.fromCharCode(b);
  }
  return out;
}

export interface PdfRow {
  label: string;
  /** Quantity, unit price, KDV rate: smaller columns before the amount. */
  quantity?: string;
  base?: string;
  rate?: string;
  amount: string;
  bold?: boolean;
  note?: string;
}

export interface PdfSection {
  title: string;
  head?: { label: string; quantity?: string; base?: string; rate?: string; amount: string };
  rows: PdfRow[];
}

export interface DocumentPdf {
  title: string;
  /** Pairs on the left (the buyer, the supplier) and the right (number, dates, terms). */
  left: Array<[string, string]>;
  right: Array<[string, string]>;
  sections: PdfSection[];
  /** The totals: without KDV, KDV, total. */
  totals: Array<[string, string]>;
  footer: string;
}

/** The document as the bytes of a PDF file. */
export function documentPdf(p: DocumentPdf): Buffer {
  const pages: string[][] = [[]];
  let y = H - M;
  const ops = () => pages[pages.length - 1]!;
  const textAt = (x: number, yy: number, s: string, size = 9, bold = false, align: "left" | "right" = "left", gray = false) => {
    const xx = align === "right" ? x - width(s, size) : x;
    ops().push(`${gray ? "0.4 g " : ""}BT /${bold ? "F2" : "F1"} ${size} Tf ${xx.toFixed(2)} ${yy.toFixed(2)} Td (${encode(s)}) Tj ET${gray ? " 0 g" : ""}`);
  };
  const rule = (yy: number, weight = 0.5) => ops().push(`${weight} w 0.75 G ${M} ${yy.toFixed(2)} m ${W - M} ${yy.toFixed(2)} l S 0 G`);
  const need = (h: number) => {
    if (y - h >= M + 30) return;
    pages.push([]);
    y = H - M;
  };

  textAt(M, y - 4, p.title, 16, true);
  y -= 30;
  const pairs = Math.max(p.left.length, p.right.length);
  for (let i = 0; i < pairs; i++) {
    const l = p.left[i];
    const r = p.right[i];
    if (l) {
      textAt(M, y, l[0], 8, false, "left", true);
      textAt(M + 110, y, l[1], 9);
    }
    if (r) {
      textAt(W - M - 90, y, r[0], 8, false, "right", true);
      textAt(W - M, y, r[1], 9, false, "right");
    }
    y -= 13;
  }
  y -= 8;

  // Columns: label, quantity, base, rate, amount.
  const X = { quantity: 330, base: 420, rate: 465, amount: W - M };
  for (const s of p.sections) {
    // A long section starts on this page when a few of its rows fit, and goes on over the next.
    need(40 + Math.min(s.rows.length, 5) * 13);
    rule(y + 4, 0.75);
    y -= 10;
    textAt(M, y, s.title, 10, true);
    if (s.head) {
      if (s.head.quantity) textAt(X.quantity, y, s.head.quantity, 7, false, "right", true);
      if (s.head.base) textAt(X.base, y, s.head.base, 7, false, "right", true);
      if (s.head.rate) textAt(X.rate, y, s.head.rate, 7, false, "right", true);
      textAt(X.amount, y, s.head.amount, 7, false, "right", true);
    }
    y -= 14;
    for (const r of s.rows) {
      need(26);
      const label = r.label.length > 56 ? `${r.label.slice(0, 55)}.` : r.label;
      textAt(M, y, label, 9, !!r.bold);
      if (r.quantity) textAt(X.quantity, y, r.quantity, 9, false, "right");
      if (r.base) textAt(X.base, y, r.base, 9, false, "right");
      if (r.rate) textAt(X.rate, y, r.rate, 9, false, "right");
      textAt(X.amount, y, r.amount, 9, !!r.bold, "right");
      y -= 12;
      if (r.note) {
        textAt(M + 8, y, r.note.slice(0, 100), 7, false, "left", true);
        y -= 11;
      }
    }
    y -= 6;
  }

  need(30 + p.totals.length * 16);
  rule(y + 4, 1);
  y -= 14;
  for (const [label, amount] of p.totals) {
    textAt(M, y, label, 11, true);
    textAt(W - M, y, amount, 11, true, "right");
    y -= 16;
  }
  for (const [i, page] of pages.entries()) {
    const words = p.footer.length > 120 ? [p.footer.slice(0, p.footer.lastIndexOf(" ", 120)), p.footer.slice(p.footer.lastIndexOf(" ", 120) + 1)] : [p.footer];
    for (const [j, line] of words.entries()) page.push(`0.4 g BT /F1 7 Tf ${M} ${M - 4 - j * 9} Td (${encode(line)}) Tj ET 0 g`);
    if (pages.length > 1) page.push(`0.4 g BT /F1 7 Tf ${W - M - 20} ${M - 4} Td (${i + 1}/${pages.length}) Tj ET 0 g`);
  }
  return pdfFile(pages.map((o) => o.join("\n")));
}

/** A PDF file of A4 pages, each a content stream, with Helvetica (F1) and Helvetica-Bold (F2). */
function pdfFile(contents: string[]): Buffer {
  const objects: string[] = [];
  const font = (name: string) =>
    `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences ${DIFFERENCES} >> >>`;
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[3] = font("Helvetica");
  objects[4] = font("Helvetica-Bold");
  const kids: string[] = [];
  contents.forEach((c, i) => {
    const page = 5 + i * 2;
    const stream = page + 1;
    kids.push(`${page} 0 R`);
    objects[page] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${stream} 0 R >>`;
    objects[stream] = `<< /Length ${Buffer.byteLength(c, "latin1")} >>\nstream\n${c}\nendstream`;
  });
  objects[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${contents.length} >>`;
  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = Buffer.byteLength(out, "latin1");
    out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
