import React, { useRef, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react-native'
import type { SiteId } from '../../shared/contract'
import { useDemo } from '../demo'
import { Button, Text } from '../ui'
import CalendarDate from './CalendarDate'
import { addDays } from './finder'
import { dateName, errorText, siteFor } from './format'

export const lime = '#B9FF5E'
export const styles = StyleSheet.create({
  page: { gap: 24, paddingBottom: 24 },
  block: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  apart: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  rule: { borderTopWidth: 1, paddingTop: 16, gap: 8 },
  heading: { fontSize: 24, lineHeight: 28, letterSpacing: -0.7 },
  small: { fontSize: 14, lineHeight: 20, color: '#464646' },
  numbers: { fontVariant: ['tabular-nums'] },
  input: {
    borderWidth: 1,
    borderRadius: 0,
    padding: 12,
    minHeight: 52,
    fontFamily: 'Space400',
    fontSize: 16,
    color: '#000',
    backgroundColor: '#fff',
  },
  chip: {
    minHeight: 48,
    minWidth: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 6,
  },
  panel: { backgroundColor: '#F8F8F8', padding: 16, gap: 8 },
})
export function Note({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return (
    <Text
      accessibilityRole={error ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      weight={500}
      style={{ color: error ? '#D40C1A' : '#000' }}
    >
      {children}
    </Text>
  )
}

// Guard immediately, including taps before the loading state has rendered.
export function useOperation() {
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(op: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await op()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  return { run, busy, error, clear: () => setError('') }
}
export function Offline() {
  const { online, refresh } = useDemo()
  const op = useOperation()
  if (online) return null
  return (
    <View style={styles.block}>
      <Note error>No pudimos comprobar la disponibilidad. Tu selección sigue acá.</Note>
      <Button
        label="Volver a intentar"
        variant="outline"
        disabled={op.busy}
        onPress={() => op.run(refresh)}
      />
      {op.error && <Note error>{op.error}</Note>}
    </View>
  )
}
interface ChoiceProps {
  label: string
  selected?: boolean
  disabled?: boolean
  onPress: () => void
  testID?: string
  children?: ReactNode
  grow?: boolean
}
export function Choice({ label, selected, disabled, onPress, testID, children, grow }: ChoiceProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: selected ? lime : pressed ? '#E8E8E8' : '#fff',
          opacity: disabled ? 0.42 : pressed ? 0.7 : 1,
        },
        grow && { flexGrow: 1 },
      ]}
    >
      {children ?? (
        <Text weight={selected ? 700 : 500} style={styles.numbers}>
          {label}
        </Text>
      )}
    </Pressable>
  )
}
export function Counter({
  label,
  value,
  by = 1,
  max,
  unit = '',
  change,
}: {
  label: string
  value: number
  by?: number
  max: number
  unit?: string
  change: (n: number) => void
}) {
  return (
    <View style={styles.block}>
      <Text weight={600}>{label}</Text>
      <View style={[styles.row, { gap: 4 }]}>
        <Choice
          label={'Restar ' + label.toLowerCase()}
          disabled={value <= by}
          onPress={() => change(value - by)}
        >
          <Minus size={18} />
        </Choice>
        <Text
          weight={700}
          accessibilityLiveRegion="polite"
          style={[styles.numbers, { minWidth: 42, textAlign: 'center' }]}
        >
          {value}
          {unit}
        </Text>
        <Choice
          label={'Sumar ' + label.toLowerCase()}
          disabled={value >= max}
          onPress={() => change(value + by)}
        >
          <Plus size={18} />
        </Choice>
      </View>
    </View>
  )
}
export function Venue({ value, change }: { value: SiteId; change: (id: SiteId) => void }) {
  const { state } = useDemo()
  const [expanded, setExpanded] = useState(false)
  const active = siteFor(state, value)
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        testID="booking.site"
        onPress={() => setExpanded(!expanded)}
        style={({ pressed }) => [
          styles.apart,
          { borderBottomWidth: 1, paddingBottom: 12, opacity: pressed ? 0.6 : 1 },
        ]}
      >
        <View style={{ flex: 1 }}>
          <Text weight={700} style={styles.heading}>
            {active.name}
          </Text>
          <Text style={styles.small}>{active.address}</Text>
        </View>
        <ChevronDown size={22} style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }} />
      </Pressable>
      {expanded &&
        state.sites.map((site) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: site.id === value }}
            key={site.id}
            testID={'booking.site.' + site.id}
            onPress={() => {
              change(site.id)
              setExpanded(false)
            }}
            style={({ pressed }) => [
              styles.row,
              {
                padding: 12,
                borderBottomWidth: 1,
                backgroundColor: site.id === value ? lime : pressed ? '#eee' : 'white',
              },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text weight={600}>
                {site.number} · {site.name}
              </Text>
              <Text style={styles.small}>{site.address}</Text>
            </View>
            {site.id === value && <Check size={20} />}
          </Pressable>
        ))}
    </View>
  )
}
export function Dates({
  value,
  change,
  allowed,
}: {
  value: string
  change: (day: string) => void
  allowed?: (day: string) => boolean
}) {
  const {
    state: { today, cycleEnd },
  } = useDemo()
  const { width, fontScale } = useWindowDimensions()
  const count = Math.min(7, Math.max(1, Math.floor((width - 160) / (54 * fontScale))))
  const [page, setPage] = useState(value)
  const first = page < today ? today : page
  const days = Array.from({ length: count }, (_, i) => addDays(first, i)).filter((d) => d <= cycleEnd)
  return (
    <View style={styles.block}>
      <View style={styles.apart}>
        <Text weight={600} style={{ flexShrink: 1 }}>
          {value === today ? 'Hoy · ' : ''}
          {dateName(value)}
        </Text>
        <CalendarDate value={value} change={change} />
      </View>
      <View style={[styles.row, { gap: 4 }]}>
        <Choice
          label="Días anteriores"
          disabled={first <= today}
          onPress={() => setPage(addDays(first, -count))}
        >
          <ChevronLeft size={18} />
        </Choice>
        {days.map((day) => (
          <Choice
            key={day}
            grow
            label={dateName(day)}
            testID={'booking.date.' + day}
            disabled={!!allowed && !allowed(day)}
            selected={value === day}
            onPress={() => change(day)}
          >
            <View style={{ alignItems: 'center' }}>
              <Text style={{ fontSize: 12, lineHeight: 16 }} weight={500}>
                {dateName(day, true).slice(0, 3).toUpperCase()}
              </Text>
              <Text weight={700} style={styles.numbers}>
                {day.slice(-2)}
              </Text>
            </View>
          </Choice>
        ))}
        <Choice
          label="Días siguientes"
          disabled={addDays(first, count) > cycleEnd}
          onPress={() => setPage(addDays(first, count))}
        >
          <ChevronRight size={18} />
        </Choice>
      </View>
    </View>
  )
}
