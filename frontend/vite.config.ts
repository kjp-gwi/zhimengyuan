import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  base: "/zhimengyuan/zhimengyuan-studio/",
  build: {
    outDir: path.resolve(__dirname, "../public/zhimengyuan-studio"),
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      input: path.resolve(__dirname, "src/main.tsx"),
      output: {
        entryFileNames: "zhimengyuan-studio.js",
        assetFileNames: (info) =>
          info.name && info.name.endsWith(".css") ? "zhimengyuan-studio.css" : "assets/[name]-[hash][extname]",
      },
    },
  },
});
