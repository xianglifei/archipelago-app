// 零依赖本机无头 Chrome/Chromium CDP 驱动(Node 24+ 原生 WebSocket)
// 供 scripts/website-og.mjs(离线渲染五语 OG 卡片)与 scripts/website-e2e.mjs(真浏览器 E2E)共用,
// 不向仓库引入重型浏览器依赖,自动探测本机 Chrome / Playwright 缓存 Chromium。
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function findPlaywrightChromium() {
  const roots = [
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ]
  for (const cacheRoot of roots) {
    if (!fs.existsSync(cacheRoot)) continue
    const dirs = fs
      .readdirSync(cacheRoot)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    for (const dir of dirs) {
      const candidates = [
        path.join(cacheRoot, dir, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(cacheRoot, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(cacheRoot, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(cacheRoot, dir, 'chrome-linux', 'chrome'),
        path.join(cacheRoot, dir, 'chrome-linux64', 'chrome'),
      ]
      for (const bin of candidates) {
        if (fs.existsSync(bin)) return bin
      }
    }
  }
  return ''
}

export function resolveChromeBinary() {
  const envBin = (process.env.CHROME_BIN || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '').trim()
  if (envBin && fs.existsSync(envBin)) return envBin

  const staticCandidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  for (const bin of staticCandidates) {
    if (fs.existsSync(bin)) return bin
  }

  const cached = findPlaywrightChromium()
  if (cached) return cached

  for (const cmd of ['google-chrome', 'chromium', 'chromium-browser']) {
    const r = spawnSync('which', [cmd], { encoding: 'utf8' })
    const found = (r.stdout || '').trim()
    if (r.status === 0 && found && fs.existsSync(found)) return found
  }

  throw new Error(
    '找不到可用的 Chrome / Chromium 可执行文件。请安装 Google Chrome 或通过 CHROME_BIN=/path/to/chrome 指定路径。',
  )
}

export async function launchBrowser(options = {}) {
  const binary = options.executablePath || resolveChromeBinary()
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qundao-cdp-'))
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--no-first-run',
    '--no-default-browser-check',
    '--mute-audio',
    '--remote-debugging-pipe',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ]

  // fd 3 = Node 写给 Chrome, fd 4 = Chrome 写给 Node(NUL 字节 \0 分隔的 CDP JSON)
  const proc = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] })
  const pipeOut = proc.stdio[3]
  const pipeIn = proc.stdio[4]

  let stderrTail = ''
  proc.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1200)
  })

  let nextId = 1
  const pending = new Map()
  const sessionListeners = new Map()
  let readBuf = Buffer.alloc(0)

  pipeIn.on('data', (chunk) => {
    readBuf = Buffer.concat([readBuf, chunk])
    let nulIdx = readBuf.indexOf(0)
    while (nulIdx !== -1) {
      const raw = readBuf.subarray(0, nulIdx).toString('utf8')
      readBuf = readBuf.subarray(nulIdx + 1)
      if (raw) {
        const msg = JSON.parse(raw)
        if (msg.id) {
          const slot = pending.get(msg.id)
          if (slot) {
            pending.delete(msg.id)
            if (msg.error) {
              slot.reject(new Error(`CDP ${slot.method} failed: ${msg.error.message || JSON.stringify(msg.error)}`))
            } else {
              slot.resolve(msg.result)
            }
          }
        } else if (msg.method && msg.sessionId) {
          const map = sessionListeners.get(msg.sessionId)
          const list = map?.get(msg.method)
          if (list) {
            for (const fn of [...list]) fn(msg.params)
          }
        }
      }
      nulIdx = readBuf.indexOf(0)
    }
  })

  proc.once('exit', (code, signal) => {
    for (const [, slot] of pending) {
      slot.reject(new Error(`无头 Chrome 已退出(code=${code}, signal=${signal}):\n${stderrTail}`))
    }
    pending.clear()
  })

  function send(method, params = {}, sessionId = undefined) {
    const id = nextId++
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP ${method} 超时`))
      }, options.commandTimeoutMs ?? 20_000)
      pending.set(id, {
        method,
        resolve: (val) => {
          clearTimeout(timer)
          resolve(val)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      })
      pipeOut.write(`${JSON.stringify(payload)}\0`)
    })
  }

  // 握手验证管道就绪
  await send('Browser.getVersion')

  async function newPage() {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    const listeners = new Map()
    sessionListeners.set(sessionId, listeners)

    const pSend = (method, params = {}) => send(method, params, sessionId)
    const on = (event, fn) => {
      let arr = listeners.get(event)
      if (!arr) {
        arr = []
        listeners.set(event, arr)
      }
      arr.push(fn)
    }
    const off = (event, fn) => {
      const arr = listeners.get(event)
      if (!arr) return
      const idx = arr.indexOf(fn)
      if (idx >= 0) arr.splice(idx, 1)
    }

    await pSend('Page.enable')
    await pSend('Runtime.enable')
    await pSend('Network.enable')
    await pSend('Log.enable')

    async function setViewport(width, height, deviceScaleFactor = 1, mobile = false) {
      await pSend('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor,
        mobile,
      })
    }

    async function evaluate(fnOrExpr) {
      const expression = typeof fnOrExpr === 'function' ? `(${fnOrExpr.toString()})()` : fnOrExpr
      const res = await pSend('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })
      if (res.exceptionDetails) {
        const desc =
          res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Runtime.evaluate exception'
        throw new Error(desc)
      }
      return res.result?.value
    }

    async function setContent(html) {
      const { frameTree } = await pSend('Page.getFrameTree')
      await pSend('Page.setDocumentContent', { frameId: frameTree.frame.id, html })
      await evaluate(async () => {
        const doc = globalThis.document
        await doc.fonts.ready
        await Promise.all(
          Array.from(doc.images).map((img) =>
            img.complete
              ? img.decode().catch(() => undefined)
              : new Promise((r) => {
                  img.addEventListener('load', () => img.decode().catch(() => undefined).finally(r), { once: true })
                  img.addEventListener('error', r, { once: true })
                }),
          ),
        )
      })
    }

    async function goto(url, { timeoutMs = 15_000 } = {}) {
      let onLoad
      const loadDone = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          off('Page.loadEventFired', onLoad)
          reject(new Error(`页面加载超时: ${url}`))
        }, timeoutMs)
        onLoad = () => {
          clearTimeout(timer)
          off('Page.loadEventFired', onLoad)
          resolve()
        }
        on('Page.loadEventFired', onLoad)
      })
      const nav = await pSend('Page.navigate', { url })
      if (nav.errorText) {
        off('Page.loadEventFired', onLoad)
        throw new Error(`导航失败 ${url}: ${nav.errorText}`)
      }
      await loadDone
      await evaluate(async () => {
        await globalThis.document.fonts.ready
      })
    }

    async function screenshot({ format = 'png', quality } = {}) {
      const params = { format }
      if (format === 'jpeg' && typeof quality === 'number') params.quality = quality
      const { data } = await pSend('Page.captureScreenshot', params)
      return Buffer.from(data, 'base64')
    }

    async function close() {
      sessionListeners.delete(sessionId)
      try {
        await send('Target.closeTarget', { targetId })
      } catch {
        // 目标已随浏览器退出时忽略关闭失败
      }
    }

    return {
      sessionId,
      send: pSend,
      on,
      off,
      setViewport,
      evaluate,
      setContent,
      goto,
      screenshot,
      close,
    }
  }

  async function close() {
    try {
      pipeOut.end()
    } catch {
      // 管道已关闭时忽略
    }
    try {
      proc.kill('SIGTERM')
    } catch {
      // 进程已退出时忽略
    }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL')
        } catch {
          // 进程已退出时忽略
        }
        resolve()
      }, 2000)
      proc.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }

  return { binary, newPage, close }
}
