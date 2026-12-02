import { memo } from 'react'
import { StyleSheet, View } from 'react-native'

import Setting from '@/screens/Home/Views/Setting'

/**
 * 完整设置（经典界面）：新 UI 设定页只保留外观 / 数据与缓存 / 关于，
 * 音效、车机歌词、自定义音源等入口仍走旧设置页，这里原样复用。
 */
export const ClassicSettingScreen = memo(() => (
  <View style={styles.container}>
    <Setting />
  </View>
))

const styles = StyleSheet.create({
  container: { flex: 1 },
})
