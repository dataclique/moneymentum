/// <reference types="vitest" />
import path from "path"
import tailwindcss from "@tailwindcss/vite"
import solid from "vite-plugin-solid"
import { defineConfig } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"

const stripApiPrefix = (proxyPath: string): string =>
  proxyPath.replace(/^\/api/, "")

const netStub = path.resolve(__dirname, "./src/stubs/net.ts")
const dockviewSolidPart = path.resolve(
  __dirname,
  "./src/lib/dockviewSolidPart.tsx",
)

/**
 * `multicoin-address-validator` bootstraps Buffer via bare `global`, which is
 * undefined in the browser. We cannot enable vite-plugin-node-polyfills'
 * `globals.global` (it clashes with AppKit/lit-html's `var global =
 * globalThis`), so rewrite only this package to use `globalThis`.
 *
 * The package is CJS (`module.exports`). It must stay in `optimizeDeps.include`
 * so Vite/esbuild wraps a proper ESM default export for `import WAValidator
 * from "..."`. Excluding it serves raw CJS and breaks that import.
 */
const rewriteBareGlobal = (code: string): string =>
  code.replace(/(?<![.\w$])global(?![\w$])/g, "globalThis")

const multicoinGlobalShimPlugin = {
  name: "multicoin-global-shim",
  transform(code: string, id: string) {
    if (!/[/\\]multicoin-address-validator[/\\]/.test(id)) {
      return null
    }

    return {
      code: rewriteBareGlobal(code),
      map: null,
    }
  },
}

/** Same rewrite for the dep optimizer prebundle (dev). */
const multicoinOptimizeDepsPlugin = {
  name: "multicoin-global-optimize",
  setup(build: {
    onLoad: (
      options: { filter: RegExp },
      callback: (args: { path: string }) => Promise<{
        contents: string
        loader: "js"
      }>,
    ) => void
  }) {
    build.onLoad(
      { filter: /node_modules[/\\]multicoin-address-validator[/\\].*\.js$/ },
      async args => {
        const { readFile } = await import("node:fs/promises")
        const source = await readFile(args.path, "utf8")
        return {
          contents: rewriteBareGlobal(source),
          loader: "js" as const,
        }
      },
    )
  },
}

// These WalletConnect utils ship ESM under dist/esm but only declare CJS
// "main" in package.json. Vite then serves CJS as native ESM and named
// imports like `toMiliseconds` fail at runtime.
const walletConnectEsm = (packageName: string): string =>
  path.resolve(
    __dirname,
    `node_modules/@walletconnect/${packageName}/dist/esm/index.js`,
  )

/** Dockview panel portals use `render()` (detached root). Replace SolidPart so
 * panels inherit the app owner and keep WalletProvider / QueryClient context. */
const toForwardSlash = (value: string): string => value.replaceAll("\\", "/")

const dockviewSolidContextPlugin = {
  name: "dockview-solid-context",
  enforce: "pre" as const,
  resolveId(source: string, importer: string | undefined) {
    if (importer === undefined) {
      return null
    }

    const normalizedImporter = toForwardSlash(importer)
    if (!normalizedImporter.includes("/@arminmajerie/dockview")) {
      return null
    }

    const normalizedSource = toForwardSlash(source)
    const isRelativeSolid =
      normalizedSource === "../solid" ||
      normalizedSource === "../solid.jsx" ||
      normalizedSource === "./solid" ||
      normalizedSource === "./solid.jsx"
    const isAbsoluteSolid =
      normalizedSource.endsWith("/solid.jsx") ||
      normalizedSource.endsWith("/solid")

    if (isRelativeSolid || isAbsoluteSolid) {
      return dockviewSolidPart
    }

    return null
  },
}

