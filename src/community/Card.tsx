import { useState } from 'react'
import { View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import type { Result } from '../../shared/contract'
import { useDemo } from '../demo'
import { Button, Label, Text, Title } from '../ui'
import { day, lime, s, time, useOperation } from './common'

export default function Card() {
  const { state, online, go } = useDemo()
  const { run, feedback, disabled } = useOperation()
  const [code, setCode] = useState<
    (Result<{ type: 'qr'; bookingId: string }> & { bookingId: string; version: number }) | null
  >(null)
  const { profile, today, cycleEnd } = state
  const bookings = state.bookings.filter(
    (b) => b.profileId === profile.id && b.date === today && b.status === 'confirmed',
  )
  const valid = online && profile.plan && cycleEnd >= today
  return (
    <View style={s.page}>
      <Title>Mi carnet</Title>
      <View style={{ borderWidth: 1 }}>
        <View style={{ padding: 20, gap: 32, backgroundColor: valid ? lime : '#F8F8F8' }}>
          <Label>Huerta Demo · {profile.plan || 'Sin plan'}</Label>
          <Text weight={700} style={{ fontSize: 40, lineHeight: 44, letterSpacing: -1.2 }}>
            {profile.name}
          </Text>
          <View>
            <Text weight={700}>
              {!online ? 'Vigencia sin verificar' : valid ? 'Membresía activa' : 'Sin membresía vigente'}
            </Text>
            <Text>
              {!online
                ? 'Última verificación · ' + day(today) + ' · ' + state.time + ' h'
                : profile.plan
                  ? 'Fin del ciclo · ' + day(cycleEnd, true)
                  : 'Consultá los planes disponibles.'}
            </Text>
          </View>
        </View>
        <View style={{ borderTopWidth: 1, padding: 8 }}>
          <Button
            variant="text"
            label="Beneficios del barrio"
            onPress={() => go('community', { tab: 'barrio' })}
          />
        </View>
      </View>
      <View style={s.group}>
        <Label>Registrar llegada · Demo</Label>
        <Text>Mostrá el código en recepción. Sirve una sola vez y no abre puertas.</Text>
        {!bookings.length && <Text>No tenés reservas confirmadas para hoy.</Text>}
        {feedback}
        {bookings.map((b) => (
          <View key={b.id} style={s.entry}>
            <Text weight={700}>
              {state.sites.find((v) => v.id === b.siteId)?.name} ·{' '}
              {state.rooms.find((r) => r.id === b.roomId)?.name || 'Escritorio'}
            </Text>
            <Text>
              {b.start} a {b.end} h
            </Text>
            {b.checkedInAt ? (
              <Text weight={600}>Llegada registrada · {time(b.checkedInAt)} h</Text>
            ) : b.end <= state.time ? (
              <Text>Reserva finalizada</Text>
            ) : online &&
              code?.bookingId === b.id &&
              code.version === b.version &&
              Date.parse(code.expiresAt) > Date.parse(state.now) ? (
              <View style={s.group}>
                <View
                  accessible
                  accessibilityLabel="QR de llegada de prueba"
                  style={{ alignSelf: 'center', backgroundColor: 'white', padding: 16 }}
                >
                  <QRCode value={code.token} size={192} />
                </View>
                <Text>
                  Vence a las {time(code.expiresAt)} h. Para probarlo, copiá el código en Recepción.
                </Text>
                <Text selectable style={{ fontFamily: 'Space600' }}>
                  {code.token}
                </Text>
                <Button label="Ocultar código" variant="outline" onPress={() => setCode(null)} />
              </View>
            ) : (
              <Button
                label={code?.bookingId === b.id ? 'Renovar QR' : 'Generar QR de prueba'}
                testID="card.qr"
                disabled={disabled}
                onPress={async () => {
                  const result = await run({ type: 'qr', bookingId: b.id }, 'Código generado.')
                  if (result) setCode({ ...result, bookingId: b.id, version: b.version })
                }}
              />
            )}
          </View>
        ))}
      </View>
    </View>
  )
}
