import { execSync } from 'node:child_process';
import type { NextConfig } from 'next';

function resolveLocalGitSha(): string {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'local';
  }
}

const nextConfig: NextConfig = {
  transpilePackages: ['@a11yscope/shared'],
  env: {
    NEXT_PUBLIC_APP_VERSION: process.env.NEXT_PUBLIC_APP_VERSION || '0.1.0',
    NEXT_PUBLIC_APP_COMMIT: process.env.NEXT_PUBLIC_APP_COMMIT || resolveLocalGitSha(),
  },
};

export default nextConfig;
