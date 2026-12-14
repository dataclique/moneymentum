import solid from "vite-plugin-solid"
import { defineConfig } from "vite"

export default defineConfig({
  root: "pear",
  plugins: [solid()],
  build: { outDir: "../dist/pear", emptyOutDir: true },
})
