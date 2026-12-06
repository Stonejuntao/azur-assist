// 两种触摸后端：ADB（首选，云游戏也能用）与 dsh-go 手机桥（备用，需要 DSH 截得到屏）。
import { AdbPhone } from './adb.js'

export class BridgePhone {
  constructor(bridge) {
    this.bridge = bridge
  }

  async ensure() {
    await this.bridge.ensure()
  }

  async foreground() {
    const shot = await this.bridge.screen({ image: false })
    return shot.app
  }

  async size() {
    const shot = await this.bridge.screen({ image: true })
    if (shot.hasImage !== true) throw new Error('DSH 截不到画面')
    return { width: shot.width, height: shot.height }
  }

  async tap(x, y) {
    const shot = await this.bridge.screen({ image: true })
    if (shot.hasImage !== true || shot.screenId === '') throw new Error('DSH 截不到画面')
    await this.bridge.tap({ observation: shot.screenId, x, y })
  }

  async swipe() {
    throw new Error('桥接模式不支持滑动')
  }

  async key(name) {
    await this.bridge.key(name)
  }

  async open(pkg) {
    await this.bridge.openApp(pkg)
  }

  async capture() {
    const shot = await this.bridge.screen({ image: true })
    return { size: { width: shot.width, height: shot.height }, bytes: shot.hasImage ? 1 : 0 }
  }

  async close() {}
}

export function makePhone({ bridge, config }) {
  if (config?.adb?.enabled === true) return new AdbPhone({ address: config.adb.address ?? '127.0.0.1:5555' })
  return new BridgePhone(bridge)
}
