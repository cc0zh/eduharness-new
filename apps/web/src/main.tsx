import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LessonDesk } from "./lesson/LessonDesk";
import "katex/dist/katex.min.css";
import "./styles.css";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("missing #root mount element");

createRoot(rootElement).render(
  <StrictMode>
    <LessonDesk />
  </StrictMode>,
);
