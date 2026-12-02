/**
 * 新 UI 的版本更新总线（内存级单例，只服务 src/newui）。
 * 旧启动链路的 checkUpdate → VersionModal 在新 UI 下不再挂载，
 * 这里复用 core 同款数据源（publish/version.json + GitHub Release 包），
 * 用新 UI 自己的浮层承接，行为对齐旧流程：命中忽略版本则不限时提示。
 */
import { useSyncExternalStore } from 'react'

import { compareVer } from '@/utils'
import { getIgnoreVersion, saveIgnoreVersion } from '@/utils/data'
import { downloadNewVersion, getVersionInfo } from '@/utils/version'

import { NEW_UI_APP_VERSION } from '@/newui/const'

export interface AppRelease {
  version: string
  desc: string
}

/** idle 空闲 / checking 查询中 / available 有待装版本 / downloading 下载包 / error 查询失败 */
export type AppUpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'error'

export interface AppUpdateState {
  phase: AppUpdatePhase
  release: AppRelease | null
  /** 浮层是否展示（下载中强行保持展示，避免用户看不见进度） */
  visible: boolean
  loaded: number
  total: number
}

let state: AppUpdateState = {
  phase: 'idle',
  release: null,
  visible: false,
  loaded: 0,
  total: 0,
}

const listeners = new Set<() => void>()

const patch = (next: Partial<AppUpdateState>) => {
  state = { ...state, ...next }
  for (const listener of [...listeners]) listener()
}

export const getAppUpdateState = (): AppUpdateState => state

export const subscribeAppUpdate = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 订阅当前更新状态（useSyncExternalStore，快照即同引用对象） */
export const useAppUpdateState = (): AppUpdateState =>
  useSyncExternalStore(subscribeAppUpdate, getAppUpdateState, getAppUpdateState)

/**
 * 查询是否有新版本。
 * manual = true 用于「关于 → 检查更新」的主动触发：跳过忽略名单，结果交给调用方提示。
 */
export const checkAppUpdate = async(manual = false): Promise<'latest' | 'available' | 'error'> => {
  if (state.phase == 'checking' || state.phase == 'downloading') return 'error'
  patch({ phase: 'checking' })
  try {
    const { version, desc } = await getVersionInfo()
    if (compareVer(NEW_UI_APP_VERSION, version) != -1) {
      patch({ phase: 'idle', release: null })
      return 'latest'
    }
    if (!manual && version == await getIgnoreVersion()) {
      patch({ phase: 'idle', release: null })
      return 'latest'
    }
    patch({
      phase: 'available',
      release: { version, desc: desc || '' },
      visible: true,
      loaded: 0,
      total: 0,
    })
    return 'available'
  } catch {
    // 网络失败静默：更新检查不该打断启动或操作
    patch({ phase: 'error' })
    return 'error'
  }
}

/** 开始下载；下载完成由 utils/version 直接唤起系统安装器 */
export const downloadAppUpdate = (): void => {
  const release = state.release
  if (!release || state.phase == 'downloading') return
  patch({ phase: 'downloading', loaded: 0, total: 0 })
  void downloadNewVersion(release.version, (total, loaded) => {
    patch({ total, loaded })
  }).then(() => {
    // 系统安装界面已经顶上来，浮层到此收尾
    patch({ phase: 'idle', visible: false })
  }).catch(() => {
    patch({ phase: 'available' })
  })
}

export const dismissAppUpdate = (): void => {
  if (state.phase == 'downloading') return
  patch({ visible: false })
}

export const ignoreAppUpdate = (): void => {
  const version = state.release?.version
  if (version) void saveIgnoreVersion(version)
  patch({ visible: false })
}
