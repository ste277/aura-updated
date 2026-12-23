const { applyPalmistryExclusion } = require('./palmistry-build-exclusion');
const { applyPalmImageInputExclusion } = require('./palm-image-input-build-exclusion');
const { applyNumerologyExclusion } = require('./numerology-build-exclusion');
const { applyStyleExclusion } = require('./style-build-exclusion');
const { applyWisdomExclusion } = require('./wisdom-build-exclusion');
const { mcpRemoteBuildFlag } = require('./mcpRemoteBuild');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // AURA-MCP-STG-01 (D5): '' in every build except a staging-remote build of the pinned aura-staging
  // project (mcpRemoteBuild.js). Inlined, so the OAuth routes stay dead code in Production builds (F15).
  env: { AURA_MCP_REMOTE_BUILD: mcpRemoteBuildFlag(process.env) },
  // Self-contained server bundle for the Docker image (deploy/Dockerfile) —
  // copies only the files the server actually needs instead of node_modules.
  output: 'standalone',
  // Keep the hot-reload output isolated from production builds.
  distDir: process.env.NODE_ENV === 'development' ? '.next-dev' : '.next',
  // The packages/ folder lives outside apps/web (monorepo layout), so Next
  // needs to be told to transpile those workspace-relative imports too.
  experimental: {
    externalDir: true,
    // AURA-MCP-STG-03-FIX-02 (F-4): oidc-provider keys its storage adapter by
    // model CLASS NAME. Server minification of the App Router bundle (/api/mcp)
    // made those classes anonymous, so that copy looked tokens up under the
    // wrong model name and refused every token the Pages /oauth route had
    // issued. Only a remote build (staging-remote, or the opted-in
    // production-remote) runs the authorization server, so only those builds
    // skip server minification; every other build (ordinary Production
    // included) keeps Next's default (true) and is unchanged.
    // authorizationServer.ts also refuses to start if the names were altered.
    serverMinification: mcpRemoteBuildFlag(process.env) === '',
    // AURA-MCP-02-I2a-R1 F15: the local OAuth module is only reachable behind
    // a literal NODE_ENV !== 'production' block, so no production chunk
    // contains it; this also keeps the file tracer from copying its source
    // into server/standalone output.
    outputFileTracingExcludes: {
      // AURA-WISDOM-05: webpack swaps this module for its stand-in, but the tracer follows the original import.
      '*': ['./lib/mcpLocalOAuth.ts', './lib/wisdomReading.ts'],
    },
  },
  // AURA-MCP-02-I2a: public OAuth paths -> the Pages API mount
  // (pages/api/oauth/[...oidc].ts). That route answers 404 unless the local
  // development gate (lib/mcpAuthGate.ts) allows it, so in Production these
  // rewrites lead to a 404 exactly like a missing route.
  async rewrites() {
    return [
      { source: '/.well-known/oauth-authorization-server', destination: '/api/oauth/.well-known/oauth-authorization-server' },
      { source: '/.well-known/openid-configuration', destination: '/api/oauth/.well-known/openid-configuration' },
      { source: '/oauth/:path*', destination: '/api/oauth/oauth/:path*' },
    ];
  },
  // AURA-PALM-01-P1: production builds exclude unapproved Palmistry content
  // entirely (see palmistry-build-exclusion.js). `next dev` is unaffected.
  // AURA-PALM-G5-I1-R2: palm IMAGE INPUT (upload UI, on-device pipeline,
  // MediaPipe) is excluded from every production build independently of the
  // content approval (see palm-image-input-build-exclusion.js).
  webpack(config, { dev, webpack }) {
    // AURA-NUM-C3 (53025): production builds withhold the generated numerology interpretations while the
    // numerology review gate is not APPROVED (see numerology-build-exclusion.js). `next dev` is unaffected.
    // AURA-STYLE-BUNDLE-01: likewise for Personal Style content while its review gate is not APPROVED
    // (see style-build-exclusion.js).
    // AURA-WISDOM-05: no production build contains the development-only Wisdom reading (see wisdom-build-exclusion.js).
    const gated = applyStyleExclusion(applyNumerologyExclusion(applyPalmImageInputExclusion(applyPalmistryExclusion(config, { dev, webpack }), { dev, webpack }), { dev, webpack }), { dev, webpack });
    return applyWisdomExclusion(gated, { dev, webpack });
  },
};

module.exports = nextConfig;
