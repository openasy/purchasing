// What a supplier's document is, from its first bytes: a file is taken only when its bytes are a PDF, JPEG or PNG,
// whatever name or type it was sent with, so a page renamed to .pdf is refused. A PDF that carries scripts or asks to
// launch something is refused too: people in finance open these.

const starts = (b: Buffer, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);

export function sniff(b: Buffer): string | null {
  if (b.length < 8) return null;
  if (starts(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  return null;
}

/** Why a PDF is refused, or null. Names in a PDF may be written with #xx escapes, so they are decoded first. */
export function unsafePdf(b: Buffer): string | null {
  const s = b.toString("latin1").replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  if (/\/(JavaScript|JS)\b/.test(s)) return "The PDF carries scripts.";
  if (/\/(Launch|EmbeddedFile|RichMedia)\b/.test(s)) return "The PDF launches or embeds other files.";
  return null;
}
