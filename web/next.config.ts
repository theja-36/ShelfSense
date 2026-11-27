import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // CJ alert addresses end in a per-connection token: keep them out of the development request log.
  logging: { incomingRequests: { ignore: [/\/api\/webhooks\//] } },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
