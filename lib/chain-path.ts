/** Süreç kaydının işlem yapılan ekranı: hasta akışı adımı, depo isteği veya süreç izleme. */
export function chainPathOf(c: { reference: string; visitReference?: string | null; stepKind?: string | null }) {
  if (c.stepKind === "depo") return `/depo?istek=${c.reference}`;
  if (c.visitReference) return `/hasta-akisi?ziyaret=${c.visitReference}`;
  return `/izleme?kayit=${c.reference}`;
}
