// Artifacts 独立预览窗口(2026-12-03 拍板:文件即 Artifact + 独立伴随窗 + 与 md-reader/img-viewer 永久分离):
// 渲染层(入口分流/代码块预览)、主进程(工具校验/读文件/热更新)与单测三方共用的纯逻辑核(零 electron 依赖)。
// 2026-12-08 Artifacts 2.0 阶段一:双向桥接协议(元素点选/批注)、消毒截断、反馈指令拼装、SVG 沙箱批注壳。

export type ArtifactKind = 'html' | 'svg' | 'mermaid'

/** 独立预览窗文本读取上限(2MB:单文件 HTML 常内联样式与图表数据,宽于 md-reader 的 256KB) */
export const ARTIFACT_MAX_BYTES = 2 * 1024 * 1024

/** Artifact 沙箱 iframe 独立非本地协议(避免 <iframe srcdoc> 继承宿主窗口 CSP 导致内联脚本/桥接脚本被拦) */
export const ARTIFACT_SANDBOX_SCHEME = 'arch-artifact'
export const ARTIFACT_SANDBOX_HOST = 'sandbox'
const SANDBOX_TOKEN_RE = /^[a-zA-Z0-9_-]{8,64}$/

/** 拼装受控沙箱预览帧 URL */
export function buildArtifactSandboxUrl(token: string): string {
  if (!SANDBOX_TOKEN_RE.test(token)) {
    throw new Error('invalid-artifact-sandbox-token')
  }
  return `${ARTIFACT_SANDBOX_SCHEME}://${ARTIFACT_SANDBOX_HOST}/${token}`
}

/** 校验并解析沙箱帧 URL 里的 token;非法协议/主机/路径/查询串均返回 null */
export function parseArtifactSandboxToken(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl) return null
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (parsed.protocol.toLowerCase() !== `${ARTIFACT_SANDBOX_SCHEME}:`) return null
  if (parsed.hostname.toLowerCase() !== ARTIFACT_SANDBOX_HOST) return null
  if (parsed.search || parsed.hash) return null
  const m = /^\/([a-zA-Z0-9_-]{8,64})$/.exec(parsed.pathname)
  return m?.[1] ?? null
}

/** 批注载荷长度与条数上限(防恶意页面构造超长选择器/正文塞爆居民上下文) */
export const ARTIFACT_TAG_MAX = 32
export const ARTIFACT_SELECTOR_MAX = 120
export const ARTIFACT_SNIPPET_MAX = 80
export const ARTIFACT_COMMENT_NOTE_MAX = 1000
export const ARTIFACT_COMMENTS_MAX_COUNT = 20

/** P2-A 拍板 CSP:允许纯只读 HTTPS 静态脚本/样式/图片/字体(适配 Tailwind/ECharts/Chart.js CDN),
 *  禁止表单提交、禁止 XHR/fetch 外发数据、禁止子 iframe;配合 sandbox="allow-scripts"(无 allow-same-origin) 零凭证隔离 */
export const ARTIFACT_HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https:; style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none';"

export interface ArtifactPickedElement {
  tagName: string
  selector: string
  textSnippet: string
}

export interface ArtifactComment {
  id: string
  target?: ArtifactPickedElement
  note: string
}

export interface ArtifactRuntimeError {
  message: string
  line?: number
  col?: number
}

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

/** 沙箱 iframe ↔ 外壳窗口的受控消息协议标记 */
export const ARTIFACT_BRIDGE_FLAG = '__archipelagoArtifact' as const

export type ArtifactBridgeMessage =
  | { [ARTIFACT_BRIDGE_FLAG]: true; type: 'error'; message: string; line?: number; col?: number }
  | { [ARTIFACT_BRIDGE_FLAG]: true; type: 'open-external'; url: string }
  | { [ARTIFACT_BRIDGE_FLAG]: true; type: 'ready' }
  | ({ [ARTIFACT_BRIDGE_FLAG]: true; type: 'element-picked' } & ArtifactPickedElement)

export type ArtifactHostToFrameMessage = {
  [ARTIFACT_BRIDGE_FLAG]: true
  type: 'set-annotate'
  enabled: boolean
}

function cleanInlineText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return ''
  // eslint-disable-next-line no-control-regex -- 清洗不受信任 DOM 提取的空白与控制字符
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned.slice(0, max)
}

function cleanNoteText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return ''
  // eslint-disable-next-line no-control-regex -- 保留换行与制表符,只剥离其他控制字符
  const cleaned = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  return cleaned.slice(0, max)
}

/** 清洗沙箱回传的选中元素锚点信息,防止异常 HTML 注入超长或畸形数据 */
export function sanitizePickedElement(
  raw: Partial<ArtifactPickedElement> | null | undefined
): ArtifactPickedElement | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const rawTag = cleanInlineText(raw.tagName, ARTIFACT_TAG_MAX).toLowerCase()
  const selector = cleanInlineText(raw.selector, ARTIFACT_SELECTOR_MAX)
  const textSnippet = cleanInlineText(raw.textSnippet, ARTIFACT_SNIPPET_MAX)
  if (!rawTag && !selector && !textSnippet) return undefined
  return {
    tagName: rawTag || 'element',
    selector,
    textSnippet
  }
}

