// Kurum sınırının tek kaynağı.
//  - Kişinin kurumu simops_members satırından gelir; satırı olmayan personel ana kurumda çalışır.
//  - requireActor, kurumu oturuma ekler ve kurum ayrımı tamamlanmamış uçları başka kuruma KAPALI tutar. Bir uç başka
//    kuruma ancak requireActor(request, "kurum") ile ve bütün okuma/yazmalarında bu dosyadaki süzgeçlerle açılır.
//  - tests/kurum-siniri.test.mjs bütün API uçlarını iki kurumla dener; süzgeci unutulan yeni uç testi geçemez.
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { getDb } from "../db";
import { MAIN_INSTITUTION } from "./institution-names";
import type { RequestActor } from "./security";

export { INSTITUTION_NAMES, institutionName, MAIN_INSTITUTION } from "./institution-names";
export const institutionOf = (actor: Pick<RequestActor, "institution">) => actor.institution ?? MAIN_INSTITUTION;
export const isMain = (actor: Pick<RequestActor, "institution">) => institutionOf(actor) === MAIN_INSTITUTION;

/** Kişi (e-posta sütunu) bu kurumda mı çalışıyor? Personel listeleyen veya hedef kişi seçen her sorgu bunu kullanır. */
export const staffIn = (email: SQLWrapper | SQL, institution: string): SQL => sql`(EXISTS (SELECT 1 FROM simops_members im WHERE im.email=${email} AND im.tenant=${institution})${institution === MAIN_INSTITUTION ? sql` OR NOT EXISTS (SELECT 1 FROM simops_members im WHERE im.email=${email})` : sql``})`;
/** Kaydın kurumu oturumun kurumu mu? (institution sütunu olan tablolar) */
export const ownRecord = (column: SQLWrapper | SQL, actor: Pick<RequestActor, "institution">): SQL => sql`${column}=${institutionOf(actor)}`;

export async function institutionsOfStaff(db: ReturnType<typeof getDb>, email: string): Promise<string[]> {
  const rows = await db.all<{ tenant: string }>(sql`SELECT tenant FROM simops_members WHERE email=${email} ORDER BY tenant`);
  return rows.length ? rows.map((r) => r.tenant) : [MAIN_INSTITUTION];
}
/** Vardiya satırı kurum kodunu facility_code alanında taşır; SIM-KURUM-* dışındaki kodlar ana kuruma aittir. */
export const shiftIn = (facility: SQLWrapper | SQL, institution: string): SQL => sql`(${facility}=${institution}${institution === MAIN_INSTITUTION ? sql` OR ${facility} NOT LIKE 'SIM-KURUM-%'` : sql``})`;
/** Birim süzgeci. Liste tek parametreyle bağlanır: yönetici 100'den çok birimi görür, D1 ise tek sorguda 100 parametreyi aşmaz. */
export const unitIn = (column: SQLWrapper | SQL, unitCodes: readonly string[]): SQL => sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(unitCodes)}))`;
