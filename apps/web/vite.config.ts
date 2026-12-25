import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

export default defineConfig(({ mode }) => {
  if (mode === "production" && process.env.NODE_ENV === undefined) {
    process.env.NODE_ENV = "production";
  }
  const userNodeEnv = process.env.VITE_USER_NODE_ENV;
  const env = loadEnv(mode, projectRoot, ["VITE_", "WEB_PORT"]);
  if (userNodeEnv === undefined) {
    delete process.env.VITE_USER_NODE_ENV;
  }
  const apiTarget = new URL(env.VITE_API_URL || "http://localhost:3000");
  const wsTarget = new URL(env.VITE_WS_URL || "ws://localhost:3000/ws");

  return {
    envDir: projectRoot,
    envFile: false,
    define: {
      "import.meta.env.VITE_API_URL": JSON.stringify(env.VITE_API_URL || ""),
      "import.meta.env.VITE_WS_URL": JSON.stringify(env.VITE_WS_URL || ""),
    },
    plugins: [
      react(),
      VitePWA({
        registerType: "autoUpdate",
        manifest: {
          name: "Krikbuzz Live",
          short_name: "Krikbuzz",
          description: "Real-time cricket match centre",
          theme_color: "#0b1220",
          background_color: "#0b1220",
          display: "standalone",
          start_url: "/",
          icons: [
            {
              src: "/pwa-icon.svg",
              sizes: "any",
              type: "image/svg+xml",
              purpose: "any",
            },
          ],
        },
      }),
    ],
    server: {
      port: Number(process.env.WEB_PORT ?? env.WEB_PORT ?? 5173),
      proxy: {
        "/api": {
          target: apiTarget.origin,
          changeOrigin: true,
        },
        "/ws": {
          target: wsTarget.origin,
          ws: true,
        },
      },
    },
  };
});