/** 清洗批注列表:过滤空意见、消毒控制字符并限制单条长度与总条数 */
export function sanitizeArtifactComments(list: unknown): ArtifactComment[] {
  if (!Array.isArray(list)) return []
  const out: ArtifactComment[] = []
  for (let i = 0; i < list.length && out.length < ARTIFACT_COMMENTS_MAX_COUNT; i++) {
    const item = list[i]
    if (!item || typeof item !== 'object') continue
    const rec = item as Partial<ArtifactComment>
    const note = cleanNoteText(rec.note, ARTIFACT_COMMENT_NOTE_MAX)
    if (!note) continue
    const id = cleanInlineText(rec.id, 64) || `c-${out.length + 1}`
    const target = sanitizePickedElement(rec.target)
    out.push(target ? { id, target, note } : { id, note })
  }
  return out
}

/** 将批注列表拼装为结构化、居民可直接定位源码的中文修改指令 */
export function formatArtifactFeedbackPrompt(input: {
  title: string
  kind: ArtifactKind
  path?: string
  comments: ArtifactComment[]
  mentionBotName?: string
}): string {
  const comments = sanitizeArtifactComments(input.comments)
  if (comments.length === 0) return ''
  const title = cleanInlineText(input.title, 120) || 'Artifact'
  const mentionName = cleanInlineText(input.mentionBotName, 40)
  const mention = mentionName ? `@${mentionName} ` : ''
  const filePath = typeof input.path === 'string' ? input.path.trim() : ''
  const header = filePath
    ? `${mention}关于作品「${title}」（\`${filePath}\`），请按以下批注修改原文件（改完保存即可，预览窗会自动刷新）：`
    : `${mention}关于作品「${title}」（${input.kind.toUpperCase()} 代码片段），请按以下批注修改并给出新版：`
  const lines = comments.map((c, idx) => {
    if (c.target) {
      const anchor = c.target.selector || c.target.tagName
      const snippet = c.target.textSnippet ? ` · "${c.target.textSnippet}"` : ''
      return `${idx + 1}. [元素 \`${anchor}\`${snippet}] ${c.note}`
    }
    return `${idx + 1}. [整体意见] ${c.note}`
  })
  return [header, ...lines].join('\n')
}

/** 将沙箱捕获的运行时报错拼装为居民可直接排查的中文修复指令 */
export function formatArtifactRuntimeErrorPrompt(input: {
  title: string
  kind: ArtifactKind
  path?: string
  error: ArtifactRuntimeError
  mentionBotName?: string
}): string {
  const msg = cleanNoteText(input.error?.message, 500)
  if (!msg) return ''
  const title = cleanInlineText(input.title, 120) || 'Artifact'
  const mentionName = cleanInlineText(input.mentionBotName, 40)
  const mention = mentionName ? `@${mentionName} ` : ''
  const filePath = typeof input.path === 'string' ? input.path.trim() : ''
  const line = typeof input.error.line === 'number' && input.error.line > 0 ? Math.floor(input.error.line) : undefined
  const col = typeof input.error.col === 'number' && input.error.col > 0 ? Math.floor(input.error.col) : undefined
  const loc = line ? `第 ${line} 行${col ? `:${col}` : ''}` : ''
  if (filePath) {
    return `${mention}关于作品「${title}」（\`${filePath}\`）运行时报错${loc ? `（${loc}）` : ''}：\n\`\`\`\n${msg}\n\`\`\`\n请排查并直接修改原文件修复该错误（改完保存即可，预览窗会自动刷新）。`
  }
  return `${mention}关于作品「${title}」（${input.kind.toUpperCase()} 代码片段）运行时报错${loc ? `（${loc}）` : ''}：\n\`\`\`\n${msg}\n\`\`\`\n请排查修复并给出新版代码。`
}

