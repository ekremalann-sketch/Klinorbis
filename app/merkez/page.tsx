import { requireChatGPTUser } from "../chatgpt-auth";
import Dashboard from "../dashboard";
import { openRoleScreen } from "../screen-access";
import { privateMeta } from "../../lib/seo";
export const metadata=privateMeta;
export const dynamic="force-dynamic";
export default async function Page(){await requireChatGPTUser("/merkez");await openRoleScreen("/merkez");return <Dashboard initialView="dashboard"/>;}
