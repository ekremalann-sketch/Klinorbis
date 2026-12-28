// Türkçe sayı okuyucu (istemci ve sunucu ortak). Sessiz varsayım yapmaz: "1.234" binlik de ondalık da olabilir, kişiye sorulur.
export type ReadNumber =
  | { kind: "number"; value: number; text: string }
  | { kind: "ambiguous"; options: [string, string] }
  | { kind: "text" };

/** text: ayraçsız tek biçim ("250000", "7,4"); girilen ondalık basamak sayısı korunur. */
export function readNumber(input: string): ReadNumber {
  const m = /^([+-]?)([\d.,\s\u00a0]*\d)$/.exec(input.trim());
  if (!m) return { kind: "text" };
  const sign = m[1] === "-" ? "-" : "", s = m[2];
  const done = (whole: string, frac = ""): ReadNumber => { const text = `${sign}${whole.replace(/^0+(?=\d)/, "")}${frac ? `,${frac}` : ""}`; return { kind: "number", value: Number(text.replace(",", ".")), text }; };
  let x: RegExpExecArray | null;
  if (/^\d+$/.test(s)) return done(s);
  if ((x = /^(\d{1,3}(?:[\s\u00a0]\d{3})+)(?:,(\d+))?$/.exec(s))) return done(x[1].replace(/\D/g, ""), x[2]); // 250 000,5
  if ((x = /^(\d+),(\d+)$/.exec(s))) return done(x[1], x[2]); // Türkçede virgül ondalıktır
  if ((x = /^([1-9]\d{0,2})\.(\d{3})$/.exec(s))) return { kind: "ambiguous", options: [`${sign}${x[1]}${x[2]}`, `${sign}${x[1]},${x[2]}`] };
  if ((x = /^(\d+)\.(\d+)$/.exec(s))) return done(x[1], x[2]); // 7.4 · 0.125 · 1250.125: binlik okunamaz
  if ((x = /^([1-9]\d{0,2}(?:\.\d{3})+)(?:,(\d+))?$/.exec(s))) return done(x[1].replaceAll(".", ""), x[2]); // 1.234.567 · 1.234,5
  if ((x = /^([1-9]\d{0,2}(?:,\d{3})+)\.(\d+)$/.exec(s))) return done(x[1].replaceAll(",", ""), x[2]); // 1,234.5
  return { kind: "text" };
}

/** Sonuç alanı: "<5" ve ">1000" gibi sınır bildiren değerlerin sayısı da aynı okuyucudan geçer. */
export function readResult(input: string): { kind: "number" | "text"; text: string } | { kind: "ambiguous"; options: [string, string] } {
  const raw = input.trim(), bound = /^([<>≤≥]=?)\s*(.+)$/.exec(raw), n = readNumber(bound ? bound[2] : raw);
  if (n.kind === "ambiguous") return bound ? { kind: "ambiguous", options: [`${bound[1]}${n.options[0]}`, `${bound[1]}${n.options[1]}`] } : n;
  if (n.kind === "number") return bound ? { kind: "text", text: `${bound[1]}${n.text}` } : { kind: "number", text: n.text };
  return { kind: "text", text: raw };
}
export const askNumber = (options: [string, string]) => `${options[0]} olarak mı, ${options[1]} olarak mı?`;

/** Ekranda tek biçim: ondalık virgül, beş ve daha çok basamakta boşluklu gruplama ("250 000"). Metin olduğu gibi kalır. */
export function showNumber(value: string | number): string {
  const text = typeof value === "number" ? String(value).replace(".", ",") : value, m = /^([<>≤≥]=?)?(-?)(\d{5,})(,\d+)?$/.exec(text);
  return m ? `${m[1] ?? ""}${m[2]}${m[3].replace(/\B(?=(\d{3})+$)/g, "\u00a0")}${m[4] ?? ""}` : text;
}

/** Yalnız aritmetik karşılaştırma. Metin, sınır bildiren, üslü veya iki türlü okunabilen değerde sonuç üretmez. */
export function rangeSide(value: string, low: number | null, high: number | null): "alt" | "ust" | "ic" | null {
  const n = readNumber(value);
  if (n.kind !== "number" || (low === null && high === null)) return null;
  return low !== null && n.value < low ? "alt" : high !== null && n.value > high ? "ust" : "ic";
}
