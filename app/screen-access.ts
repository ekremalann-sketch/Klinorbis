import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { appHome, appMenu } from "../lib/b-menu";
import { isMain } from "../lib/institution";
import { requireActor } from "../lib/security";

/** Adresle açılan ekran rolün menüsünde yoksa rolün açılış ekranına gidilir (operasyon yöneticisi hariç).
 *  Bu bir yetki denetimi değildir: veri yetkisi her API'de ayrıca uygulanır. Rol okunamazsa ekran kendi hata durumunu gösterir. */
export async function openRoleScreen(path: string) {
  let target: string | null = null;
  try {
    const actor = await requireActor(new Request(`https://klinorbis.local${path}`, { headers: await headers() }), "kurum");
    if ((actor.role !== "operations_manager" || !isMain(actor)) && !appMenu(actor).some((entry) => entry.href === path)) target = appHome(actor);
  } catch { target = null; }
  if (target && target !== path) redirect(target);
}
