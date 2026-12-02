import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PanResponder, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native'
import Svg, { Circle, Defs, LinearGradient, Line, Path, Stop } from 'react-native-svg'

import { updateSetting } from '@/core/common'
import { useSetting } from '@/store/setting/hook'
import {
  applySoundEffect,
  useSoundEffectStatus,
} from '@/plugins/player/soundEffect'
import {
  bandKey,
  equalizerPresets,
  equalizerSetting,
  frequencies,
  normalizeSoundEffect,
  parseUserPresets,
} from '@/plugins/player/soundEffect/config'

import { ChipFlow, Sheet, Switch } from '@/newui/components'
import { FONT_SIZE, FONT_WEIGHT, SHEET, SPACING, useTheme } from '@/newui/theme'

export interface EqSheetProps {
  visible: boolean
  onClose: () => void
  /** 底部安全区（透传给 Sheet） */
  bottomInset?: number
}

/** 内置预设的中文名（与旧设置页的 i18n key `sound_effect_eq_*` 同源） */
const PRESET_LABELS: Record<string, string> = {
  pop: '流行',
  dance: '舞曲',
  rock: '摇滚',
  classical: '古典',
  vocal: '人声',
  slow: '慢歌',
  electronic: '电子乐',
  subwoofer: '重低音',
  soft: '柔和',
  viper: '蝰蛇车载低音炮',
}

const GAIN_MIN = -15
const GAIN_MAX = 15
const TRACK_H = 150

const clampGain = (value: number) => Math.round(Math.min(GAIN_MAX, Math.max(GAIN_MIN, value)) * 2) / 2

const formatGain = (value: number) => {
  const text = value.toFixed(1)
  return (value > 0 ? '+' : '') + (text.endsWith('.0') ? text.slice(0, -2) : text)
}

const formatFreq = (frequency: number) => frequency < 1000 ? String(frequency) : `${frequency / 1000}k`

/**
 * 频响曲线：10 段按倍频程均匀分布，横轴直接等距、纵轴 ±15 dB。
 * Catmull-Rom 转三次贝塞尔，避免折线看起来像心电图。
 */
const buildCurve = (gains: number[], width: number, height: number, pad: number) => {
  const innerW = Math.max(1, width - pad * 2)
  const innerH = Math.max(1, height - pad * 2)
  const points = gains.map((gain, i) => ({
    x: pad + (i / Math.max(1, gains.length - 1)) * innerW,
    y: pad + innerH / 2 - (gain / GAIN_MAX) * (innerH / 2),
  }))
  let line = `M ${points[0].x} ${points[0].y}`
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[i + 2] ?? points[i + 1]
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = p1.y + (p2.y - p0.y) / 6
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = p2.y - (p3.y - p1.y) / 6
    line += ` C ${cp1x} ${cp1y} ${cp2x} ${cp2y} ${p2.x} ${p2.y}`
  }
  const area = `${line} L ${points[points.length - 1].x} ${height} L ${points[0].x} ${height} Z`
  return { line, area, points }
}

const BandSlider = memo(({ frequency, value, disabled, index, onChange }: {
  frequency: number
  value: number
  disabled: boolean
  index: number
  onChange: (index: number, value: number) => void
}) => {
  const theme = useTheme()
  const [trackH, setTrackH] = useState(TRACK_H)
  const dragRef = useRef({ startY: 0, startValue: 0 })
  const lastSent = useRef(value)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => { lastSent.current = value }, [value])

  const push = useCallback((next: number) => {
    const clamped = clampGain(next)
    if (clamped === lastSent.current) return
    lastSent.current = clamped
    onChangeRef.current(index, clamped)
  }, [index])

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => !disabled,
    onMoveShouldSetPanResponder: () => !disabled,
    // 一旦开始调频段就别交给外层 Sheet 滚动
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: evt => {
      const half = trackH / 2
      const next = clampGain(((half - evt.nativeEvent.locationY) / half) * GAIN_MAX)
      dragRef.current = { startY: evt.nativeEvent.pageY, startValue: next }
      push(next)
    },
    onPanResponderMove: evt => {
      const dy = dragRef.current.startY - evt.nativeEvent.pageY
      push(dragRef.current.startValue + (dy / (trackH / 2)) * GAIN_MAX)
    },
  }), [disabled, push, trackH])

  const handleLayout = useCallback((evt: LayoutChangeEvent) => {
    const height = evt.nativeEvent.layout.height
    if (height > 0) setTrackH(height)
  }, [])

  const ratio = Math.max(-1, Math.min(1, value / GAIN_MAX))
  const knobTop = trackH / 2 - ratio * (trackH / 2) - 6

  return (
    <View style={styles.band}>
      <Text style={[styles.bandValue, { color: disabled ? theme.colors.text3 : theme.colors.text }]}>
        {formatGain(value)}
      </Text>
      <View
        style={styles.trackWrap}
        onLayout={handleLayout}
        {...pan.panHandlers}
      >
        <View style={[styles.track, { backgroundColor: disabled ? theme.colors.line : theme.colors.lineStrong }]} />
        <View style={[styles.zeroLine, { backgroundColor: theme.colors.hairline }]} />
        {value != 0 && (
          <View
            style={[styles.fill, {
              backgroundColor: disabled ? theme.colors.lineStrong : theme.colors.brand,
              top: value > 0 ? trackH / 2 - Math.abs(ratio) * (trackH / 2) : trackH / 2,
              height: Math.abs(ratio) * (trackH / 2),
            }]}
          />
        )}
        <View
          style={[styles.knob, {
            top: knobTop,
            backgroundColor: disabled ? theme.colors.text3 : theme.colors.brand,
            borderColor: theme.colors.bg,
          }]}
        />
      </View>
      <Text style={[styles.bandFreq, { color: theme.colors.text3 }]}>{formatFreq(frequency)}</Text>
    </View>
  )
})

