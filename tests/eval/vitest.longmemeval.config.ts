import { defineConfig } from 'vitest/config'
import path from 'node:path'

// LongMemEval-V1 端到端评测配置:不进入默认 npm run verify,按需通过 npm run eval:longmemeval(:dev) 运行
export default defineConfig({
  resolve: {
    alias: { '@shared': path.resolve(__dirname, '../../src/shared') }
  },
  test: {
    environment: 'node',
    include: ['tests/eval/longmemeval.e2e.ts'],
    testTimeout: 1_800_000
  }
})
