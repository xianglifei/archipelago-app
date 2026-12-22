// X 推广点击报表(2026-12-19):查 D1 archipelago-clicks,按天×来源×媒介汇总。
//
// 背景:官网 /r 跳转计数路由(website/invite-landing.js)把每次外发链接点击记一行;
// 外发链接格式 https://qundao.app/r?utm_source=x&utm_medium=reply&utm_content=<帖子id>。
// 本脚本跑同样的 wrangler d1 execute --remote,把结果排成表。
//
// 用法:
//   node scripts/clicks-report.mjs            # 最近 14 天
//   node scripts/clicks-report.mjs 3          # 最近 3 天
//   node scripts/clicks-report.mjs 1 --detail # 今天,逐条明细(含 utm_content=哪条帖子)
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const days = Number(process.argv[2]) || 14
const detail = process.argv.includes('--detail')

const where = `ts >= datetime('now', '-${days} day')`
const sql = detail
  ? `SELECT ts, path, utm_source AS src, utm_medium AS med, utm_content AS content, country FROM clicks WHERE ${where} ORDER BY id DESC LIMIT 200`
  : `SELECT substr(ts,1,10) AS day, utm_source AS src, utm_medium AS med, count(*) AS n FROM clicks WHERE ${where} GROUP BY 1,2,3 ORDER BY day DESC, n DESC`

const r = spawnSync(
  'npx',
  ['wrangler', 'd1', 'execute', 'archipelago-clicks', '--remote', '--json', '-c', 'website/wrangler.jsonc', '--command', sql],
  { cwd: root, encoding: 'utf8' }
)
if (r.status !== 0) {
  console.error(r.stderr || r.stdout || 'wrangler d1 execute 失败')
  process.exit(1)
}
const raw = JSON.parse(r.stdout)
const rows = raw[0]?.results ?? []
if (!rows.length) {
  console.log(`最近 ${days} 天没有点击记录——外发链接请确认都走 https://qundao.app/r?utm_source=… 格式`)
  process.exit(0)
}
const cols = detail ? ['ts', 'path', 'src', 'med', 'content', 'country'] : ['day', 'src', 'med', 'n']
const widths = cols.map((c) => Math.max(c.length, ...rows.map((row) => String(row[c] ?? '').length)))
const line = (cells) => cells.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ')
console.log(line(cols))
console.log(widths.map((w) => '-'.repeat(w)).join('  '))
for (const row of rows) console.log(line(cols.map((c) => row[c])))
if (!detail) {
  const total = rows.reduce((s, r2) => s + r2.n, 0)
  console.log(`\n合计 ${total} 次点击(最近 ${days} 天)`)
}