BandSlider.displayName = 'NewUIEqBandSlider'

const Curve = ({ gains }: { gains: number[] }) => {
  const theme = useTheme()
  const [width, setWidth] = useState(0)
  const height = 92
  const pad = 6

  const handleLayout = useCallback((evt: LayoutChangeEvent) => {
    setWidth(evt.nativeEvent.layout.width)
  }, [])

  const curve = useMemo(() => width > 0 ? buildCurve(gains, width, height, pad) : null, [gains, width])

  return (
    <View style={[styles.curveBox, { backgroundColor: theme.colors.fill2, borderColor: theme.colors.line }]} onLayout={handleLayout}>
      {curve != null && (
        <Svg width={width} height={height}>
          <Defs>
            <LinearGradient id="eqFill" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={theme.colors.brand} stopOpacity="0.32" />
              <Stop offset="1" stopColor={theme.colors.brand} stopOpacity="0.02" />
            </LinearGradient>
          </Defs>
          <Line x1={pad} y1={height / 2} x2={width - pad} y2={height / 2} stroke={theme.colors.hairline} strokeWidth="1" strokeDasharray="3 4" />
          <Path d={curve.area} fill="url(#eqFill)" />
          <Path d={curve.line} stroke={theme.colors.brand} strokeWidth="2" fill="none" strokeLinejoin="round" strokeLinecap="round" />
          {curve.points.map((point, i) => (
            <Circle key={i} cx={point.x} cy={point.y} r="2.6" fill={theme.colors.brand} />
          ))}
        </Svg>
      )}
    </View>
  )
}

/**
 * 播放页音效浮层：重新设计的十段调音台。
 * 曲线 + 竖向推子 + 预设胶囊，一屏内调完，不用再进「完整设置」。
 * 设置键与桌面版一致（`player.soundEffect.biquadFilter.hz*`），调完由 configUpdated 事件自动重配 native。
 */
