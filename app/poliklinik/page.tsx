import { requireChatGPTUser } from "../chatgpt-auth";
import { privateMeta } from "../../lib/seo";
import { openRoleScreen } from "../screen-access";
import Clinic from "../clinical/clinic";

export const dynamic = "force-dynamic";
export const metadata = privateMeta;
export default async function Page() { await requireChatGPTUser("/poliklinik"); await openRoleScreen("/poliklinik"); return <Clinic />; }
