import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  serverExternalPackages: ['better-sqlite3'],
  // Don't let `next dev` generate AGENTS.md; CLAUDE.md carries the Next.js guidance.
  // Both are needed: each writes its own block to the file.
  agentRules: false,
  // Inlined into the browser bundle, which can't read VERCEL itself
  env: { ON_VERCEL: process.env.VERCEL ? '1' : '' },
  experimental: {
    agentUpgrade: false,
    serverActions: {
      // Default is 1mb: too small for a whole-backup importTasks call or a long
      // description. Images go through /api/upload, so this is only text.
      bodySizeLimit: '20mb',
    },
    // proxy.ts makes Next buffer every request body, cut at 10 MB by default,
    // which would truncate 100 MB uploads and 20 MB actions before they arrive
    proxyClientMaxBodySize: '110mb',
  },
  // A framed page could be clicked into deleting tasks. proxy.ts's CSP blocks framing too; this
  // also covers the responses it doesn't add one to. /api/uploads sets its own.
  async headers() {
    return [
      {
        source: '/:path((?!uploads/|api/uploads/).*)',
        headers: [{ key: 'X-Frame-Options', value: 'DENY' }],
      },
    ]
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: '/uploads/:path*',
          destination: '/api/uploads/:path*',
        },
      ],
    }
  },
}

export default nextConfig
