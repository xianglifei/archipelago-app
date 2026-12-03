// Artifacts 独立预览窗口(2026-12-03 拍板:文件即 Artifact + 独立伴随窗 + 与 md-reader/img-viewer 永久分离):
// 渲染层(入口分流/代码块预览)、主进程(工具校验/读文件/热更新)与单测三方共用的纯逻辑核(零 electron 依赖)。

export type ArtifactKind = 'html' | 'svg' | 'mermaid'

/** 独立预览窗文本读取上限(2MB:单文件 HTML 常内联样式与图表数据,宽于 md-reader 的 256KB) */
export const ARTIFACT_MAX_BYTES = 2 * 1024 * 1024

/** P2-A 拍板 CSP:允许纯只读 HTTPS 静态脚本/样式/图片/字体(适配 Tailwind/ECharts/Chart.js CDN),
 *  禁止表单提交、禁止 XHR/fetch 外发数据、禁止子 iframe;配合 sandbox="allow-scripts"(无 allow-same-origin) 零凭证隔离 */
export const ARTIFACT_HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https:; style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none';"

/** 根据文件路径后缀判定 Artifact 类型(大小写不敏感);不支持的后缀返回 null */
export function detectArtifactKindFromPath(path: string): ArtifactKind | null {
  const lower = path.trim().toLowerCase()
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html'
  if (lower.endsWith('.svg')) return 'svg'
  if (lower.endsWith('.mmd') || lower.endsWith('.mermaid')) return 'mermaid'
  return null
}

/** 是否为 Artifact 支持的文件路径 */
export function isArtifactPath(path: string): boolean {
  return detectArtifactKindFromPath(path) !== null
}

/** 根据 Markdown 代码块语言标签判定 Artifact 类型;不支持返回 null */
export function detectArtifactKindFromLang(lang: string): ArtifactKind | null {
  const lower = lang.trim().toLowerCase()
  if (lower === 'html' || lower === 'htm') return 'html'
  if (lower === 'svg') return 'svg'
  if (lower === 'mermaid' || lower === 'mmd') return 'mermaid'
  return null
}

/** 沙箱 iframe → 外壳窗口的受控消息协议标记 */
export const ARTIFACT_BRIDGE_FLAG = '__archipelagoArtifact' as const

export type ArtifactBridgeMessage =
  | { [ARTIFACT_BRIDGE_FLAG]: true; type: 'error'; message: string; line?: number; col?: number }
  | { [ARTIFACT_BRIDGE_FLAG]: true; type: 'open-external'; url: string }

/** 注入 HTML 沙箱的极小前置桥接脚本:捕获运行时错误 + 拦截 http(s) 外链交由系统浏览器 */
const BRIDGE_SCRIPT = `<script>(function(){
var F="${ARTIFACT_BRIDGE_FLAG}";
function send(p){try{window.parent.postMessage(Object.assign({[F]:true},p),"*");}catch(e){}}
window.addEventListener("error",function(ev){
  send({type:"error",message:String(ev.message||"Script error"),line:ev.lineno||undefined,col:ev.colno||undefined});
});
window.addEventListener("unhandledrejection",function(ev){
  var r=ev.reason;
  var msg=r&&r.message?String(r.message):String(r||"Unhandled promise rejection");
  send({type:"error",message:msg});
});
document.addEventListener("click",function(ev){
  var t=ev.target;
  while(t&&t.tagName!=="A")t=t.parentElement;
  if(!t||!t.getAttribute)return;
  var href=t.getAttribute("href");
  if(!href||href.charAt(0)==="#")return;
  if(/^https?:\\/\\//i.test(href)){
    ev.preventDefault();
    send({type:"open-external",url:href});
  }
},true);
})();</script>`

/** 组装送入 <iframe sandbox="allow-scripts" srcdoc=...> 的安全 HTML:
 *  把 CSP meta 与报错/外链桥接脚本前置到文档最顶部(浏览器对多条 CSP 取交集,前置确保不可被内部放宽)。 */
export function buildArtifactHtmlSrcdoc(rawHtml: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_HTML_CSP}">`
  const inject = `${meta}\n${BRIDGE_SCRIPT}\n`
  const headMatch = /<head(\s[^>]*)?>/i.exec(rawHtml)
  if (headMatch && headMatch.index !== undefined) {
    const pos = headMatch.index + headMatch[0].length
    return `${rawHtml.slice(0, pos)}\n${inject}${rawHtml.slice(pos)}`
  }
  const htmlMatch = /<html(\s[^>]*)?>/i.exec(rawHtml)
  if (htmlMatch && htmlMatch.index !== undefined) {
    const pos = htmlMatch.index + htmlMatch[0].length
    return `${rawHtml.slice(0, pos)}\n<head>${inject}</head>${rawHtml.slice(pos)}`
  }
  return `<!doctype html><html><head><meta charset="utf-8">${inject}</head><body>${rawHtml}</body></html>`
}