export const EqSheet = ({ visible, onClose, bottomInset }: EqSheetProps) => {
  const theme = useTheme()
  const setting = useSetting()
  const status = useSoundEffectStatus()
  const config = normalizeSoundEffect(setting)

  const userPresets = useMemo(
    () => parseUserPresets(setting['player.soundEffect.presets']).filter(item => item.type == 'equalizer'),
    [setting['player.soundEffect.presets']],
  )

  const handleBandChange = useCallback((index: number, value: number) => {
    updateSetting({ [bandKey(frequencies[index])]: value })
  }, [])

  const handleReset = useCallback(() => {
    updateSetting(equalizerSetting(frequencies.map(() => 0)))
  }, [])

  const handleEnable = useCallback((enable: boolean) => {
    updateSetting({ 'player.soundEffect.equalizer.enable': enable })
  }, [])

  const presetItems = useMemo(() => {
    const builtin = equalizerPresets.map(preset => {
      const gains = frequencies.map(f => Number(preset[('hz' + f) as keyof typeof preset]))
      return {
        key: preset.name,
        label: PRESET_LABELS[preset.name] ?? preset.name,
        active: config.gains.every((gain, i) => gain == gains[i]),
        gains,
      }
    })
    const custom = userPresets.map(preset => ({
      key: preset.id,
      label: preset.name,
      active: config.gains.every((gain, i) => gain == preset.config.gains[i]),
      gains: preset.config.gains,
    }))
    return [...builtin, ...custom]
  }, [config.gains, userPresets])

  const handlePresetSelect = useCallback((key: string) => {
    const target = presetItems.find(item => item.key === key)
    if (target != null) updateSetting(equalizerSetting(target.gains))
  }, [presetItems])

  return (
    <Sheet
      visible={visible}
      title="音效"
      subtitle="十段均衡器 · 拖动推子实时生效"
      onClose={onClose}
      bottomInset={bottomInset}
    >
      <Curve gains={config.gains} />

      <View style={styles.bands}>
        {frequencies.map((frequency, i) => (
          <BandSlider
            key={frequency}
            index={i}
            frequency={frequency}
            value={config.gains[i]}
            disabled={!config.equalizer}
            onChange={handleBandChange}
          />
        ))}
      </View>

      <View style={styles.chipArea}>
        <ChipFlow
          items={presetItems.map(item => ({ key: item.key, label: item.label, active: item.active }))}
          onSelect={handlePresetSelect}
        />
      </View>

      <View style={[styles.switchRow, { backgroundColor: theme.colors.fill2, borderColor: theme.colors.line }]}>
        <View style={styles.switchText}>
          <Text style={[styles.switchTitle, { color: theme.colors.text }]}>十段均衡器</Text>
          <Text style={[styles.switchHint, { color: theme.colors.text3 }]}>
            {status == 'loading' ? '正在应用…' : status == 'error' ? '应用失败，点此重试' : '关闭后恢复音频卸载，省电'}
          </Text>
        </View>
        {status == 'error'
          ? (
            <Text
              style={[styles.retry, { color: theme.colors.brand }]}
              onPress={() => { void applySoundEffect() }}
            >重试</Text>
            )
          : <Switch value={config.equalizer} onValueChange={handleEnable} />}
      </View>

      <View style={styles.footer}>
        <Text style={[styles.footerText, { color: theme.colors.text3 }]} onPress={handleReset}>
          重置均衡器
        </Text>
        <Text style={[styles.footerNote, { color: theme.colors.text3 }]}>±15 dB · 步进 0.5</Text>
      </View>
    </Sheet>
  )
}

EqSheet.displayName = 'NewUIEqSheet'

const styles = StyleSheet.create({
  curveBox: {
    marginTop: SPACING.lg,
    borderRadius: SHEET.rowRadius,
    borderWidth: 1,
    overflow: 'hidden',
    height: 92,
  },
  bands: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    marginTop: SPACING.lg,
  },
  band: {
    flex: 1,
    alignItems: 'center',
  },
  bandValue: {
    fontSize: 9,
    fontWeight: FONT_WEIGHT.bold,
    marginBottom: 6,
  },
  trackWrap: {
    width: 26,
    height: TRACK_H,
    alignItems: 'center',
    justifyContent: 'center',
  },
  track: {
    position: 'absolute',
    width: 4,
    height: '100%',
    borderRadius: 2,
  },
  zeroLine: {
    position: 'absolute',
    width: 14,
    height: 1,
    top: '50%',
  },
  fill: {
    position: 'absolute',
    width: 4,
    borderRadius: 2,
  },
  knob: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
  },
  bandFreq: {
    fontSize: 9,
    marginTop: 6,
  },
  chipArea: {
    marginTop: SPACING.lg,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SHEET.rowGap,
    paddingVertical: SHEET.rowPaddingY,
    paddingHorizontal: SHEET.rowPaddingX,
    borderRadius: SHEET.rowRadius,
    borderWidth: 1,
    marginTop: SPACING.lg,
  },
  switchText: {
    flex: 1,
    minWidth: 0,
  },
  switchTitle: {
    fontSize: FONT_SIZE.bodyLg,
    fontWeight: FONT_WEIGHT.extraBold,
  },
  switchHint: {
    fontSize: FONT_SIZE.caption,
    marginTop: 2,
  },
  retry: {
    fontSize: FONT_SIZE.body,
    fontWeight: FONT_WEIGHT.bold,
    paddingHorizontal: 10,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: SPACING.md,
  },
  footerText: {
    fontSize: FONT_SIZE.caption,
    textDecorationLine: 'underline',
    paddingVertical: 4,
  },
  footerNote: {
    fontSize: FONT_SIZE.caption,
  },
})
