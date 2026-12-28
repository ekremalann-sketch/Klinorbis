import { requireChatGPTUser } from "../chatgpt-auth";
import { privateMeta } from "../../lib/seo";
import { openRoleScreen } from "../screen-access";
import WorklistScreen from "../clinical/worklist";

export const dynamic = "force-dynamic";
export const metadata = privateMeta;
export default async function Page() { await requireChatGPTUser("/laboratuvar"); await openRoleScreen("/laboratuvar"); return <WorklistScreen screen="laboratuvar" />; }
