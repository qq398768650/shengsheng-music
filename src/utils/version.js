import { httpGet } from '@/utils/request'
import { author, name, version as currentVersion } from '../../package.json'
import { downloadFile, stopDownload, temporaryDirectoryPath } from '@/utils/fs'
import { getApkPath, getApkVersionCode, getFileMd5, getSupportedAbis, installApk, applyPatch } from '@/utils/nativeModules/utils'
import { APP_PROVIDER_NAME } from '@/config/constant'

/** 更新包下载镜像（按顺序回退；空串 = 直连 GitHub） */
const downloadMirrors = [
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
  '',
]

const abis = [
  'arm64-v8a',
  'armeabi-v7a',
  'x86_64',
  'x86',
  'universal',
]

// 分支用 HEAD / @main：仓库默认分支是 main，写死 master 会 404
const address = [
  // 国内镜像优先：raw.githubusercontent.com 在多数网络下不可直连
  [`https://ghfast.top/https://raw.githubusercontent.com/${author.name}/${name}/HEAD/publish/version.json`, 'direct'],
  [`https://cdn.jsdelivr.net/gh/${author.name}/${name}@main/publish/version.json`, 'direct'],
  [`https://fastly.jsdelivr.net/gh/${author.name}/${name}@main/publish/version.json`, 'direct'],
  [`https://gcore.jsdelivr.net/gh/${author.name}/${name}@main/publish/version.json`, 'direct'],
  [`https://raw.githubusercontent.com/${author.name}/${name}/HEAD/publish/version.json`, 'direct'],
]


const request = async(url, retryNum = 0) => {
  return new Promise((resolve, reject) => {
    httpGet(url, {
      timeout: 10000,
    }, (err, resp, body) => {
      if (err || resp.statusCode != 200) {
        ++retryNum >= 3
          ? reject(err || new Error(resp.statusMessage || resp.statusCode))
          : request(url, retryNum).then(resolve).catch(reject)
      } else resolve(body)
    })
  })
}

const getDirectInfo = async(url) => {
  return request(url).then(info => {
    if (info.version == null) throw new Error('failed')
    return info
  })
}

const getNpmPkgInfo = async(url) => {
  return request(url).then(json => {
    if (!json.versionInfo) throw new Error('failed')
    const info = JSON.parse(json.versionInfo)
    if (info.version == null) throw new Error('failed')
    return info
  })
}

export const getVersionInfo = async(index = 0) => {
  const [url, source] = address[index]
  let promise
  switch (source) {
    case 'direct':
      promise = getDirectInfo(url)
      break
    case 'npm':
      promise = getNpmPkgInfo(url)
      break
  }

  return promise.catch(async(err) => {
    index++
    if (index >= address.length) throw err
    return getVersionInfo(index)
  })
}

const getTargetAbi = async() => {
  const supportedAbis = await getSupportedAbis()
  for (const abi of abis) {
    if (supportedAbis.includes(abi)) return abi
  }
  return abis[abis.length - 1]
}
let downloadJobId = null
let downloadCancelled = false
const noop = (total, download) => {}
let apkSavePath

/** 取消正在进行的更新下载（增量、全量、换镜像重试都会立刻停下） */
export const cancelUpdateDownload = () => {
  downloadCancelled = true
  if (downloadJobId) {
    stopDownload(downloadJobId)
    downloadJobId = null
  }
}

const downloadWithMirrors = (url, savePath, onDownload) => {
  const downloadOnce = (index) => {
    if (downloadCancelled) return Promise.reject(new Error('cancelled'))
    const { jobId, promise } = downloadFile(downloadMirrors[index] + url, savePath, {
      progressInterval: 500,
      connectionTimeout: 20000,
      readTimeout: 30000,
      begin({ statusCode, contentLength }) {
        onDownload(contentLength, 0)
      },
      progress({ contentLength, bytesWritten }) {
        onDownload(contentLength, bytesWritten)
      },
    })
    downloadJobId = jobId
    return promise.catch((err) => {
      if (downloadCancelled) throw new Error('cancelled')
      if (index + 1 >= downloadMirrors.length) throw err
      onDownload(0, 0)
      return downloadOnce(index + 1)
    })
  }
  return downloadOnce(0)
}

/**
 * 下载新版本并唤起安装器。
 * @param {string} version 目标版本
 * @param {(total: number, loaded: number) => void} onDownload 进度回调
 * @param {(message: string) => void | null} onIncrementFail 增量失败回调（回退全量前）
 * @param {{ version: string, md5?: Record<string, string> } | null} patchBase 补丁基准
 *   （version.json 里的 patchBase：本机 APK 与它不一致时直接走全量）
 */
export const downloadNewVersion = async(version, onDownload = noop, onIncrementFail = null, patchBase = null) => {
  const abi = await getTargetAbi()
  const releaseBase = `https://github.com/${author.name}/${name}/releases/download/v${version}`

  downloadCancelled = false
  if (downloadJobId) stopDownload(downloadJobId)

  // 1. 增量：只拉 from→to 的 BSDIFF40 补丁，本地和已安装的 APK 合成
  if (currentVersion != version) {
    const patchPath = temporaryDirectoryPath + '/shengsheng-music.patch'
    const newApkPath = temporaryDirectoryPath + '/shengsheng-music-new.apk'
    try {
      // 本机 APK 与补丁基准不符时直接全量：省得白下补丁、合成出坏包再报错
      if (patchBase && patchBase.version == currentVersion) {
        const expect = patchBase.md5?.[abi]
        if (expect && await getFileMd5(await getApkPath()) != expect) {
          throw new Error('本机安装包与补丁基准不一致')
        }
      }
      await downloadWithMirrors(`${releaseBase}/patch-v${currentVersion}-to-v${version}-${abi}.bin`, patchPath, onDownload)
      await applyPatch(await getApkPath(), patchPath, newApkPath)
      // 合成结果必须能被系统正确解析出版本号，否则按失败处理回退全量
      if (!await getApkVersionCode(newApkPath)) throw new Error('合成后的 APK 无效')
      apkSavePath = newApkPath
      return await updateApp()
    } catch (err) {
      if (downloadCancelled) throw new Error('cancelled')
      const message = err?.message ?? String(err)
      console.log('[update] 增量更新不可用，回退全量:', message)
      if (onIncrementFail) onIncrementFail(message)
    }
  }

  // 2. 全量：镜像优先，直连 GitHub 兜底
  const savePath = temporaryDirectoryPath + '/shengsheng-music.apk'
  await downloadWithMirrors(`${releaseBase}/${name}-v${version}-${abi}.apk`, savePath, onDownload)
  apkSavePath = savePath
  return updateApp()
}

export const updateApp = async() => {
  if (!apkSavePath) throw new Error('apk Save Path is null')
  await installApk(apkSavePath, APP_PROVIDER_NAME)
}
