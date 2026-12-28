import { requireChatGPTUser } from "../chatgpt-auth";
import { privateMeta } from "../../lib/seo";
import { openRoleScreen } from "../screen-access";
import Intake from "../clinical/intake";

export const dynamic = "force-dynamic";
export const metadata = privateMeta;
export default async function Page() { await requireChatGPTUser("/kabul"); await openRoleScreen("/kabul"); return <Intake />; }
