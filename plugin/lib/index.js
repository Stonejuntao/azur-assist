// 星原助手：用 ADB（或 dsh-go 手机桥）在《云·蓝色星原：旅谣》里模拟手指点屏幕。
// 只发真实的触摸动作，不碰游戏数据包。
import fs from 'node:fs'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { PhoneBridge } from './bridge.js'
import { CONFIG_PATH, clearHistory, loadConfig, readHistory } from './config.js'
import { makePhone } from './device.js'
import { Runner } from './runner.js'

export const name = 'local-azur-assist'

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    // 大脑看护：引擎在，大脑就该在。掉线就拉起来（对付崩溃和引擎重启）
    const BRAIN = process.env.DSH_AZUR_BRAIN || '/root/workspace/brain/brain.py'
    const brainUp = () => new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port: 8521 })
      const done = (value) => { try { socket.destroy() } catch {} ; resolve(value) }
      socket.setTimeout(800)
      socket.once('connect', () => done(true))
      socket.once('timeout', () => done(false))
      socket.once('error', () => done(false))
    })
    const ensureBrain = async () => {
      if (await brainUp()) return
      try {
        const child = spawn('python3', [BRAIN], { detached: true, stdio: 'ignore' })
        child.unref()
      } catch {}
    }
    ensureBrain()
    const brainTimer = setInterval(ensureBrain, 20000)
    try { ctx.effect(() => () => clearInterval(brainTimer)) } catch {}

    const bridge = new PhoneBridge()
    let cfg = loadConfig()
    let cfgMtime = 0
    const getConfig = () => {
      try {
        const stat = fs.statSync(CONFIG_PATH)
        if (stat.mtimeMs !== cfgMtime) {
          cfgMtime = stat.mtimeMs
          cfg = loadConfig()
        }
      } catch {}
      return cfg
    }
    const listeners = new Set()
    const notify = () => {
      for (const fn of [...listeners]) {
        try {
          fn()
        } catch {}
      }
    }
    const cache = { key: '', phone: null }
    const getPhone = () => {
      const conf = getConfig()
      const key = conf.adb?.enabled === true ? `adb:${conf.adb.address ?? ''}` : 'bridge'
      if (cache.key !== key) {
        cache.key = key
        cache.phone = makePhone({ bridge, config: conf })
      }
      return cache.phone
    }
    const backend = () => (getConfig().adb?.enabled === true ? 'ADB' : '桥接')
    const runner = new Runner({ phone: getPhone, getConfig, onChange: notify })

    const ticker = setInterval(() => {
      if (runner.running) notify()
    }, 1000)
    try {
      ctx.effect(() => () => clearInterval(ticker))
    } catch {}

    const start = (id) => {
      const conf = getConfig()
      if (conf.adb?.enabled === true) {
        // ADB 后端不需要 DSH 的截屏通道，直接开始
      } else if (bridge.available() !== true) {
        return { toast: '手机操控没开' }
      }
      const result = runner.start(id)
      return result.ok === true ? { toast: `开始${result.title}` } : { toast: result.reason }
    }

    ctx.dshGo.on('open-home', () => ({ open: 'panel:home' }))
    ctx.dshGo.on('battle-toggle', () => {
      if (runner.running) {
        runner.stop()
        return { toast: '停下了' }
      }
      return start('battle')
    })
    ctx.dshGo.on('story', () => start('story'))
    ctx.dshGo.on('stop', () => {
      if (!runner.running) return { toast: '现在没在跑' }
      runner.stop()
      return { toast: '停下了' }
    })

    ctx.dshGo.strip('status', (scope, emit) => {
      const push = () => {
        const snap = runner.snapshot()
        const ready = getConfig().calibrated === true
        emit({
          text: snap.running ? `${snap.title} ${clock(Date.now() - snap.startedAt)}` : ready ? `星原 · 待机 · ${backend()}` : '星原 · 待标定',
          tone: snap.running ? 'good' : undefined,
        })
      }
      push()
      listeners.add(push)
      return () => listeners.delete(push)
    })

    ctx.dshGo.panel('home', {
      view: () => ({
        type: 'stack',
        title: '星原助手',
        children: [
          { type: 'metric', label: '状态', value: { $: 'data.status' }, tone: { $: 'data.tone' }, caption: { $: 'data.caption' } },
          { type: 'callout', text: { $: 'data.note' }, tone: { $: 'data.noteTone' } },
          { type: 'progress', value: { $: 'data.progress' }, max: 100, label: '本轮进度', caption: { $: 'data.phase' } },
          {
            type: 'actions',
            items: [
              { label: '启动游戏', action: 'launch', icon: 'play' },
              { label: '战斗连点', action: { id: 'run', args: { routine: 'battle' } }, style: 'primary' },
              { label: '跳过剧情', action: { id: 'run', args: { routine: 'story' } }, },
              { label: '停下', action: 'stop', icon: 'stop' },
            ],
          },
          {
            type: 'keyValue',
            items: [
              ['通道', { $: 'data.backend' }],
              ['前台', { $: 'data.fg' }],
              ['已点', { $: 'data.taps' }],
              ['最近', { $: 'data.recent' }],
            ],
          },
        ],
      }),
      data: (scope, emit) => {
        const push = () => {
          const snap = runner.snapshot()
          const ready = getConfig().calibrated === true
          emit({
            status: snap.running ? `${snap.title} ${clock(Date.now() - snap.startedAt)}` : '待机',
            tone: snap.running ? 'good' : 'info',
            caption: snap.running ? `已点 ${snap.taps} 次` : '游戏在前台才动手',
            note: ready ? `走 ${backend()} 通道；云游戏也在前台才点。` : '坐标还没标定，先让助手对一次画面。',
            noteTone: ready ? 'info' : 'warn',
            progress: snap.running ? snap.progress : 0,
            phase: snap.running ? snap.phase : '待机',
            taps: String(snap.taps),
            backend: backend(),
            fg: bridge.lastApp || '—',
            recent: lastRunText(),
          })
        }
        push()
        listeners.add(push)
        return () => listeners.delete(push)
      },
      actions: {
        run(scope, event) {
          const id = String(event?.value?.routine ?? '')
          const result = runner.start(id)
          if (result.ok !== true) return { toast: result.reason }
          return { toast: `开始${result.title}`, refresh: true }
        },
        launch() {
          return {
            pending: { label: '正在启动', timeoutMs: 60000 },
            result: async () => {
              await getPhone().open(getConfig().package)
              return { toast: '游戏打开了' }
            },
          }
        },
        stop() {
          if (!runner.running) return { toast: '现在没在跑' }
          runner.stop()
          return { toast: '停下了' }
        },
        look() {
          return {
            pending: { label: '看一眼画面', timeoutMs: 30000 },
            result: async () => {
              const device = getPhone()
              await device.ensure()
              const app = await device.foreground()
              const shot = await device.capture()
              const size = shot.size ?? { width: 0, height: 0 }
              return { toast: `${short(app || '未知', 14)} ${size.width}×${size.height}` }
            },
          }
        },
      },
    })

    ctx.dshGo.panel('routines', {
      view: () => {
        const conf = getConfig()
        const items = Object.entries(conf.routines).map(([id, routine]) => ({
          title: routine.title ?? id,
          subtitle: describe(routine),
          trailing: routine.calibrated === false ? '待标定' : '开始',
          action: { id: 'run', args: { routine: id } },
        }))
        const points = Object.entries(conf.points)
          .slice(0, 24)
          .map(([id, point]) => [point.label ?? id, `${Math.round(Number(point.x) * 100)}% · ${Math.round(Number(point.y) * 100)}%`])
        return {
          type: 'stack',
          title: '套路与点位',
          children: [
            { type: 'callout', text: `点一行就开始；当前走 ${backend()} 通道，游戏要在前台。`, tone: 'info' },
            { type: 'list', items },
            { type: 'text', text: '点位（相对画面的百分比）', tone: 'muted' },
            { type: 'keyValue', items: points },
          ],
        }
      },
      data: (scope, emit) => {
        const push = () => emit({})
        push()
        listeners.add(push)
        return () => listeners.delete(push)
      },
      actions: {
        run(scope, event) {
          const id = String(event?.value?.routine ?? '')
          const result = runner.start(id)
          if (result.ok !== true) return { toast: result.reason }
          return { toast: `开始${result.title}`, refresh: true }
        },
      },
    })

    ctx.dshGo.panel('log', {
      view: () => ({
        type: 'stack',
        title: '运行记录',
        children: [
          { type: 'table', columns: ['时间', '套路', '点击', '结果'], rows: { $: 'data.rows' } },
          { type: 'actions', items: [{ label: '清空记录', action: 'clear', icon: 'delete' }] },
        ],
      }),
      data: (scope, emit) => {
        const push = () => emit({ rows: historyRows() })
        push()
        listeners.add(push)
        return () => listeners.delete(push)
      },
      actions: {
        clear() {
          clearHistory()
          return { toast: '记录清空了', refresh: true }
        },
      },
    })
  })
}

function clock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

function short(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : `${clean.slice(0, max)}…`
}

function lastRunText() {
  const [latest] = readHistory()
  if (latest === undefined) return '还没跑过'
  const when = typeof latest.at === 'string' ? latest.at.slice(5, 16).replace('T', ' ') : ''
  return short(`${when} ${latest.title ?? ''} ${latest.result ?? ''}`, 24)
}

function historyRows() {
  return readHistory()
    .slice(0, 8)
    .map((entry) => {
      const when = typeof entry.at === 'string' ? entry.at.slice(5, 16).replace('T', ' ') : '—'
      return [when, short(entry.title ?? '—', 10), String(entry.taps ?? 0), short(entry.result ?? '—', 8)]
    })
}

function describe(routine) {
  const steps = Array.isArray(routine.steps) ? routine.steps.length : 0
  const minutes = routine.durationMs ? Math.round(routine.durationMs / 60000) : 0
  const taps = (Array.isArray(routine.steps) ? routine.steps : []).filter((step) => step?.tap !== undefined || Array.isArray(step?.tapXY)).length
  return `${steps} 步 · 每轮 ${taps} 点${minutes > 0 ? ` · 约 ${minutes} 分钟` : ''}${routine.loop === true ? ' · 循环' : ''}`
}