export default defineConfig({
  base: "/",
  plugins: [
    dockviewSolidContextPlugin,
    multicoinGlobalShimPlugin,
    solid(),
    tailwindcss(),
    // Buffer/process for ccxt. Keep `global` off so AppKit + lit-html can be
    // prebundled (`var global = globalThis` must not clash with a shim export).
    nodePolyfills({
      exclude: ["net"],
      globals: {
        Buffer: true,
        global: false,
        process: true,
      },
      protocolImports: true,
    }),
  ],
  optimizeDeps: {
    // Prebundle Effect so lazy routes do not trigger a
    // mid-navigation dep re-optimize that surfaces as
    // "Failed to fetch dynamically imported module".
    include: [
      "@reown/appkit",
      "@reown/appkit-adapter-ethers",
      "@reown/appkit/networks",
      "@walletconnect/time",
      "@walletconnect/environment",
      "@walletconnect/window-getters",
      "@walletconnect/window-metadata",
      "viem",
      "viem/accounts",
      "viem/chains",
      "@nktkas/hyperliquid",
      "multicoin-address-validator",
      "effect/Cause",
      "effect/Data",
      "effect/Effect",
      "effect/Either",
      "effect/Option",
      "effect/Runtime",
    ],
    exclude: [
      "@arminmajerie/dockview-solid",
      "@arminmajerie/dockview",
      "@arminmajerie/dockview-core",
    ],
    esbuildOptions: {
      plugins: [multicoinOptimizeDepsPlugin],
    },
  },
  resolve: {
    alias: [
      {
        find: "@",
        replacement: path.resolve(__dirname, "./src"),
      },
      // Import only one exchange instead of the ccxt barrel, which statically
      // pulls in all 100+ exchanges and defeats tree-shaking.
      {
        find: "ccxt/hyperliquid",
        replacement: path.resolve(
          __dirname,
          "node_modules/ccxt/js/src/pro/hyperliquid.js",
        ),
      },
      {
        find: "ccxt/derive",
        // Pro build adds watchOrders / authenticate for fill monitoring.
        replacement: path.resolve(
          __dirname,
          "node_modules/ccxt/js/src/pro/derive.js",
        ),
      },
      {
        find: "node:net",
        replacement: netStub,
      },
      {
        find: "net",
        replacement: netStub,
      },
      {
        find: "@walletconnect/time",
        replacement: walletConnectEsm("time"),
      },
      {
        find: "@walletconnect/environment",
        replacement: walletConnectEsm("environment"),
      },
      {
        find: "@walletconnect/window-getters",
        replacement: walletConnectEsm("window-getters"),
      },
      {
        find: "@walletconnect/window-metadata",
        replacement: walletConnectEsm("window-metadata"),
      },
      {
        find: "socks-proxy-agent",
        replacement: path.resolve(__dirname, "./src/stubs/empty.ts"),
      },
      {
        find: "http-proxy-agent",
        replacement: path.resolve(__dirname, "./src/stubs/empty.ts"),
      },
      {
        find: "https-proxy-agent",
        replacement: path.resolve(__dirname, "./src/stubs/empty.ts"),
      },
    ],
  },
  build: {
    chunkSizeWarningLimit: 6000,
    target: "esnext",
  },
  server: {
    host: "0.0.0.0",
    // Vite may open the monorepo root (workspace discovery). Without this,
    // FSEvents floods from target/, data/ CSV rewrites, and .devenv/.
    watch: {
      ignored: [
        "**/node_modules/**",
        "**/.git/**",
        path.resolve(__dirname, "../target"),
        path.resolve(__dirname, "../data"),
        path.resolve(__dirname, "../.devenv"),
        path.resolve(__dirname, "../crates"),
        path.resolve(__dirname, "../src"),
        path.resolve(__dirname, "../tests"),
      ],
    },
    proxy: {
      "/hl-testnet": {
        target: "https://api.hyperliquid-testnet.xyz",
        changeOrigin: true,
        secure: true,
        timeout: 60_000,
        proxyTimeout: 60_000,
        rewrite: (proxyPath: string) => proxyPath.replace(/^\/hl-testnet/, ""),
      },
      "/hl": {
        target: "https://api.hyperliquid.xyz",
        changeOrigin: true,
        secure: true,
        timeout: 60_000,
        proxyTimeout: 60_000,
        rewrite: (proxyPath: string) => proxyPath.replace(/^\/hl/, ""),
      },
      "/derive-api-demo": {
        target: "https://api-demo.lyra.finance",
        changeOrigin: true,
        timeout: 60_000,
        proxyTimeout: 60_000,
        rewrite: (proxyPath: string) =>
          proxyPath.replace(/^\/derive-api-demo/, ""),
        secure: true,
      },
      "/derive-api": {
        target: "https://api.lyra.finance",
        changeOrigin: true,
        timeout: 60_000,
        proxyTimeout: 60_000,
        rewrite: (proxyPath: string) => proxyPath.replace(/^\/derive-api/, ""),
        secure: true,
      },
      "/derive-rpc-demo": {
        target: "https://testnet-rpc.derive.xyz",
        changeOrigin: true,
        rewrite: (proxyPath: string) =>
          proxyPath.replace(/^\/derive-rpc-demo/, ""),
        secure: true,
      },
      "/derive-rpc": {
        target: "https://rpc.derive.xyz",
        changeOrigin: true,
        rewrite: (proxyPath: string) => proxyPath.replace(/^\/derive-rpc/, ""),
        secure: true,
      },
      "/api/hyperliquid": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      "/api/derive": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      "/api/candles": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      "/api/quant": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      "/api/beta": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      "/api/factors": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      "/api/portfolio": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      "/api/performance": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: stripApiPrefix,
      },
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/candles": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
    },
  },
  test: {
    globals: true,
    environment: "happy-dom",
    setupFiles: "./src/test/setup.ts",
    css: true,
    server: {
      deps: {
        // vite-plugin-solid externalizes Solid; inlining it as well loads a
        // second reactive runtime when components import Kobalte primitives.
        inline: [
          /@solidjs/,
          /@kobalte/,
          /@tanstack/,
          /@arminmajerie\/dockview-solid/,
          /@arminmajerie\/dockview/,
          /@arminmajerie\/dockview-core/,
        ],
      },
    },
  },
})
