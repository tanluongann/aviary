import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [
    react(),
    {
      // `/admin` is the browser address; Vite's dev server serves the admin.html entry for it.
      name: "aviary-admin-route",
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url === "/admin" || req.url?.startsWith("/admin?")) {
            req.url = `/admin.html${req.url.slice("/admin".length)}`;
          }
          next();
        });
      },
    },
  ],
  build: {
    rollupOptions: {
      input: {
        app: fileURLToPath(new URL("./index.html", import.meta.url)),
        admin: fileURLToPath(new URL("./admin.html", import.meta.url)),
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    // CI runs the suite alongside a build; a reactive test can take several seconds under load.
    testTimeout: 15_000,
  },
});
