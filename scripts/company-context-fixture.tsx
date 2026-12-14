import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { usePathname } from "next/navigation";
import { CompanyContextControl, CompanyContextLink, CompanyContextProvider } from "../src/app/(app)/company-context";
import AppNavigation, { MobileNavigation } from "../src/app/(app)/app-navigation";
import UploadForm from "../src/app/upload-form";
import ImportForm from "../src/app/(app)/invoice-import/import-form";
import "../src/app/globals.css";

const clients = [
  { id: "11111111-1111-4111-8111-111111111111", razonSocial: "Empresa A sintética", cuit: "20123456786" },
  { id: "22222222-2222-4222-8222-222222222222", razonSocial: "Empresa B sintética", cuit: "20123456786" },
];
function Fixture() {
  const pathname = usePathname();
  useEffect(() => { document.getElementById("root")?.setAttribute("data-fixture-ready", "true"); }, []);
  return <CompanyContextProvider><div className="app-shell"><aside className="sidebar"><CompanyContextLink className="brand" href="/" aria-label="Facturly, inicio">facturly</CompanyContextLink><AppNavigation /></aside><div className="app-main"><header className="topbar"><MobileNavigation /><strong>Prueba sintética sin servicios fiscales</strong></header><CompanyContextControl />{pathname === "/" ? <UploadForm clients={clients} batches={clients.map((client, index) => ({ id: `synthetic-batch-${index}`, clientId: client.id, name: `Lote ${index ? "B" : "A"}`, closed: false }))} /> : pathname === "/invoice-import" ? <ImportForm clients={clients} /> : <main className="page-content">Destino sintético: {pathname}</main>}</div></div></CompanyContextProvider>;
}
const root = document.getElementById("root");
if (!root) throw new Error("Fixture root missing");
createRoot(root).render(<Fixture />);
