import { Suspense, type ReactNode } from "react";
import { CompanyContextProvider, CompanyContextControl, CompanyContextLink } from "./company-context";
import { LockKeyhole, ShieldCheck, TriangleAlert, FlaskConical } from "lucide-react";
import { assertEmissionConfiguration, readEmissionsEnabled } from "@/adapters/arca/emissions";
import { resolveExplicitArcaEnvironment } from "@/lib/emission/presentation-environment";
import { auth } from "@/auth";
import LogoutButton from "./logout-button";
import AppNavigation, { CurrentPageContext, MobileNavigation } from "./app-navigation";

export const dynamic = "force-dynamic";

function billingStatus() {
  if (!readEmissionsEnabled()) return { label: "Facturación desactivada", tone: "paused", Icon: LockKeyhole };
  try {
    assertEmissionConfiguration();
  } catch {
    return { label: "Facturación bloqueada por configuración", tone: "warning", Icon: TriangleAlert };
  }
  return process.env.ARCA_ENV === "production"
    ? { label: "Facturación real habilitada", tone: "live", Icon: TriangleAlert }
    : { label: "Facturación de prueba habilitada", tone: "test", Icon: FlaskConical };
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await auth();
  const email = session?.user?.email ?? "";
  const initials = email.slice(0, 2).toLocaleUpperCase("es-AR") || "F";
  const environment = resolveExplicitArcaEnvironment(process.env);
  const billing = billingStatus();

  return <Suspense><CompanyContextProvider><div className="app-shell">
    <a className="skip-link" href="#workspace-content">Ir al contenido</a>
    <aside className="sidebar">
      <CompanyContextLink className="brand" href="/" aria-label="Facturly, inicio">facturly</CompanyContextLink>
      <div className="workspace-identity"><span className="workspace-icon"><ShieldCheck size={18} aria-hidden="true" /></span><div><strong>Espacio de trabajo</strong><small>Gestión de comprobantes</small></div></div>
      <AppNavigation />
      <div className="sidebar-footer"><div className="user-profile"><span className="user-avatar" aria-hidden="true">{initials}</span><div><strong>Tu cuenta</strong><small>{email || "Sesión iniciada"}</small></div></div><LogoutButton /></div>
    </aside>
    <div className="app-main">
      <header className="topbar">
        <div className="topbar-context"><MobileNavigation /><CurrentPageContext /></div>
        <div className="topbar-actions">
          <div className="fiscal-status" role="group" aria-label="Configuración fiscal del servidor">
            <span className={environment === "production" ? "environment environment-production" : "environment"}>
              <span aria-hidden="true" />
              {environment === "production" ? "ARCA Producción" : environment === "homologacion" ? "ARCA Homologación" : "ARCA sin configurar"}
            </span>
            <span className={"billing-status billing-" + billing.tone}>
              <billing.Icon size={14} aria-hidden="true" />{billing.label}
            </span>
          </div>
          <span className="topbar-user" aria-label={email ? "Cuenta: " + email : "Cuenta activa"}>{initials}</span>
        </div>
      </header>
      <CompanyContextControl />
      <div id="workspace-content" tabIndex={-1}>{children}</div>
    </div>
  </div></CompanyContextProvider></Suspense>;
}
