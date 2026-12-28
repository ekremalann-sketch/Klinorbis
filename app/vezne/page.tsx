import { requireChatGPTUser } from "../chatgpt-auth";
import { privateMeta } from "../../lib/seo";
import { openRoleScreen } from "../screen-access";
import Cash from "../clinical/cash";

export const dynamic = "force-dynamic";
export const metadata = privateMeta;
export default async function Page() { await requireChatGPTUser("/vezne"); await openRoleScreen("/vezne"); return <Cash />; }
