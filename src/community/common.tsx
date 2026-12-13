import { useRef, useState } from 'react'
import { AccessibilityInfo, Pressable, StyleSheet, TextInput, View, type TextInputProps } from 'react-native'
import type { Action, Result, RSVP } from '../../shared/contract'
import { useDemo } from '../demo'
import { Button, Text, lime } from '../ui'

export { lime }
export const s = StyleSheet.create({
  page: { gap: 24 },
  group: { gap: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  entry: { borderTopWidth: 1, paddingVertical: 16, gap: 8 },
  heading: { fontSize: 24, lineHeight: 28, letterSpacing: -0.6 },
  small: { fontSize: 14, lineHeight: 20, color: '#454545' },
  choice: {
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 8,
    justifyContent: 'center',
    borderWidth: 1,
    maxWidth: '100%',
  },
  input: { color: 'black', fontFamily: 'Space400', fontSize: 16, minHeight: 48, padding: 12, borderWidth: 1 },
})

export function day(date: string, full = false) {
  return new Date(date + 'T12:00:00Z').toLocaleDateString(
    'es-AR',
    full
      ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }
      : { weekday: 'short', day: 'numeric', month: 'short' },
  )
}
export function time(timestamp: string) {
  return new Date(timestamp).toLocaleTimeString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}
export function status(r: RSVP) {
  switch (r.status) {
    case 'confirmed':
      return 'Lugar confirmado'
    case 'waiting':
      return r.position ? 'En espera · Puesto ' + r.position : 'En espera'
    case 'offered':
      return 'Lugar disponible' + (r.expiresAt ? ' hasta las ' + time(r.expiresAt) : '')
    case 'expired':
      return 'Venció la oferta'
    case 'cancelled':
      return 'Inscripción cancelada'
  }
}
export function Choices<T extends string>({
  items,
  value,
  onChange,
}: {
  items: { id: T; name: string }[]
  value: T
  onChange: (id: T) => void
}) {
  const [focus, setFocus] = useState<string>()
  return (
    <View style={s.row}>
      {items.map(({ id, name }) => (
        <Pressable
          key={id}
          accessibilityRole="button"
          accessibilityState={{ selected: value === id }}
          onFocus={() => setFocus(id)}
          onBlur={() => setFocus(undefined)}
          onPress={() => onChange(id)}
          style={({ pressed }) => [
            s.choice,
            {
              backgroundColor: value === id ? lime : pressed ? '#eee' : 'white',
              outlineWidth: focus === id ? 2 : 0,
              outlineOffset: 2,
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Text weight={value === id ? 700 : 500}>{name}</Text>
        </Pressable>
      ))}
    </View>
  )
}
export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={{ gap: 4 }}>
      <Text weight={600}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor="#666" style={s.input} {...props} />
    </View>
  )
}
export function useOperation() {
  const { act, online } = useDemo()
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState(false)
  async function run<A extends Action>(action: A, success: string): Promise<Result<A> | undefined> {
    if (!online || lock.current) return
    lock.current = true
    setBusy(true)
    setMessage('')
    try {
      const result = await act(action)
      setError(false)
      setMessage(success)
      AccessibilityInfo.announceForAccessibility(success)
      return result
    } catch (e) {
      const detail = e instanceof Error ? e.message : 'Actualizá los datos y volvé a intentar.'
      setError(true)
      setMessage(detail)
      AccessibilityInfo.announceForAccessibility(detail)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const info = !online ? 'Sin conexión. Volvé a conectarte para continuar.' : busy ? 'Verificando…' : message
  return {
    run,
    disabled: busy || !online,
    feedback: info ? (
      <Text
        accessibilityRole="alert"
        weight={600}
        style={{ color: error && online && !busy ? '#D40C1A' : 'black' }}
      >
        {info}
      </Text>
    ) : null,
  }
}

export function Refresh({ label }: { label: string }) {
  const { refresh } = useDemo()
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <Button
        variant="text"
        label={busy ? 'Actualizando…' : label}
        disabled={busy}
        onPress={async () => {
          setBusy(true)
          try {
            await refresh()
            setError(false)
          } catch {
            setError(true)
          } finally {
            setBusy(false)
          }
        }}
      />
      {error && <Text accessibilityRole="alert">No pudimos actualizar los datos. Volvé a intentar.</Text>}
    </>
  )
}
