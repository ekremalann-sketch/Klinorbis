import { requireChatGPTUser } from "../chatgpt-auth";
import { privateMeta } from "../../lib/seo";
import VisitFlow from "./visit-flow";

export const dynamic = "force-dynamic";
export const metadata = privateMeta;
export default async function Page() { await requireChatGPTUser("/hasta-akisi"); return <VisitFlow />; }
