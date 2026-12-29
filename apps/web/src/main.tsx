import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { loadWebConfig } from "./config.js";
import { initPwaInstallListeners, registerServiceWorker } from "./lib/pwa.js";
import "./index.css";

// Fail fast on malformed public API configuration.
loadWebConfig();

// Capture native PWA installation events once at app bootstrap across all routes.
initPwaInstallListeners();

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root was not found in index.html.");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Non-blocking production-only static service worker registration.
void registerServiceWorker();
