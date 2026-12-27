// Eğitim (kurgusal) kaynaklı görevler: pilot senaryoları, eğitim çağrıları ve eğitim transferleri. Yönetime yükseltilmez,
// eğitim ortamı kapalıyken kurum ekranlarında ve sayılarında yer almaz.
import { sql } from "drizzle-orm";
import { operationalTasks } from "../db/schema";
import { demoEnabled } from "./automation-policy";

export const notTrainingTask = () => sql`(${operationalTasks.sourceType} not like 'pilot_%'
  and coalesce(${operationalTasks.ticketReference},'') not in (select ticket_reference from transfer_requests where training=1 and ticket_reference is not null)
  and coalesce(${operationalTasks.ticketReference},'') not in (select reference from tickets where channel='Canlı Pilot'))`;
/** Okuma ekranları: eğitim ortamı açıkken süzülmez. */
export const visibleTask = () => (demoEnabled() ? undefined : notTrainingTask());
