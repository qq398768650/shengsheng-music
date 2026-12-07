import { USER_API_SCRIPT_MAX_SIZE } from '@/config/constant'
import { BUILTIN_USER_API_MIRRORS, BUILTIN_USER_API_NAME, BUILTIN_USER_API_PAGE } from '@/config/builtinUserApi'
import { action, state } from '@/store/userApi'
import { addUserApi, getUserApiScript, removeUserApi as removeUserApiFromStore, setUserApiAllowShowUpdateAlert as setUserApiAllowShowUpdateAlertFromStore, updateUserApiScript } from '@/utils/data'
import { destroy, loadScript } from '@/utils/nativeModules/userApi'
import { log as writeLog } from '@/utils/log'
import { httpFetch } from '@/utils/request'


export const setUserApi = async(apiId: string) => {
  global.lx.qualityList = {}
  setUserApiStatus(false, 'initing')

  const target = state.list.find(api => api.id === apiId)
  if (!target) throw new Error('api not found')
  const script = await getUserApiScript(target.id)
  loadScript({ ...target, script })
}

export const destroyUserApi = () => {
  destroy()
}


export const setUserApiStatus: typeof action['setStatus'] = (status, message) => {
  action.setStatus(status, message)
}

export const setUserApiList: typeof action['setUserApiList'] = (list) => {
  action.setUserApiList(list)
}

export const importUserApi = async(script: string, url?: string) => {
  const info = await addUserApi(script, url)
  action.addUserApi(info)
}

