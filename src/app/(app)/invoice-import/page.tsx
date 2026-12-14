import React from "react";
import { getDb } from "@/lib/db/client";
import { clients } from "@/lib/db/schema";
import ImportForm from "./import-form";
export const dynamic = "force-dynamic";
export default async function InvoiceImportPage({ searchParams }: { searchParams?: Promise<{ clientId?: string | string[] }> }) {
  const companies = await getDb().select({ id: clients.id, razonSocial: clients.razonSocial, cuit: clients.cuit }).from(clients).orderBy(clients.razonSocial, clients.id);
  const query = await searchParams;
  return <ImportForm clients={companies} initialClientId={query?.clientId} />;
}
