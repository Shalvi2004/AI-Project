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
        strategies: "injectManifest",
        srcDir: "src",
        filename: "sw.ts",
        registerType: "prompt",
        injectManifest: {
          globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
        },
        manifest: {
          name: "Krikbuzz Live",
          short_name: "Krikbuzz",
          id: "/",
          description: "Real-time cricket match centre",
          theme_color: "#0b1220",
          background_color: "#0b1220",
          display: "standalone",
          start_url: "/",
          icons: [
            {
              src: "/icons/pwa-192.png",
              sizes: "192x192",
              type: "image/png",
              purpose: "any",
            },
            {
              src: "/icons/pwa-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "any",
            },
            {
              src: "/icons/pwa-maskable-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "maskable",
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
