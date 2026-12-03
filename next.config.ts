import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["esptool-js"],
  outputFileTracingIncludes: {
    "/changelog": ["./docs/changelog.md"],
  },
  async rewrites() {
    return {
      // Firmware parts come from a Pages API route so they keep Content-Length (see that file).
      // Only *.bin, so /firmware/<product>/<version>/notes stays with its App Router route.
      beforeFiles: [
        {
          source: "/firmware/:product/:version/:name([^/]+\\.bin)",
          destination: "/api/firmware-part/:product/:version/:name",
        },
      ],
    };
  },
};

export default nextConfig;
