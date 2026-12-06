// 手机桥客户端：直连 dsh-go App 的「手机操控」通道（和对话里的 mcp__phone__* 是同一条），
// 用 MCP 协议发 screen / tap_xy / open / key。只模拟手指点屏幕，不改任何上下行数据。
import fs from 'node:fs'
import net from 'node:net'

const BRIDGE_PATH = '/var/lib/dsh-app/phone/bridge.json'
const PROTOCOL = '2025-06-18'

export class PhoneBridge {
  constructor(log = () => {}) {
    this.log = log
    this.sock = null
    this.buf = ''
    this.nextId = 0
    this.pending = new Map()
    this.chain = Promise.resolve()
    this.connecting = null
    this.lastApp = ''
    this.lastScreenId = ''
  }

  available() {
    try {
      return fs.existsSync(BRIDGE_PATH)
    } catch {
      return false
    }
  }

  readConfig() {
    const cfg = JSON.parse(fs.readFileSync(BRIDGE_PATH, 'utf8'))
    if (typeof cfg.abstract !== 'string' || cfg.abstract === '' || typeof cfg.token !== 'string') {
      throw new Error('手机操控配置不完整')
    }
    return cfg
  }

  async ensure() {
    if (this.sock !== null) return
    if (this.connecting !== null) return this.connecting
    this.connecting = this.#connect()
    try {
      await this.connecting
    } finally {
      this.connecting = null
    }
  }

  async #connect() {
    const cfg = this.readConfig()
    const sock = net.connect({ path: '\0' + cfg.abstract })
    sock.setEncoding('utf8')
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sock.destroy()
        reject(new Error('连不上手机操控服务'))
      }, 5000)
      sock.once('connect', () => {
        clearTimeout(timer)
        resolve()
      })
      sock.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    this.sock = sock
    this.buf = ''
    sock.on('data', (chunk) => this.#receive(chunk))
    sock.on('error', (error) => this.#drop(error))
    sock.on('close', () => this.#drop(new Error('手机操控断开了')))
    sock.write(JSON.stringify({ dshPhone: 1, token: cfg.token }) + '\n')
    await this.#request('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'dsh-go-azur-assist', version: '0.1.0' },
    }, 8000)
    this.#post('notifications/initialized', {})
  }

  #receive(chunk) {
    this.buf += chunk
    let index
    while ((index = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, index).trim()
      this.buf = this.buf.slice(index + 1)
      if (line === '') continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (message === null || typeof message !== 'object') continue
      if (typeof message.id === 'number' && this.pending.has(message.id)) {
        const waiting = this.pending.get(message.id)
        this.pending.delete(message.id)
        clearTimeout(waiting.timer)
        if (message.error !== undefined && message.error !== null) {
          const text = typeof message.error.message === 'string' ? message.error.message : '手机操控返回了错误'
          waiting.reject(new Error(text))
        } else {
          waiting.resolve(message.result)
        }
        continue
      }
      if (typeof message.method === 'string' && typeof message.id === 'number') {
        // 服务端反向请求（例如采样）本插件不支持，回一个明确错误而不是沉默。
        this.#write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'not supported' } })
      }
    }
  }

  #drop(error) {
    const sock = this.sock
    this.sock = null
    this.buf = ''
    if (sock !== null) {
      try {
        sock.destroy()
      } catch {}
    }
    for (const [, waiting] of this.pending) {
      clearTimeout(waiting.timer)
      waiting.reject(error)
    }
    this.pending.clear()
  }

  #write(payload) {
    const sock = this.sock
    if (sock === null) throw new Error('手机操控没连接')
    sock.write(JSON.stringify(payload) + '\n')
  }

  #post(method, params) {
    try {
      this.#write({ jsonrpc: '2.0', method, params })
    } catch {}
  }

  #request(method, params, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (this.sock === null) {
        reject(new Error('手机操控没连接'))
        return
      }
      const id = ++this.nextId
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.#drop(new Error('手机操控没有回应'))
        reject(new Error('手机操控没有回应'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.#write({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  async callTool(name, args, timeoutMs = 20000) {
    await this.ensure()
    // 手机桥同一时刻只处理一个动作：全部排队，避免两段脚本互相打断。
    const run = this.chain.then(() => this.#request('tools/call', { name, arguments: args ?? {} }, timeoutMs))
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * 读当前屏幕。image 为 true 时会顺带要一张截图——tap_xy 必须基于最近一次截图，
   * 而且一张截图只能用一次手势，所以每次点击前都要现拍一张。
   */
  async screen({ image = true } = {}) {
    const result = await this.callTool('screen', image ? { image: true } : {}, 30000)
    const content = Array.isArray(result?.content) ? result.content : []
    const text = content
      .filter((part) => part?.type === 'text')
      .map((part) => String(part.text ?? ''))
      .join('\n')
      .trim()
    const shot = content.find((part) => part?.type === 'image' && typeof part.data === 'string')
    const out = { text, failed: result?.isError === true, app: '', screenId: '', width: 0, height: 0, hasImage: false }
    const head = /屏幕\s*(s\d+)\s*·\s*([^\n]*)/.exec(text)
    if (head !== null) {
      out.screenId = head[1]
      out.app = head[2].trim()
    }
    if (shot !== undefined) {
      const size = imageSize(Buffer.from(shot.data.slice(0, 200000), 'base64'))
      if (size !== null) {
        out.hasImage = true
        out.width = size.width
        out.height = size.height
      }
    }
    if (out.app !== '') this.lastApp = out.app
    if (out.screenId !== '') this.lastScreenId = out.screenId
    return out
  }

  async tap({ observation, x, y, action = 'tap', x2, y2, durationMs }) {
    const args = { observation, x, y }
    if (action !== 'tap') args.action = action
    if (action === 'swipe') {
      args.x2 = x2
      args.y2 = y2
      if (Number.isInteger(durationMs)) args.duration_ms = durationMs
    }
    return this.callTool('tap_xy', args, 30000)
  }

  async key(name) {
    return this.callTool('key', { key: name }, 15000)
  }

  async openApp(app) {
    return this.callTool('open', { app }, 30000)
  }

  async close() {
    const sock = this.sock
    if (sock === null) return
    try {
      sock.end()
    } catch {}
    this.#drop(new Error('closed'))
  }
}

function imageSize(bytes) {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = bytes[offset + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      const length = bytes.readUInt16BE(offset + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) }
      }
      offset += 2 + length
    }
  }
  return null
}