/** 内置音源：官方只有「下载中心」页面 + 一堆带版本号的文件，得自己挑最高的那份 */
const pickNewestScriptUrl = (html: string): string | null => {
  const re = /https?:\/\/[^"'\s]*xinghai-music-sourcev(\d+)\.(\d+)\.(\d+)\.js/g
  let bestUrl: string | null = null
  let bestVer = [-1, -1, -1]
  let match = re.exec(html)
  while (match != null) {
    const ver = [Number(match[1]), Number(match[2]), Number(match[3])]
    const newer = ver[0] > bestVer[0] ||
      (ver[0] === bestVer[0] && (ver[1] > bestVer[1] ||
        (ver[1] === bestVer[1] && ver[2] > bestVer[2])))
    if (newer) {
      bestVer = ver
      bestUrl = match[0]
    }
    match = re.exec(html)
  }
  return bestUrl
}

const readText = async(url: string, timeout = 30000): Promise<string> => {
  const resp = await httpFetch(url, { method: 'get', timeout }).promise
  const body = resp.body as unknown
  if (typeof body === 'string') return body
  // 极少数情况下响应被当 JSON 解析了，退回原始序列化，别直接 [object Object]
  try { return JSON.stringify(body) } catch { return String(body) }
}

/** 官方下载站经常十秒以上才吐数据，默认 15s 太紧，失败再补两次 */
const readTextWithRetry = async(url: string, retry = 2): Promise<string> => {
  let lastErr: unknown
  for (let i = 0; i <= retry; i++) {
    try {
      return await readText(url)
    } catch (err) {
      lastErr = err
      writeLog.warn(`[builtin api] 请求失败(${i + 1}/${retry + 1}): ${url} - ${(err as Error).message}`)
    }
  }
  throw lastErr
}

/** 拉内置音源脚本：先解析官方下载页，页面上挑不出来就用仓库镜像兜底 */
const fetchBuiltinScript = async(): Promise<string> => {
  const problems: string[] = []
  try {
    const html = await readTextWithRetry(BUILTIN_USER_API_PAGE)
    const url = pickNewestScriptUrl(html)
    if (url) {
      const script = await readTextWithRetry(url)
      if (script.length < USER_API_SCRIPT_MAX_SIZE) return script
      problems.push(`脚本过大(${script.length})`)
    } else {
      problems.push(`下载页未匹配到链接(页面 ${html.length} 字节: ${html.slice(0, 80).replace(/\s+/g, ' ')})`)
    }
  } catch (err) {
    problems.push(`下载页请求失败: ${(err as Error).message}`)
  }
  for (const mirror of BUILTIN_USER_API_MIRRORS) {
    try {
      const script = await readTextWithRetry(mirror)
      if (script.includes('@version') && script.length < USER_API_SCRIPT_MAX_SIZE) return script
      problems.push(`镜像内容异常(${mirror.slice(0, 40)}…)`)
    } catch (err) {
      problems.push(`镜像失败: ${(err as Error).message}`)
    }
  }
  writeLog.warn(`[builtin api] 拉取失败: ${problems.join('；')}`)
  throw new Error(problems.join('；'))
}

/** 按导入时缓存的链接重抓脚本并覆盖本地，不切源；是否重载交给 apiSource 层 */
export const refreshUserApi = async(id: string): Promise<LX.UserApi.UserApiInfo> => {
  const target = state.list.find(api => api.id === id)
  if (!target) throw new Error('api not found')
  let script: string
  if (target.name === BUILTIN_USER_API_NAME) {
    script = await fetchBuiltinScript()
  } else {
    if (!target.importUrl) throw new Error('No cached import URL')
    script = await readText(target.importUrl)
  }
  if (script.length > USER_API_SCRIPT_MAX_SIZE) throw new Error('Script too large')
  const updated = await updateUserApiScript(id, script)
  action.setUserApiList(state.list.map(api => api.id === id ? updated : api))
  return updated
}

const parseScriptVersion = (ver?: string): number[] | null => {
  if (!ver) return null
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(ver)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

const compareVersion = (a: number[], b: number[]) => {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

/**
 * 内置音源启动自检：官方发了新版就悄悄换掉本地那份。
 * 返回 true 表示脚本被替换过，调用方决定要不要重载当前源。
 */
export const refreshBuiltinUserApiIfNewer = async(): Promise<boolean> => {
  const target = state.list.find(api => api.name === BUILTIN_USER_API_NAME)
  if (!target) return false
  let script: string
  try {
    script = await fetchBuiltinScript()
  } catch (err) {
    writeLog.warn(`[builtin api] 检查更新失败: ${(err as Error).message}`)
    return false
  }
  const next = parseScriptVersion(/@version\s+(\S+)/.exec(script)?.[1])
  const prev = parseScriptVersion(target.version)
  if (!next) {
    writeLog.warn('[builtin api] 远端脚本没有版本号，跳过更新')
    return false
  }
  if (prev && compareVersion(next, prev) <= 0) return false
  const updated = await updateUserApiScript(target.id, script)
  action.setUserApiList(state.list.map(api => api.id === target.id ? updated : api))
  log.info(`[builtin api] 已更新到 v${next.join('.')}`)
  return true
}

export const removeUserApi = async(ids: string[]) => {
  const list = await removeUserApiFromStore(ids)
  action.setUserApiList(list)
}

export const setUserApiAllowShowUpdateAlert = async(id: string, enable: boolean) => {
  await setUserApiAllowShowUpdateAlertFromStore(id, enable)
  action.setUserApiAllowShowUpdateAlert(id, enable)
}

export const log = {
  r_info(...params: any[]) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    writeLog.info(...params)
  },
  r_warn(...params: any[]) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    writeLog.warn(...params)
  },
  r_error(...params: any[]) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    writeLog.error(...params)
  },
  log(...params: any[]) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    if (global.lx.isEnableUserApiLog) writeLog.info(...params)
  },
  info(...params: any[]) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    if (global.lx.isEnableUserApiLog) writeLog.info(...params)
  },
  warn(...params: any[]) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    if (global.lx.isEnableUserApiLog) writeLog.warn(...params)
  },
  error(...params: any[]) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    if (global.lx.isEnableUserApiLog) writeLog.error(...params)
  },
}