/** 注入 HTML/SVG 沙箱的极小前置桥接脚本:捕获运行时错误 + 拦截 http(s) 外链 + 批注模式悬停高亮与元素点选 */
const BRIDGE_SCRIPT = `<script>(function(){
var F="${ARTIFACT_BRIDGE_FLAG}";
var annotating=false;
var box=null;
function send(p){try{window.parent.postMessage(Object.assign({[F]:true},p),"*");}catch(e){}}
function ensureBox(){
  if(box&&box.parentNode)return box;
  var root=document.documentElement||document.body;
  if(!root)return null;
  box=document.createElement("div");
  box.setAttribute("data-arch-av-overlay","1");
  box.style.cssText="position:fixed;pointer-events:none;z-index:2147483647;border:2px dashed #2f6b63;background:rgba(47,107,99,0.09);border-radius:4px;box-sizing:border-box;display:none;";
  root.appendChild(box);
  return box;
}
function hideBox(){if(box)box.style.display="none";}
function isPickable(el){
  if(!el||el.nodeType!==1)return false;
  if(el===document.documentElement||el===document.body)return false;
  if(el.getAttribute&&el.getAttribute("data-arch-av-overlay"))return false;
  return true;
}
function cleanClass(c){
  return String(c||"").replace(/[^a-zA-Z0-9_-]/g,"");
}
function buildSelector(el){
  var parts=[];
  var cur=el;
  while(cur&&cur.nodeType===1&&parts.length<3){
    var tag=String(cur.tagName||"element").toLowerCase();
    if(tag==="html"||tag==="body")break;
    var seg=tag;
    var id=typeof cur.id==="string"?cur.id.trim():"";
    if(id&&/^[a-zA-Z_-][a-zA-Z0-9_-]{0,40}$/.test(id)){
      parts.unshift(tag+"#"+id);
      break;
    }
    if(cur.classList&&cur.classList.length>0){
      var cls=[];
      for(var i=0;i<cur.classList.length&&cls.length<2;i++){
        var c=cleanClass(cur.classList[i]);
        if(c)cls.push("."+c);
      }
      if(cls.length>0)seg+=cls.join("");
    }
    var parent=cur.parentElement;
    if(parent){
      var same=0,idx=0;
      for(var j=0;j<parent.children.length;j++){
        var ch=parent.children[j];
        if(ch.tagName===cur.tagName){
          same++;
          if(ch===cur)idx=same;
        }
      }
      if(same>1&&idx>0)seg+=":nth-of-type("+idx+")";
    }
    parts.unshift(seg);
    if(tag==="svg")break;
    cur=parent;
  }
  return parts.join(" > ").slice(0,${ARTIFACT_SELECTOR_MAX});
}
function extractSnippet(el){
  var txt="";
  try{
    txt=(el.innerText||el.textContent||(el.getAttribute&&(el.getAttribute("aria-label")||el.getAttribute("alt")||el.getAttribute("title")))||"");
  }catch(e){txt="";}
  return String(txt).replace(/\\s+/g," ").trim().slice(0,${ARTIFACT_SNIPPET_MAX});
}
window.addEventListener("error",function(ev){
  send({type:"error",message:String(ev.message||"Script error"),line:ev.lineno||undefined,col:ev.colno||undefined});
});
window.addEventListener("unhandledrejection",function(ev){
  var r=ev.reason;
  var msg=r&&r.message?String(r.message):String(r||"Unhandled promise rejection");
  send({type:"error",message:msg});
});
window.addEventListener("message",function(ev){
  var d=ev&&ev.data;
  if(!d||d[F]!==true)return;
  if(d.type==="set-annotate"){
    annotating=!!d.enabled;
    if(document.documentElement)document.documentElement.style.cursor=annotating?"crosshair":"";
    if(!annotating)hideBox();
  }
});
document.addEventListener("mousemove",function(ev){
  if(!annotating)return;
  var t=ev.target;
  if(!isPickable(t)){hideBox();return;}
  var r=t.getBoundingClientRect();
  if(!r||r.width<=0||r.height<=0){hideBox();return;}
  var b=ensureBox();
  if(!b)return;
  b.style.left=r.left+"px";
  b.style.top=r.top+"px";
  b.style.width=r.width+"px";
  b.style.height=r.height+"px";
  b.style.display="block";
},true);
document.addEventListener("mouseleave",hideBox);
document.addEventListener("click",function(ev){
  if(annotating){
    ev.preventDefault();
    ev.stopPropagation();
    if(ev.stopImmediatePropagation)ev.stopImmediatePropagation();
    var target=isPickable(ev.target)?ev.target:document.body;
    if(target){
      send({
        type:"element-picked",
        tagName:String(target.tagName||"element").toLowerCase().slice(0,${ARTIFACT_TAG_MAX}),
        selector:target===document.body?"body":buildSelector(target),
        textSnippet:extractSnippet(target)
      });
    }
    return;
  }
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
function notifyReady(){send({type:"ready"});}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",notifyReady,{once:true});
else notifyReady();
window.addEventListener("load",notifyReady,{once:true});
})();</script>`

/** 组装送入 <iframe sandbox="allow-scripts" srcdoc=...> 的安全 HTML:
 *  把 CSP meta 与报错/外链/批注桥接脚本前置到文档最顶部(浏览器对多条 CSP 取交集,前置确保不可被内部放宽)。 */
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

/** 组装用于批注点选模式的 SVG 沙箱页面:继续保持 sandbox="allow-scripts" 零凭证隔离,复用同一套桥接脚本 */
export function buildArtifactSvgSrcdoc(rawSvg: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_HTML_CSP}">`
  const style =
    '<style>html,body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;padding:24px;box-sizing:border-box;}svg{max-width:100%;height:auto;}</style>'
  return `<!doctype html><html><head><meta charset="utf-8">${meta}\n${style}\n${BRIDGE_SCRIPT}</head><body>${rawSvg}</body></html>`
}

/** 统一构造供独立沙箱协议下发的 HTML/SVG 文档(附内层 CSP meta 与桥接脚本) */
export function buildArtifactSandboxDocument(kind: 'html' | 'svg', rawContent: string): string {
  return kind === 'svg' ? buildArtifactSvgSrcdoc(rawContent) : buildArtifactHtmlSrcdoc(rawContent)
}
