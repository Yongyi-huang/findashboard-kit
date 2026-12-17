import type { NextConfig } from 'next';
import path from 'node:path';

/**
 * 项目根目录。
 * 机器上若存在上层目录的 package-lock.json（例如用户主目录），Next 会把它误判为
 * workspace root，导致 output file tracing 扫描整个上层目录、构建变慢且产物错位。
 * 显式钉死 root，不依赖自动推断。
 */
const projectRoot = path.resolve(import.meta.dirname);

const nextConfig: NextConfig = {
  turbopack: {
    root: projectRoot,
  },
  outputFileTracingRoot: projectRoot,
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;
