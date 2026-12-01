import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

function App() {
  return (
    <main>
      <h1>EduHarness</h1>
      <p>Day 0 baseline</p>
    </main>
  );
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("missing #root mount element");

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
