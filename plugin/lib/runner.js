import { appendHistory } from './config.js'

class Stop extends Error {}

export class Runner {
  constructor({ phone, getConfig, onChange = () => {} }) {
    this.phone = phone
    this.getConfig = getConfig
    this.onChange = onChange
    this.stopFlag = false
    this.state = {
      running: false,
      id: '',
      title: '',
      startedAt: 0,
      taps: 0,
      progress: 0,
      phase: '',
      error: '',
      result: '',
    }
  }

  snapshot() {
    return { ...this.state }
  }

  get running() {
    return this.state.running
  }

  start(id) {
    if (this.state.running) return { ok: false, reason: '已经在跑了' }
    const cfg = this.getConfig()
    const routine = cfg.routines[id]
    if (routine === undefined || routine === null) return { ok: false, reason: '没有这个套路' }
    if (cfg.calibrated !== true) return { ok: false, reason: '坐标还没标定' }
    if (routine.calibrated === false) return { ok: false, reason: '这个套路还没标定' }
    this.stopFlag = false
    this.#run(id, routine, cfg).catch(() => {})
    return { ok: true, title: routine.title ?? id }
  }

  stop(reason = '手动停止') {
    if (!this.state.running) return { ok: false, reason: '现在没在跑' }
    this.stopFlag = true
    this.state.phase = reason
    this.onChange()
    return { ok: true }
  }

  async #run(id, routine, cfg) {
    const started = Date.now()
    this.state = {
      running: true,
      id,
      title: routine.title ?? id,
      startedAt: started,
      taps: 0,
      progress: 0,
      phase: '连接手机',
      error: '',
      result: '',
    }
    this.onChange()
    let result = '完成'
    try {
      const device = this.phone()
      await device.ensure()
      const duration = Number(routine.durationMs) || 0
      const limit = Number(cfg.maxRunMs) || 1800000
      const steps = Array.isArray(routine.steps) ? routine.steps : []
      this.state.phase = '运行中'
      this.onChange()
      let rounds = 0
      for (;;) {
        rounds += 1
        for (const step of steps) {
          this.#checkStop()
          const elapsed = Date.now() - started
          if (duration > 0 && elapsed >= duration) throw new Stop('时间到')
          if (elapsed >= limit) throw new Stop('到上限了')
          await this.#step(step, cfg, device)
          if (duration > 0) {
            this.state.progress = Math.min(99, Math.round(((Date.now() - started) / duration) * 100))
            this.onChange()
          }
        }
        if (routine.loop !== true) break
        if (rounds > 20000) break
      }
    } catch (error) {
      if (error instanceof Stop) {
        result = error.message
      } else {
        result = '失败'
        this.state.error = error instanceof Error ? error.message : String(error)
      }
    } finally {
      const endedAt = Date.now()
      this.state.running = false
      this.state.phase = result === '失败' ? '出错了' : '待机'
      this.state.progress = result === '完成' ? 100 : this.state.progress
      this.state.result = result
      this.onChange()
      appendHistory({
        at: new Date(endedAt).toISOString(),
        id,
        title: routine.title ?? id,
        startedAt,
        endedAt,
        taps: this.state.taps,
        result,
        error: this.state.error,
      })
    }
  }

  #checkStop() {
    if (this.stopFlag) throw new Stop('手动停止')
  }

  async #step(step, cfg, device) {
    if (step === null || typeof step !== 'object') return
    if (Number.isFinite(step.wait)) {
      await this.#sleep(step.wait)
      return
    }
    if (step.ensureGame === true) {
      await this.#waitForGame(step.timeoutMs, cfg, device)
      return
    }
    if (typeof step.tap === 'string') {
      const point = cfg.points[step.tap]
      if (point === undefined || point === null) throw new Error(`没有点位 ${step.tap}`)
      await this.#tapPoint(point, cfg, device)
      return
    }
    if (Array.isArray(step.tapXY)) {
      await this.#tapPoint({ x: step.tapXY[0], y: step.tapXY[1] }, cfg, device)
      return
    }
    if (typeof step.open === 'string') {
      this.state.phase = '打开应用'
      this.onChange()
      await device.open(step.open)
      return
    }
    if (typeof step.key === 'string') {
      await device.key(step.key)
      return
    }
  }

  async #tapPoint(point, cfg, device) {
    this.#checkStop()
    const app = await device.foreground()
    if (inGame(app, cfg) !== true) throw new Stop(`前台是「${app || '未知'}」`)
    const size = await device.size()
    if (size.width < 100 || size.height < 100) throw new Stop('拿不到屏幕尺寸')
    const x = clamp(Math.round(point.x * size.width), 0, size.width - 1)
    const y = clamp(Math.round(point.y * size.height), 0, size.height - 1)
    await device.tap(x, y)
    this.state.taps += 1
    this.state.phase = `点了 ${point.label ?? '屏幕'}`
    this.onChange()
  }

  async #waitForGame(timeoutMs, cfg, device) {
    const limit = Date.now() + (Number(timeoutMs) || 90000)
    let opened = false
    for (;;) {
      this.#checkStop()
      let app = ''
      try {
        app = await device.foreground()
      } catch {}
      if (inGame(app, cfg)) return
      if (opened !== true) {
        opened = true
        this.state.phase = '启动游戏'
        this.onChange()
        try {
          await device.open(cfg.package)
        } catch {}
      }
      if (Date.now() > limit) throw new Stop('游戏没到前台')
      await this.#sleep(2500)
    }
  }

  async #sleep(ms) {
    const until = Date.now() + Math.max(0, ms)
    while (Date.now() < until) {
      this.#checkStop()
      await new Promise((resolve) => setTimeout(resolve, Math.min(150, Math.max(0, until - Date.now()))))
    }
  }
}

export function inGame(app, cfg) {
  const name = String(app ?? '').toLowerCase()
  if (name === '') return false
  const words = Array.isArray(cfg.appMatch) && cfg.appMatch.length > 0 ? cfg.appMatch : ['星原']
  return words.some((word) => name.includes(String(word).toLowerCase()))
}

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value
}
