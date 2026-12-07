// Usage: node watch.cjs < paths.json   (prints each watched path whose stats change)
if (process.argv[2] === '--probe')
  process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)
const fs = require('node:fs')
const path = require('node:path')
const seen = new Map()
const sig = f => {
  try {
    const s = fs.statSync(f)
    return [s.mtimeMs, s.ctimeMs, s.size, s.ino].join(':')
  } catch {
    return ''
  }
}
let text = ''
process.stdin.on('data', d => {
  text += d
})
process.stdin.on('end', () => {
  for (const p of JSON.parse(text)) {
    try {
      const isDir = fs.statSync(p).isDirectory()
      if (!isDir) seen.set(p, sig(p))
      fs.watch(p, { recursive: isDir }, (_, f) => {
        const at = isDir && f ? path.join(p, String(f)) : p
        const now = sig(at)
        if (seen.get(at) === now) return
        if (now === '') seen.delete(at)
        else seen.set(at, now)
        process.stdout.write(`${at}\n`)
      }).on('error', () => {})
    } catch {}
  }
})
setInterval(() => {
  if (process.ppid === 1) process.exit(0)
}, 2000)
