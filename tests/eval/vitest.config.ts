import { defineConfig } from 'vitest/config'
import path from 'node:path'

// 独立离线评测配置(P2-8):不进入默认 npm run test / npm run verify,按需通过 npm run eval:locomo 运行
export default defineConfig({
  resolve: {
    alias: { '@shared': path.resolve(__dirname, '../../src/shared') }
  },
  test: {
    environment: 'node',
    include: ['tests/eval/**/*.eval.ts']
  }
})
