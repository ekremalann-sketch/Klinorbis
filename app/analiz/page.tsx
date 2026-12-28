import { requireChatGPTUser } from "../chatgpt-auth";
import { privateMeta } from "../../lib/seo";
import { openRoleScreen } from "../screen-access";
import Stats from "../clinical/stats";

export const dynamic = "force-dynamic";
export const metadata = privateMeta;
export default async function Page() { await requireChatGPTUser("/analiz"); await openRoleScreen("/analiz"); return <Stats />; }
