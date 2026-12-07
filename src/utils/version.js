import { httpGet } from '@/utils/request'
import { author, name, version as currentVersion } from '../../package.json'
import { downloadFile, stopDownload, temporaryDirectoryPath } from '@/utils/fs'
import { getApkPath, getApkVersionCode, getSupportedAbis, installApk, applyPatch } from '@/utils/nativeModules/utils'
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
const noop = (total, download) => {}
let apkSavePath

const downloadWithMirrors = (url, savePath, onDownload) => {
  const downloadOnce = (index) => {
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
      if (index + 1 >= downloadMirrors.length) throw err
      onDownload(0, 0)
      return downloadOnce(index + 1)
    })
  }
  return downloadOnce(0)
}

export const downloadNewVersion = async(version, onDownload = noop, onIncrementFail = null) => {
  const abi = await getTargetAbi()
  const releaseBase = `https://github.com/${author.name}/${name}/releases/download/v${version}`

  if (downloadJobId) stopDownload(downloadJobId)

  // 1. 增量：只拉 from→to 的 BSDIFF40 补丁，本地和已安装的 APK 合成
  if (currentVersion != version) {
    const patchPath = temporaryDirectoryPath + '/shengsheng-music.patch'
    const newApkPath = temporaryDirectoryPath + '/shengsheng-music-new.apk'
    try {
      await downloadWithMirrors(`${releaseBase}/patch-v${currentVersion}-to-v${version}-${abi}.bin`, patchPath, onDownload)
      await applyPatch(await getApkPath(), patchPath, newApkPath)
      // 合成结果必须能被系统正确解析出版本号，否则按失败处理回退全量
      if (!await getApkVersionCode(newApkPath)) throw new Error('合成后的 APK 无效')
      apkSavePath = newApkPath
      return await updateApp()
    } catch (err) {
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
