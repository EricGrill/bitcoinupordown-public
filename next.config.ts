import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["opentimestamps", "web-push"],
  // Files read at runtime, which the standalone build does not always find by itself.
  outputFileTracingIncludes: {
    "/*": ["./src/content/blog/**/*", "./assets/fonts/**/*"],
  },
};

export default nextConfig;
