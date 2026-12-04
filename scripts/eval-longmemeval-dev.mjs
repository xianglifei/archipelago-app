// 复用本机已登录的群岛账号(海域通道 + safeStorage 内存解密,令牌绝不落盘或打印)跑 LongMemEval-V1 端到端评测
// 用法: LME_DATASET=oracle LME_PER_TYPE=2 npm run eval:longmemeval:dev
//      LME_DATASET=s LME_PER_TYPE=10 LME_ABS=6 npm run eval:longmemeval:dev
import { app, safeStorage } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

app.setName('群岛')
app.dock?.hide()

function resolveSession() {
  const appSupport = app.getPath('appData')
  for (const dirName of ['群岛', 'archipelago']) {
    const root = join(appSupport, dirName)
    const curFile = join(root, 'current.json')
    if (!existsSync(curFile)) continue
    try {
      const { accountId } = JSON.parse(readFileSync(curFile, 'utf-8'))
      if (!accountId) continue
      const sessFile = join(root, 'accounts', accountId, 'sea-session.json')
      if (!existsSync(sessFile)) continue
      const stored = JSON.parse(readFileSync(sessFile, 'utf-8'))
      const token = stored.tokenPlain
        ? stored.tokenEnc
        : safeStorage.isEncryptionAvailable()
          ? safeStorage.decryptString(Buffer.from(stored.tokenEnc, 'base64'))
          : ''
      if (token) return { dirName, email: stored.account?.email || accountId, token }
    } catch {
      // 继续尝试下一个目录
    }
  }
  return null
}

app.whenReady().then(() => {
  const sess = resolveSession()
  if (!sess) {
    console.error('[eval:longmemeval:dev] 未在本机找到已登录且可解密的群岛会话，请先启动一次群岛并登录账号。')
    app.exit(1)
    return
  }

  const baseUrl = `${process.env.SEA_BASE_URL || 'https://sea.qundao.app'}/v1`
  const model = process.env.EVAL_MODEL || 'deepseek-flash'
  const dataset = process.env.LME_DATASET || 'oracle'
  console.log(`[eval:longmemeval:dev] 已复用本机账号(${sess.dirName} / ${sess.email}) → ${baseUrl} [${model}] dataset=${dataset}`)

  const child = spawn('npm', ['run', 'eval:longmemeval'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      EVAL_BASE_URL: baseUrl,
      EVAL_API_KEY: sess.token,
      EVAL_MODEL: model
    }
  })
  child.on('exit', (code) => app.exit(code ?? 1))
})
