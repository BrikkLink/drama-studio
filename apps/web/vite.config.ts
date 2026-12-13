import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Cible de l'API pour le serveur de dev / preview (surcharge possible : API_PROXY=http://localhost:3002).
const api = process.env.API_PROXY ?? "http://localhost:3001";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, host: true, proxy: { "/api": api } },
  preview: { port: 4173, proxy: { "/api": api } },
});
