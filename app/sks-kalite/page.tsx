import { requireChatGPTUser } from "../chatgpt-auth";
import { privateMeta } from "../../lib/seo";
import SksPanel from "./sks-panel";

export const dynamic = "force-dynamic";
export const metadata = {
  ...privateMeta,
  title: "SKS Periyodik Kontroller, Tıbbi Atık & Kalite · KLINORBIS",
};

export default async function Page() {
  await requireChatGPTUser("/sks-kalite");
  return <SksPanel />;
}
