// Money as whole numbers: every amount is kept in its currency's minor units (kuruş for TRY, cents for EUR and USD),
// and every sum is of whole numbers, so nothing rounds twice. A quantity is kept in thousandths (1.5 is 1500). A line's
// amount is its quantity times its unit price, rounded to the minor unit once, half away from zero; its KDV is the
// line's amount times its rate, rounded once. An exchange rate is kept as millionths of a lira for one unit of the
// currency. A share, such as a tolerance, is kept as ten-thousandths of a percent: 1% is 10000.

/** a * b / c, rounded half away from zero, on whole numbers. */
function mulDiv(a: bigint, b: bigint, c: bigint): bigint {
  const n = a * b;
  const neg = n < 0n !== c < 0n;
  const abs = (x: bigint) => (x < 0n ? -x : x);
  const q = (abs(n) * 2n + abs(c)) / (abs(c) * 2n);
  return neg ? -q : q;
}

/** One hundred percent, in the units shares are kept in. */
export const PERCENT = 1_000_000;

/** amount * share, where share is in ten-thousandths of a percent (PERCENT is 100%), rounded. */
export const ofShare = (amount: number, share: number) => Number(mulDiv(BigInt(amount), BigInt(share), BigInt(PERCENT)));

/** A line's amount: quantity (thousandths) times unit price (minor units), rounded to the minor unit. */
export const lineAmount = (quantity: number, unitPrice: number) => Number(mulDiv(BigInt(quantity), BigInt(unitPrice), 1000n));

/** KDV on an amount at a whole percent rate (0, 1, 10, 20), rounded. */
export const kdvOn = (amount: number, ratePercent: number) => Number(mulDiv(BigInt(amount), BigInt(ratePercent), 100n));

/** An amount in a currency's minor units, in kuruş at a rate of rateMicro millionths of a lira per unit. */
export const toTry = (amount: number, rateMicro: number) => Number(mulDiv(BigInt(amount), BigInt(rateMicro), 1_000_000n));

/** 14, "14%", "0.5%", "1,5 %": a share in ten-thousandths of a percent, or null. Up to four decimals. */
export function parseShare(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(/\s*%$/, "").replace(",", ".") : "";
  const m = /^(\d{1,3})(?:\.(\d{1,4}))?$/.exec(s);
  if (!m) return null;
  const r = Number(m[1]) * 10_000 + Number((m[2] ?? "").padEnd(4, "0"));
  return r <= PERCENT ? r : null;
}

/** A share as the file writes it: 10000 is "1%", 5000 is "0.5%". */
export function shareText(share: number): string {
  const whole = Math.trunc(share / 10_000);
  const frac = String(share % 10_000)
    .padStart(4, "0")
    .replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""}%`;
}

/** "35.3961" lira for one unit of a currency, as millionths of a lira; null when it is not one above 0. */
export function parseRate(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(",", ".") : "";
  const m = /^(\d{1,7})(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) return null;
  const r = Number(m[1]) * 1_000_000 + Number((m[2] ?? "").padEnd(6, "0"));
  return r > 0 && Number.isSafeInteger(r) ? r : null;
}

/** Minor units as a decimal text with the separator given: 123456 is 1234.56 or 1234,56. */
export function decimalText(amount: number, sep = "."): string {
  const neg = amount < 0;
  const s = String(Math.abs(amount)).padStart(3, "0");
  return `${neg ? "-" : ""}${s.slice(0, -2)}${sep}${s.slice(-2)}`;
}

/** Minor units as people read them on an order: 1234567 is "12.345,67" in Turkish and German, "12,345.67" in English. */
export function moneyText(amount: number, lang: "en" | "tr" | "de"): string {
  const [th, dec] = lang === "en" ? [",", "."] : [".", ","];
  const neg = amount < 0;
  const s = String(Math.abs(amount)).padStart(3, "0");
  const whole = s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, th);
  return `${neg ? "-" : ""}${whole}${dec}${s.slice(-2)}`;
}

/** A quantity in thousandths as people read it: 1500 is "1.5" (or "1,5"), 2000 is "2". */
export function quantityText(q: number, sep = "."): string {
  const whole = Math.trunc(q / 1000);
  const frac = String(q % 1000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return `${whole}${frac ? sep + frac : ""}`;
}

/** "12", "1,5", "2.25": a quantity in thousandths, or null. Up to three decimals. */
export function parseQuantity(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(",", ".") : "";
  const m = /^(\d{1,9})(?:\.(\d{1,3}))?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
  return n > 0 ? n : null;
}

/** 45000, "45.000,00", "45,000.50", "26005.50 TL": minor units, or null. */
export function parseAmount(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) : null;
  if (typeof v !== "string") return null;
  let s = v.replace(/[\s ]/g, "").replace(/(TL|TRY|₺)$/i, "");
  if (!s) return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? "." : ",";
    s = s.replace(dec === "." ? /,/g : /\./g, "").replace(dec, ".");
  } else if (lastComma >= 0) s = /^\d+,\d{1,2}$/.test(s) ? s.replace(",", ".") : s.replace(/,/g, "");
  else if (lastDot >= 0 && (s.split(".").length > 2 || /^\d{1,3}\.\d{3}$/.test(s))) s = s.replace(/\./g, "");
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(n) ? n : null;
}

/** An IBAN checked by its mod-97 digits; TR IBANs are 26 characters. Returns it without spaces, upper case. */
export function iban(raw: string): string | null {
  const s = raw.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return null;
  if (s.startsWith("TR") && s.length !== 26) return null;
  const moved = s.slice(4) + s.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const v = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1 ? s : null;
}

/** A T.C. kimlik number, both check digits verified. */
export function tckn(raw: string): string | null {
  const s = raw.replace(/\s/g, "");
  if (!/^[1-9]\d{10}$/.test(s)) return null;
  const d = [...s].map(Number);
  const odd = d[0]! + d[2]! + d[4]! + d[6]! + d[8]!;
  const even = d[1]! + d[3]! + d[5]! + d[7]!;
  if ((((odd * 7 - even) % 10) + 10) % 10 !== d[9]) return null;
  return d.slice(0, 10).reduce((a, b) => a + b, 0) % 10 === d[10] ? s : null;
}

/** A tax number (VKN) of 10 digits, its check digit verified. */
export function vkn(raw: string): string | null {
  const s = raw.replace(/\s/g, "");
  if (!/^\d{10}$/.test(s)) return null;
  const d = [...s].map(Number);
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const t = (d[i]! + 9 - i) % 10;
    let v = (t * 2 ** (9 - i)) % 9;
    if (t !== 0 && v === 0) v = 9;
    sum += v;
  }
  return (10 - (sum % 10)) % 10 === d[9] ? s : null;
}

/** A VKN (10 digits) or a T.C. kimlik number (11), checked; null when it is neither. */
export const taxNumber = (raw: string): string | null => vkn(raw) ?? tckn(raw);
