import React, { useRef, useState } from 'react'
import { Linking, Platform, Pressable, TextInput, View } from 'react-native'
import { ArrowRight, ArrowUpRight, Check } from 'lucide-react-native'
import type { Action, Result, Site } from '../../shared/contract'
import { useDemo } from '../demo'
import { Text } from '../ui'

export const lime = '#B9FF5E'
export const section = { gap: 12, marginTop: 16 }
export const line = { borderTopWidth: 1, paddingVertical: 16, gap: 6 }
export const large = { fontSize: 26, lineHeight: 31, letterSpacing: -0.7 }
export const money = (value: number) =>
  (value / 100).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })
export const day = (iso: string) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('es-AR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
export const count = (n: number, unit: string) => n + ' ' + unit + (Math.abs(n) === 1 ? '' : 's')

export function Row({
  title,
  note,
  onPress,
  selected,
  external,
  testID,
  disabled,
}: {
  title: string
  note?: string
  onPress: () => void
  selected?: boolean
  external?: boolean
  testID?: string
  disabled?: boolean
}) {
  const [focused, setFocused] = useState(false)
  const Icon = selected ? Check : external ? ArrowUpRight : ArrowRight
  return (
    <Pressable
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      accessibilityRole={external ? 'link' : 'button'}
      testID={testID}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        line,
        {
          outlineWidth: focused ? 2 : 0,
          outlineColor: 'black',
          minHeight: 56,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: selected !== undefined ? 12 : 0,
          backgroundColor: pressed ? '#E9E9E9' : selected ? lime : 'white',
        },
      ]}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text weight={600} style={{ fontSize: 18, lineHeight: 23 }}>
          {title}
        </Text>
        {!!note && <Text style={{ color: '#414141' }}>{note}</Text>}
      </View>
      <Icon color="black" size={22} />
    </Pressable>
  )
}

export function Field({
  label,
  value,
  set,
  multiline = false,
  numeric = false,
  max = 80,
}: {
  label: string
  value: string
  set: (value: string) => void
  multiline?: boolean
  numeric?: boolean
  max?: number
}) {
  const [focus, setFocus] = useState(false)
  return (
    <View style={{ gap: 6 }}>
      <Text weight={600}>{label}</Text>
      <TextInput
        value={value}
        accessibilityLabel={label}
        onChangeText={set}
        multiline={multiline}
        maxLength={max}
        keyboardType={numeric ? 'number-pad' : 'default'}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        style={{
          borderWidth: focus ? 2 : 1,
          borderColor: 'black',
          padding: focus ? 11 : 12,
          minHeight: multiline ? 108 : 52,
          textAlignVertical: multiline ? 'top' : 'center',
          fontSize: 16,
          fontFamily: 'Space400',
          color: 'black',
        }}
      />
    </View>
  )
}

export function Notice({ message, error = false }: { message: string; error?: boolean }) {
  return message ? (
    <Text
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      weight={500}
      style={{ color: error ? '#D40C1A' : 'black', paddingVertical: 8 }}
    >
      {message}
    </Text>
  ) : null
}

export function useOperation() {
  const { online, act } = useDemo()
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  async function run<A extends Action>(action: A, success: string, done?: (result: Result<A>) => void) {
    if (lock.current || !online) return
    lock.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await act(action)
      setMessage(success)
      done?.(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo verificar el resultado. Actualizá la cuenta.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const status = !online ? 'Necesitás conexión para confirmar.' : busy ? 'Verificando…' : error || message
  return { run, disabled: busy || !online, notice: <Notice message={status} error={!!error || !online} /> }
}

export function Directions({ site }: { site: Site }) {
  const [error, setError] = useState('')
  const address = encodeURIComponent(site.address + ', Buenos Aires, Argentina')
  const url =
    Platform.OS === 'ios' ? 'https://maps.apple.com/?q=' : 'https://www.google.com/maps/search/?api=1&query='
  return (
    <>
      <Row
        external
        title="Cómo llegar"
        note={site.address}
        onPress={() => {
          setError('')
          Linking.openURL(url + address).catch(() =>
            setError('No pudimos abrir el mapa. Buscá la dirección en tu app de mapas.'),
          )
        }}
      />
      <Notice error message={error} />
    </>
  )
}
