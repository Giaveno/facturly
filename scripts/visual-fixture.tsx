import FiscalControlPage from "../src/app/(app)/control-fiscal/page";
import React from "react";
import { createRoot } from "react-dom/client";
import AppLayout from "../src/app/(app)/layout";
import Home from "../src/app/(app)/page";
import ImportForm from "../src/app/(app)/invoice-import/import-form";
import { ReservedAttempts } from "../src/app/(app)/invoices/reserved-attempts";
import ClientsPage from "../src/app/(app)/clients/page";
import InvoicesPage from "../src/app/(app)/invoices/page";
import ReportsPage from "../src/app/(app)/reports/page";
import DashboardPage from "../src/app/(app)/dashboard/page";
import CredentialsPage from "../src/app/(app)/credentials/page";
import EmissionPage from "../src/app/(app)/emission/page";
import LookupPage from "../src/app/(app)/cuit-lookup/page";
import ReviewPage from "../src/app/(app)/review/page";
import LoginPage from "../src/app/login/page";
import "../src/app/globals.css";
import invoiceStyles from "../src/app/(app)/invoices/invoices.module.css";

const pages: Record<string, () => Promise<React.JSX.Element>> = {
  "/": Home,
  "/invoice-import": async () => <ImportForm clients={[
    { id: "00000000-0000-4000-8000-000000001000", razonSocial: "Empresa de prueba visual", cuit: "30710145764" },
    { id: "00000000-0000-4000-8000-000000001001", razonSocial: "Servicios del Sur", cuit: "30710145764" },
  ]} />,
  "/invoice-actions": async () => <main className={`page-content ${invoiceStyles.page}`}><h1>Reservas sintéticas</h1><ReservedAttempts enabled rows={[
    { invoiceId: "synthetic-eligible", status: "EMITTING", cuit: "20123456786", ptoVta: 1, cbteTipo: 11, cbteNro: 1, importeTotalCentavos: 100, canConsult: true },
    { invoiceId: "synthetic-disabled", status: "EMITTING", cuit: "20123456786", ptoVta: 1, cbteTipo: 11, cbteNro: 2, importeTotalCentavos: 100, canConsult: false },
  ]} /></main>,
  "/control-fiscal": async () => <FiscalControlPage />,
  "/clients": ClientsPage,
  "/invoices": () => InvoicesPage({ searchParams: Promise.resolve(Object.fromEntries(new URLSearchParams(window.location.search))) }),
  "/reports": () => ReportsPage({ searchParams: Promise.resolve(Object.fromEntries(new URLSearchParams(window.location.search))) }),
  "/dashboard": () => DashboardPage({ searchParams: Promise.resolve(Object.fromEntries(new URLSearchParams(window.location.search))) }),
  "/credentials": CredentialsPage,
  "/emission": EmissionPage,
  "/cuit-lookup": LookupPage,
  "/review": ReviewPage,
};

async function render() {
  const element = document.getElementById("root");
  if (!element) throw new Error("Visual fixture root is missing");
  const route = pages[window.location.pathname];
  const content = window.location.pathname === "/login" ? <LoginPage /> : await AppLayout({ children: await (route ?? Home)() });
  createRoot(element).render(content);
}

void render();
