import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  logging: false,
  cacheComponents: true,
  partialPrefetching: true,
  headers() {
    const baseline = {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "Strict-Transport-Security", value: "max-age=15552000" },
      ],
    };
    const csp = [
      "default-src 'self'",
      // shortcut: unsafe-inline preserves Next 16 cacheComponents/PPR shells; use nonces only after opting out of PPR.
      `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
      "style-src 'self' 'unsafe-inline' https:",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https:",
      // Dashboard fetches (including replay chunks and research images) use same-origin API routes.
      "connect-src 'self'",
      "media-src 'self' blob: https:",
      "worker-src 'self' blob:",
      // Arbitrary HTTPS prototypes must render; this also permits any HTTPS frame destination.
      "frame-src 'self' blob: https:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self' https://accounts.google.com",
      "frame-ancestors 'none'",
    ].join("; ");
    // Explicit page scopes keep third-party participants, snippets and APIs embeddable.
    const dashboard = ["/", "/login", "/admin/:path*", "/projects/:path*", "/research/:path*"].map((source) => ({
      source,
      headers: [
        { key: "Content-Security-Policy", value: csp },
        { key: "X-Frame-Options", value: "DENY" },
      ],
    }));
    // A report link is a secret: it must not travel as a referrer nor end up in a search engine.
    const reports = {
      source: "/r/:path*",
      headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
      ],
    };
    // Public embeds use project tokens; admin APIs and cookies stay outside CORS.
    return [baseline, ...dashboard, reports, { source: '/share/:path*', headers: [
      { key: 'Referrer-Policy', value: 'no-referrer' }, { key: 'Cache-Control', value: 'no-store' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
    ] }, ...["/api/ingest", "/api/sessions", "/api/sessions/:id/finish", "/api/sessions/:id/tasks", "/api/replay", "/api/replay/withdraw"].map((source) => ({
      source,
      headers: [
        { key: "Access-Control-Allow-Origin", value: "*" },
        { key: "Access-Control-Allow-Methods", value: source === "/api/ingest" ? "GET, POST, OPTIONS" : "POST, OPTIONS" },
        { key: "Access-Control-Allow-Headers", value: "Content-Type, x-project-token, Authorization, x-session-credential, x-moderator-token" },
      ],
    }))];
  },
  turbopack: {
    root: __dirname,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
