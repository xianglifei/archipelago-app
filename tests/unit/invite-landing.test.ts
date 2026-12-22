import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error website/invite-landing.js 是纯 JS Worker,无类型声明(tsconfig.test 未开 allowJs)
import landing from '../../website/invite-landing'

// B6 回归(2026-11-12 终审发现):sea 非 2xx(5xx/网关错误等)此前会静默落到「已过期」对用户说谎;
// 修复后任何非 ok/异常/畸形 JSON 都走「服务暂不可用」诚实态。sea 对无效码/过期码的预期应答是
// 200+found:false(cloud/src/post.ts /post/invites/landing),非 ok 全部不是预期路径。
const FOUND_BODY = JSON.stringify({
  ok: true,
  data: { found: true, code: 'ABC234', expires_at: Date.now() + 86_400_000, islandName: '海岸岛', ownerName: '阿青' },
})

function jsonResponse(status: number, body: string) {
  return new Response(body, { status })
}

describe('invite-landing Worker 五态与中英双语', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('有效码(默认中文):渲染岛主名/邀请码/复制按钮', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, FOUND_BODY)))
    const out = await landing.fetch(new Request('https://qundao.app/i/ABC234'))
    const html = await out.text()
    expect(out.status).toBe(200)
    expect(out.headers.get('vary')).toContain('Accept-Language')
    expect(html).toContain('<html lang="zh-CN">')
    expect(html).toContain('海岸岛')
    expect(html).toContain('岛主 阿青')
    expect(html).toContain('复制邀请码')
    expect(html).toContain('?lang=en')
  })

  it('200 但 found:false(无效/过期码):显「邀请函已过期」', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, JSON.stringify({ ok: true, data: { found: false } }))))
    const html = await (await landing.fetch(new Request('https://qundao.app/i/ABC234'))).text()
    expect(html).toContain('邀请函已过期')
    expect(html).not.toContain('复制邀请码')
  })

  it('B6 核心:sea 5xx 显「邀请页暂时打不开」,不再冒充「已过期」', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(502, 'bad gateway')))
    const html = await (await landing.fetch(new Request('https://qundao.app/i/ABC234'))).text()
    expect(html).toContain('邀请页暂时打不开')
    expect(html).not.toContain('邀请函已过期')
  })

  it('网络异常/超时(fetch 抛错):显「邀请页暂时打不开」', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('synthetic network failure')
    }))
    const html = await (await landing.fetch(new Request('https://qundao.app/i/ABC234'))).text()
    expect(html).toContain('邀请页暂时打不开')
    expect(html).not.toContain('邀请函已过期')
  })

  it('200 但响应体非合法 JSON(畸形响应):显「邀请页暂时打不开」', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, '<html>gateway page</html>')))
    const html = await (await landing.fetch(new Request('https://qundao.app/i/ABC234'))).text()
    expect(html).toContain('邀请页暂时打不开')
    expect(html).not.toContain('邀请函已过期')
  })

  it('非 /i/<code> 路径:返回 404 品牌 HTML 页并附 noindex 与安全头', async () => {
    const out = await landing.fetch(new Request('https://qundao.app/not-a-page'))
    expect(out.status).toBe(404)
    expect(out.headers.get('content-type')).toContain('text/html')
    expect(out.headers.get('x-robots-tag')).toBe('noindex')
    expect(out.headers.get('x-frame-options')).toBe('DENY')
    expect(out.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(out.headers.get('permissions-policy')).toContain('camera=()')
    const html = await out.text()
    expect(html).toContain('<html lang="zh-CN">')
    expect(html).toContain('<meta name="robots" content="noindex">')
    expect(html).toContain('这座岛暂时没在海图上')
    expect(html).toContain('https://qundao.app/download')
  })

  it('非 /i/<code> 路径按路径语种前缀、?lang= 参数与 HEAD 方法正确应答 404', async () => {
    const enRes = await landing.fetch(
      new Request('https://qundao.app/en/missing-page', { headers: { 'accept-language': 'zh-CN' } }),
    )
    expect(enRes.status).toBe(404)
    const enHtml = await enRes.text()
    expect(enHtml).toContain('<html lang="en">')
    expect(enHtml).toContain('Back to Home')
    expect(enHtml).toContain('https://qundao.app/en/download')

    const jaRes = await landing.fetch(new Request('https://qundao.app/en/missing-page?lang=ja'))
    expect(jaRes.status).toBe(404)
    expect(jaRes.headers.get('set-cookie')).toContain('qd_lang=ja')
    expect(await jaRes.text()).toContain('<html lang="ja">')

    const headRes = await landing.fetch(new Request('https://qundao.app/missing', { method: 'HEAD' }))
    expect(headRes.status).toBe(404)
    expect(headRes.headers.get('x-robots-tag')).toBe('noindex')
    expect(await headRes.text()).toBe('')
  })

  it('Accept-Language 英文优先时渲染英文邀请页', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, FOUND_BODY)))
    const req = new Request('https://qundao.app/i/ABC234', {
      headers: { 'accept-language': 'en-US,en;q=0.9,zh-CN;q=0.8' },
    })
    const html = await (await landing.fetch(req)).text()
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('invites you to join Archipelago')
    expect(html).toContain('Copy Invite Code')
    expect(html).toContain('https://qundao.app/en/download')
    expect(html).toContain('?lang=zh')
  })

  it('Accept-Language 中文优先时保持中文邀请页', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, FOUND_BODY)))
    const req = new Request('https://qundao.app/i/ABC234', {
      headers: { 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    })
    const html = await (await landing.fetch(req)).text()
    expect(html).toContain('<html lang="zh-CN">')
    expect(html).toContain('复制邀请码')
  })

  it('Cookie qd_lang=en 覆盖中文 Accept-Language', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, FOUND_BODY)))
    const req = new Request('https://qundao.app/i/ABC234', {
      headers: {
        'accept-language': 'zh-CN,zh;q=0.9',
        cookie: 'qd_lang=en',
      },
    })
    const html = await (await landing.fetch(req)).text()
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('Copy Invite Code')
  })

  it('?lang=en 与 ?lang=zh 手动切换并下发 qd_lang Cookie', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, FOUND_BODY)))

    const resEn = await landing.fetch(
      new Request('https://qundao.app/i/ABC234?lang=en', {
        headers: { 'accept-language': 'zh-CN' },
      }),
    )
    expect(resEn.headers.get('set-cookie')).toContain('qd_lang=en')
    expect(await resEn.text()).toContain('Copy Invite Code')

    const resZh = await landing.fetch(
      new Request('https://qundao.app/i/ABC234?lang=zh', {
        headers: { 'accept-language': 'en-US', cookie: 'qd_lang=en' },
      }),
    )
    expect(resZh.headers.get('set-cookie')).toContain('qd_lang=zh')
    expect(await resZh.text()).toContain('复制邀请码')
  })

  it('英文版过期与服务不可用态', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, JSON.stringify({ ok: true, data: { found: false } }))))
    const expiredHtml = await (
      await landing.fetch(new Request('https://qundao.app/i/ABC234', { headers: { 'accept-language': 'en-US' } }))
    ).text()
    expect(expiredHtml).toContain('Invitation Expired')

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(503, 'unavailable')))
    const unreachHtml = await (
      await landing.fetch(new Request('https://qundao.app/i/ABC234', { headers: { 'accept-language': 'en-US' } }))
    ).text()
    expect(unreachHtml).toContain('Invitation Unavailable')
  })

  it('Accept-Language 识别繁體中文 / 日語 / 韓語並渲染對應邀請頁與下載連結', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, FOUND_BODY)))

    const twHtml = await (
      await landing.fetch(new Request('https://qundao.app/i/ABC234', { headers: { 'accept-language': 'zh-TW,zh;q=0.9' } }))
    ).text()
    expect(twHtml).toContain('<html lang="zh-TW">')
    expect(twHtml).toContain('複製邀請碼')
    expect(twHtml).toContain('https://qundao.app/zh-tw/download')

    const jaHtml = await (
      await landing.fetch(new Request('https://qundao.app/i/ABC234', { headers: { 'accept-language': 'ja-JP,ja;q=0.9,en;q=0.8' } }))
    ).text()
    expect(jaHtml).toContain('<html lang="ja">')
    expect(jaHtml).toContain('招待コードをコピー')
    expect(jaHtml).toContain('https://qundao.app/ja/download')

    const koHtml = await (
      await landing.fetch(new Request('https://qundao.app/i/ABC234', { headers: { 'accept-language': 'ko-KR,ko;q=0.9,en;q=0.8' } }))
    ).text()
    expect(koHtml).toContain('<html lang="ko">')
    expect(koHtml).toContain('초대 코드 복사')
    expect(koHtml).toContain('https://qundao.app/ko/download')
  })

  it('?lang=zh-tw / ja / ko 寫入對應 qd_lang Cookie 並提供五語切換選單', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, FOUND_BODY)))

    const resJa = await landing.fetch(new Request('https://qundao.app/i/ABC234?lang=ja'))
    expect(resJa.headers.get('set-cookie')).toContain('qd_lang=ja')
    const htmlJa = await resJa.text()
    expect(htmlJa).toContain('简体中文')
    expect(htmlJa).toContain('繁體中文')
    expect(htmlJa).toContain('English')
    expect(htmlJa).toContain('日本語')
    expect(htmlJa).toContain('한국어')
  })

  it('有效邀请页输出 noindex、安全头与含岛名/岛主的动态 OG 社交卡片', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, FOUND_BODY)))
    const zhRes = await landing.fetch(new Request('https://qundao.app/i/ABC234'))
    expect(zhRes.headers.get('x-frame-options')).toBe('DENY')
    expect(zhRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(zhRes.headers.get('permissions-policy')).toContain('camera=()')
    const zhHtml = await zhRes.text()
    expect(zhHtml).toContain('<meta name="robots" content="noindex">')
    expect(zhHtml).toContain('property="og:title" content="海岸岛 · 岛主 阿青 邀请你加入群岛"')
    expect(zhHtml).toContain('property="og:image" content="https://qundao.app/assets/og-zh.png"')
    expect(zhHtml).toContain('name="twitter:card" content="summary_large_image"')

    const enHtml = await (
      await landing.fetch(new Request('https://qundao.app/i/ABC234', { headers: { 'accept-language': 'en-US' } }))
    ).text()
    expect(enHtml).toContain('property="og:title" content="海岸岛 · 阿青 invites you to Archipelago"')
    expect(enHtml).toContain('property="og:image" content="https://qundao.app/assets/og-en.png"')
  })
})
