import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { StudioApp } from "./App";
import "./studio.css";

function mountStudio() {
  let rootEl = document.getElementById("zhimengyuan-studio-root");
  if (!rootEl) {
    rootEl = document.createElement("div");
    rootEl.id = "zhimengyuan-studio-root";
    document.body.appendChild(rootEl);
  }
  // The lazy loader dispatches its open event immediately after import resolves.
  flushSync(() => createRoot(rootEl).render(
    <React.StrictMode>
      <StudioApp />
    </React.StrictMode>,
  ));
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountStudio, { once: true });
} else {
  mountStudio();
}
