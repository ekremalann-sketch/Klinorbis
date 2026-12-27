// Kurum kodu ve ekranda görünen adı (istemci ve sunucu ortak; bağımlılıksız).
export const MAIN_INSTITUTION = "SIM-KURUM-A";
export const INSTITUTION_NAMES: Record<string, string> = { "SIM-KURUM-A": "Merkez Hastane", "SIM-KURUM-B": "İkinci Hastane" };
export const institutionName = (code: string) => INSTITUTION_NAMES[code] ?? code;
