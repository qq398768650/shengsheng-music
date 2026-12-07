import { memo } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import { GhostButton, Sheet } from '@/newui/components'
import { NEW_UI_APP_VERSION } from '@/newui/const'
import { FONT_SIZE, FONT_WEIGHT, useTheme } from '@/newui/theme'
import {
  cancelAppUpdateDownload,
  downloadAppUpdate,
  ignoreAppUpdate,
  useAppUpdateState,
} from '@/newui/utils/appUpdate'

export interface UpdateSheetProps {
  visible: boolean
  onClose: () => void
  /** 底部安全区（透传给 Sheet） */
  bottomInset?: number
}

const fmtBytes = (bytes: number): string => {
  if (!(bytes > 0)) return '0 MB'
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1024 / 1024))} MB`
}

/**
 * 新版本提示浮层：版本号 + 更新说明 + 下载进度。
 * 下载走 utils/version.downloadNewVersion（国内镜像优先），完成后由它唤起系统安装器。
 */
export const UpdateSheet = memo(({ visible, onClose, bottomInset }: UpdateSheetProps) => {
  const theme = useTheme()
  const state = useAppUpdateState()
  const release = state.release
  const downloading = state.phase == 'downloading'
  const percent = state.total > 0
    ? Math.min(100, Math.round((state.loaded / state.total) * 100))
    : 0

  if (!release) return null

  return (
    <Sheet
      visible={visible}
      title={`发现新版本 v${release.version}`}
      subtitle={`当前 v${NEW_UI_APP_VERSION} · 覆盖安装即可，数据不会丢`}
      onClose={onClose}
      bottomInset={bottomInset}
    >
      <Text style={[styles.desc, { color: theme.colors.text2 }]}>
        {release.desc || '本次更新包含若干优化与修复。'}
      </Text>

      {state.note
        ? (
          <Text style={[styles.note, { color: theme.colors.text3 }]}>
            {state.note}
          </Text>
        )
        : null}

      {downloading
        ? (
          <View style={styles.progressWrap}>
            <View style={[styles.track, { backgroundColor: theme.colors.fill2 }]}>
              <View
                style={[
                  styles.bar,
                  { backgroundColor: theme.colors.brand, width: `${percent}%` },
                ]}
              />
            </View>
            <Text style={[styles.progressText, { color: theme.colors.text3 }]}>
              {state.total > 0
                ? `${percent}% · ${fmtBytes(state.loaded)} / ${fmtBytes(state.total)}`
                : '正在连接下载源…'}
            </Text>
          </View>
        )
        : null}

      <GhostButton
        label={downloading ? '取消下载' : '立即更新'}
        solid={!downloading}
        onPress={downloading ? cancelAppUpdateDownload : downloadAppUpdate}
        style={styles.primaryBtn}
      />

      <View style={styles.links}>
        <Text
          style={[styles.link, { color: theme.colors.text3 }]}
          onPress={downloading ? undefined : onClose}
          suppressHighlighting
        >
          以后再说
        </Text>
        <Text
          style={[styles.link, { color: theme.colors.text3 }]}
          onPress={downloading ? undefined : ignoreAppUpdate}
          suppressHighlighting
        >
          忽略此版本
        </Text>
      </View>
    </Sheet>
  )
})

UpdateSheet.displayName = 'NewUiUpdateSheet'

const styles = StyleSheet.create({
  desc: {
    fontSize: FONT_SIZE.smallLg,
    lineHeight: 21,
    paddingTop: 4,
  },
  progressWrap: {
    marginTop: 16,
  },
  note: {
    marginTop: 10,
    fontSize: FONT_SIZE.caption,
    lineHeight: 18,
  },
  track: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  bar: {
    height: 6,
    borderRadius: 3,
  },
  progressText: {
    marginTop: 8,
    fontSize: FONT_SIZE.caption,
    fontWeight: FONT_WEIGHT.medium,
  },
  primaryBtn: {
    marginTop: 20,
  },
  links: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 14,
    paddingHorizontal: 4,
  },
  link: {
    fontSize: FONT_SIZE.small,
    paddingVertical: 6,
  },
})
