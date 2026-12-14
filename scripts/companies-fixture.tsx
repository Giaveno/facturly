import React from "react";
import { createRoot } from "react-dom/client";
import ClientsPage from "../src/app/(app)/clients/page";
import "../src/app/globals.css";

async function render() {
  const element = document.getElementById("root");
  if (!element) throw new Error("Companies fixture root is missing");
  createRoot(element).render(<div className="app-main">{await ClientsPage()}</div>);
}

void render();
