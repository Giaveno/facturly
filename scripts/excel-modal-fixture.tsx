import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import Link from "next/link";
import { CompanyContextControl, CompanyContextProvider } from "../src/app/(app)/company-context";
import ImportForm from "../src/app/(app)/invoice-import/import-form";
import "../src/app/globals.css";

const clients = [
  { id: "11111111-1111-4111-8111-111111111111", razonSocial: "Empresa A sintética", cuit: "20123456786" },
  { id: "22222222-2222-4222-8222-222222222222", razonSocial: "Empresa B sintética", cuit: "20123456786" },
];

function Fixture() {
  useEffect(() => { document.getElementById("root")?.setAttribute("data-fixture-ready", "true"); }, []);
  return <CompanyContextProvider>
    <header className="topbar"><strong>Prueba sintética · sin servicios fiscales</strong><nav aria-label="Destinos sintéticos"><Link href={`/invoice-import?clientId=${clients[0]?.id}`}>Empresa A sintética</Link> · <Link href={`/invoice-import?clientId=${clients[1]?.id}`}>Empresa B sintética</Link></nav></header>
    <CompanyContextControl />
    <ImportForm clients={clients} />
  </CompanyContextProvider>;
}

const root = document.getElementById("root");
if (!root) throw new Error("Fixture root missing");
createRoot(root).render(<Fixture />);
