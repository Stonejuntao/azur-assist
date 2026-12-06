// ADB 触摸后端：走系统级 input / screencap，不经过 DSH 的「先截图再点」限制，
// 云游戏串流画面也能截到。需要手机先做过一次 `adb tcpip 5555`。
import { execFile } from 'node:child_process'

const ADB = process.env.DSH_ADB || 'adb'

function run(args, timeout = 20000, encoding = 'utf8') {
  return new Promise((resolve, reject) => {
    execFile(ADB, args, { timeout, maxBuffer: 32 * 1024 * 1024, encoding }, (error, stdout, stderr) => {
      if (error !== null) {
        const text = String(stderr || error.message || '').trim().split('\n')[0]
        reject(new Error(text.slice(0, 160) || 'adb 执行失败'))
        return
      }
      resolve(stdout)
    })
  })
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function pngSize(buffer) {
  if (buffer.length < 24) return null
  if (buffer[0] !== 0x89 || buffer[1] !== 0x50) return null
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

export class AdbPhone {
  constructor({ address = '127.0.0.1:5555' } = {}) {
    this.address = address
    this.ready = false
    this.cachedSize = null
    this.cachedApp = ''
  }

  async ensure() {
    if (this.ready) {
      try {
        const out = await run(['devices'], 6000)
        if (new RegExp(`${escape(this.address)}\\s+device`).test(out)) return
      } catch {}
      this.ready = false
    }
    try {
      await run(['start-server'], 8000)
    } catch {}
    let out = ''
    try {
      out = await run(['devices'], 6000)
    } catch {}
    if (!new RegExp(`${escape(this.address)}\\s+device`).test(out)) {
      // 第一次连接常常先回 failed to authenticate，随后 adb 自己重试就好
      await run(['connect', this.address], 8000).catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 800))
      await run(['connect', this.address], 8000).catch(() => {})
      out = await run(['devices'], 6000).catch(() => '')
    }
    if (!new RegExp(`${escape(this.address)}\\s+device`).test(out)) {
      throw new Error('ADB 没连上，先做一次 adb tcpip 5555')
    }
    this.ready = true
  }

  async foreground() {
    const out = await run(['shell', 'dumpsys window | grep -E "mCurrentFocus"'], 8000)
    const match = /u0\s+([A-Za-z0-9_.]+)\//.exec(out)
    if (match !== null) this.cachedApp = match[1]
    return this.cachedApp
  }

  async size() {
    const out = await run(['shell', 'dumpsys window displays | grep -m1 "cur="'], 8000).catch(() => '')
    const match = /cur=(\d+)x(\d+)/.exec(out)
    if (match !== null) {
      this.cachedSize = { width: Number(match[1]), height: Number(match[2]) }
      return this.cachedSize
    }
    return this.cachedSize ?? { width: 2453, height: 1133 }
  }

  async tap(x, y) {
    await run(['shell', `input tap ${Math.round(x)} ${Math.round(y)}`], 8000)
  }

  async swipe(x1, y1, x2, y2, ms = 300) {
    await run(['shell', `input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${Math.round(ms)}`], 10000)
  }

  async key(name) {
    const map = { back: 4, home: 3 }
    await run(['shell', `input keyevent ${map[name] ?? 4}`], 8000)
  }

  async open(pkg) {
    await run(['shell', `monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`], 20000)
  }

  async capture() {
    const buffer = await run(['exec-out', 'screencap', '-p'], 25000, 'buffer')
    const size = pngSize(buffer)
    if (size !== null) this.cachedSize = size
    return { size: size ?? this.cachedSize, bytes: buffer.length }
  }

  async close() {}
}
