"use client";
import Link from "next/link";
import { FileView } from "../clinical/file-view";
import { Empty, Page } from "../clinical/ui";
import { useQueryParam } from "../use-query";

export default function PatientFilePage() {
  const reference = useQueryParam("ziyaret"), tab = useQueryParam("sekme");
  return <Page path="/hastalar" title="Hasta dosyası" actions={<Link className="wk-secondary" href="/hastalar">Hasta listesi</Link>}>
    {reference ? <FileView key={`${reference}:${tab}`} reference={reference} initial={tab || "ozet"} onTab={(next) => window.history.replaceState(null, "", `/hasta-dosyasi?ziyaret=${reference}&sekme=${next}`)} /> : <Empty>Hasta listesinden bir ziyaret seçin.</Empty>}
  </Page>;
}
