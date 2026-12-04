import { defineConfig } from 'vitest/config'
import path from 'node:path'

// 真实模型端到端 LoCoMo 抽测配置(边界 4):不进入默认 npm run verify,按需通过 npm run eval:locomo:e2e 运行
export default defineConfig({
  resolve: {
    alias: { '@shared': path.resolve(__dirname, '../../src/shared') }
  },
  test: {
    environment: 'node',
    include: ['tests/eval/**/*.e2e.ts'],
    testTimeout: 180_000
  }
})
