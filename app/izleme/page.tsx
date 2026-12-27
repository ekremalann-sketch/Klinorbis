import { requireChatGPTUser } from "../chatgpt-auth";
import { privateMeta } from "../../lib/seo";
import ChainTracker from "./chain-tracker";

export const dynamic = "force-dynamic";
export const metadata = {
  ...privateMeta,
  title: "Çağrı & Süreç İzleme Merkezi · KLINORBIS",
};

export default async function Page() {
  await requireChatGPTUser("/izleme");
  return <ChainTracker />;
}
