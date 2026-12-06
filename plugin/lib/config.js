import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const DATA_DIR = path.join(here, '..', 'data')
export const CONFIG_PATH = path.join(DATA_DIR, 'scenarios.json')
export const HISTORY_PATH = path.join(DATA_DIR, 'history.json')

export const DEFAULT_CONFIG = {
  v: 1,
  package: 'com.manjuu.promilia.cloud',
  appMatch: ['星原', 'promilia'],
  calibrated: false,
  maxRunMs: 1800000,
  points: {
    center: { x: 0.5, y: 0.55, label: '画面中央' },
    attack: { x: 0.855, y: 0.765, label: '普攻' },
    skill: { x: 0.735, y: 0.855, label: '技能' },
    burst: { x: 0.93, y: 0.68, label: '大招' },
    dodge: { x: 0.945, y: 0.885, label: '闪避' },
    jump: { x: 0.885, y: 0.93, label: '跳跃' },
    menu: { x: 0.965, y: 0.07, label: '菜单' },
    close: { x: 0.9, y: 0.1, label: '关闭弹窗' },
    claim: { x: 0.82, y: 0.85, label: '领取' },
    start: { x: 0.5, y: 0.8, label: '开始游戏' },
  },
  routines: {
    battle: {
      title: '战斗连点',
      loop: true,
      durationMs: 900000,
      steps: [
        { ensureGame: true, timeoutMs: 90000 },
        { tap: 'attack' }, { wait: 450 },
        { tap: 'attack' }, { wait: 450 },
        { tap: 'skill' }, { wait: 800 },
        { tap: 'attack' }, { wait: 600 },
        { tap: 'dodge' }, { wait: 1200 },
      ],
    },
    story: {
      title: '跳过剧情',
      loop: true,
      durationMs: 600000,
      steps: [
        { ensureGame: true, timeoutMs: 90000 },
        { tap: 'center' }, { wait: 700 },
      ],
    },
    collect: {
      title: '挂机采集',
      loop: true,
      durationMs: 600000,
      steps: [
        { ensureGame: true, timeoutMs: 90000 },
        { tap: 'center' }, { wait: 2500 },
      ],
    },
    daily: {
      title: '每日领取',
      loop: false,
      steps: [
        { ensureGame: true, timeoutMs: 90000 },
        { wait: 6000 },
        { tap: 'close' }, { wait: 900 },
        { tap: 'claim' }, { wait: 900 },
        { tap: 'close' }, { wait: 900 },
      ],
    },
  },
}

function merge(base, override) {
  if (override === null || typeof override !== 'object' || Array.isArray(override)) return override === undefined ? base : override
  const out = Array.isArray(base) ? base.slice() : { ...base }
  for (const [key, value] of Object.entries(override)) {
    const current = out[key]
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && current !== null && typeof current === 'object' && !Array.isArray(current)) {
      out[key] = merge(current, value)
    } else {
      out[key] = value
    }
  }
  return out
}

export function loadConfig() {
  let file = {}
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
  } catch {
    file = {}
  }
  const cfg = merge(DEFAULT_CONFIG, file)
  cfg.points = typeof cfg.points === 'object' && cfg.points !== null ? cfg.points : {}
  cfg.routines = typeof cfg.routines === 'object' && cfg.routines !== null ? cfg.routines : {}
  return cfg
}

export function readHistory() {
  try {
    const list = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'))
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export function appendHistory(entry) {
  const list = readHistory()
  list.unshift(entry)
  try {
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(list.slice(0, 60)))
  } catch {}
}

export function clearHistory() {
  try {
    fs.writeFileSync(HISTORY_PATH, '[]')
  } catch {}
}
