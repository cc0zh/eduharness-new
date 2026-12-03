import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwind()],
  envDir: false,
  server: {
    proxy: { "/api": process.env.EDUHARNESS_API_ORIGIN ?? "http://127.0.0.1:3000" },
  },
});
