import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** Built for deploy/cloudflare, where the app runs in a Durable Object instead of on a computer. */
const cloudflare = process.env.PRISMGEO_TARGET === "cloudflare";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Code style is checked by `pnpm lint` (and CI); repeating it in every build only prints warnings
  // that read like failures to someone installing PrismGEO
  eslint: { ignoreDuringBuilds: true },
  // The monorepo root, so file tracing does not guess from lockfiles found further up
  outputFileTracingRoot: root,
  // Playwright is loaded from node_modules at runtime, never bundled
  serverExternalPackages: cloudflare ? [] : ["playwright", "playwright-core"],
  // The app ships no optimized images; turning the optimizer off removes the /_next/image attack surface
  images: { unoptimized: true },
  poweredByHeader: false,
  // Never inside a frame: on this computer the dashboard needs no login, so another site could
  // otherwise show it invisibly and have someone click its buttons
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
  // Pages merged into others keep working at their old URLs
  async redirects() {
    return [
      { source: "/sov", destination: "/visibility", permanent: false },
      { source: "/competitors", destination: "/visibility", permanent: false },
      { source: "/fan-out", destination: "/responses", permanent: false },
      { source: "/brand", destination: "/settings", permanent: false },
    ];
  },
  transpilePackages: ["@prismgeo/db", "@prismgeo/core", "@prismgeo/crawler", "@prismgeo/mcp"],
  // Still needed: serverExternalPackages does not cover imports from the transpiled workspace packages
  webpack: (config, { isServer, webpack }) => {
    if (isServer && cloudflare) {
      // Bundle a stand-in instead of the browser package. Next.js would otherwise leave it external
      // (node:sqlite and node:child_process get theirs in deploy/cloudflare/wrangler.jsonc)
      const browser = /^playwright(-core)?$/;
      const externals = [config.externals].flat().filter(Boolean);
      config.externals = externals.map((e) => (typeof e === "function" ? async (ctx) => (browser.test(ctx.request ?? "") ? undefined : e(ctx)) : e));
      config.plugins.push(new webpack.NormalModuleReplacementPlugin(browser, path.join(root, "deploy/cloudflare/stubs/playwright.ts")));
    } else if (isServer) config.externals = [...(config.externals || []), "playwright", "playwright-core"];
    return config;
  },
};

export default nextConfig;
