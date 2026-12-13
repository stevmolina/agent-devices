import React, { useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import { ArrowUpRight, CalendarPlus, MapPin, Share2, Bell } from 'lucide-react-native'
import type { Booking, Cost } from '../../shared/contract'
import { useDemo } from '../demo'
import { calendar, directions, remind, share } from '../native'
import { Button, Label, Text } from '../ui'
import { Note, styles as s, useOperation } from './controls'
import { price, quantity, refundText, roomFor, siteFor } from './format'
import { Itinerary } from './Summary'

function DeviceActions({ item: b }: { item: Booking }) {
  const [message, setMessage] = useState('')
  const op = useOperation()
  const actions = [
    { icon: CalendarPlus, label: 'Guardar en calendario', run: calendar },
    { icon: Bell, label: 'Avisarme 10 minutos antes', run: remind },
    { icon: MapPin, label: 'Cómo llegar', run: directions },
    { icon: Share2, label: 'Compartir indicaciones', run: share },
  ]
  return (
    <View>
      {actions.map(({ icon: Icon, label, run }) => (
        <Pressable
          key={label}
          accessibilityRole="button"
          disabled={op.busy}
          accessibilityState={{ disabled: op.busy }}
          accessibilityLabel={label}
          style={({ pressed }) => [
            s.row,
            { borderTopWidth: 1, minHeight: 56, paddingVertical: 12, opacity: pressed ? 0.6 : 1 },
          ]}
          onPress={() =>
            op.run(async () => {
              setMessage('')
              setMessage(await run(b))
            })
          }
        >
          <Icon size={20} color="black" />
          <Text weight={600} style={{ flex: 1 }}>
            {label}
          </Text>
          <ArrowUpRight color="black" size={18} />
        </Pressable>
      ))}
      {message && <Note>{message}</Note>}
      {op.error && <Note error>{op.error}</Note>}
    </View>
  )
}
function Visit({ item: b }: { item: Booking }) {
  const { state, act, online } = useDemo()
  const [name, setName] = useState('')
  const [invite, setInvite] = useState(false)
  const [qr, setQr] = useState<{ token: string; expiresAt: string; version: number }>()
  const op = useOperation()
  const active = qr && state.now < qr.expiresAt && b.version === qr.version
  return (
    <View style={s.block}>
      {b.checkedInAt ? (
        <Note>Ingreso registrado en recepción.</Note>
      ) : (
        b.date === state.today &&
        (active ? (
          <View style={[s.panel, { alignItems: 'center' }]}>
            <Label>Código de recepción · Demo</Label>
            <QRCode value={qr.token} size={164} quietZone={12} />
            <Text selectable style={s.small}>
              {qr.token}
            </Text>
            <Text>
              Un solo uso. Vence a las{' '}
              {new Date(qr.expiresAt).toLocaleTimeString('es-AR', {
                timeZone: 'America/Argentina/Buenos_Aires',
                hour: '2-digit',
                minute: '2-digit',
              })}{' '}
              h. No abre puertas.
            </Text>
          </View>
        ) : (
          <Button
            label="Mostrar código de recepción"
            variant="outline"
            disabled={op.busy || !online}
            onPress={() =>
              op.run(async () =>
                setQr({ ...(await act({ type: 'qr', bookingId: b.id })), version: b.version }),
              )
            }
          />
        ))
      )}
      {b.kind === 'room' && b.people > 1 && (
        <>
          {b.guests.length > 0 && <Text>Invitados · {b.guests.join(', ')}</Text>}
          {b.guests.length + 1 < b.people &&
            (invite ? (
              <View style={s.panel}>
                <Text>El ingreso es con recepción abierta. Solo registramos el nombre en la demo.</Text>
                <TextInput
                  accessibilityLabel="Nombre del invitado"
                  placeholder="Nombre"
                  placeholderTextColor="#595959"
                  style={s.input}
                  maxLength={60}
                  value={name}
                  onChangeText={setName}
                />
                <Button
                  label="Registrar invitado"
                  disabled={op.busy || !online || !name.trim()}
                  onPress={() =>
                    op.run(async () => {
                      await act({ type: 'guest', bookingId: b.id, name: name.trim() })
                      setName('')
                      setInvite(false)
                    })
                  }
                />
                <Button label="Cerrar" variant="text" onPress={() => setInvite(false)} />
              </View>
            ) : (
              <Button label="Agregar invitado" variant="outline" onPress={() => setInvite(true)} />
            ))}
        </>
      )}
      {op.error && <Note error>{op.error}</Note>}
    </View>
  )
}
function Cancellation({ item: b }: { item: Booking }) {
  const { state, act, online } = useDemo()
  const [preview, setPreview] = useState<{ cost: Cost; version: number; now: string }>()
  const op = useOperation()
  const valid = preview && preview.version === b.version && preview.now === state.now
  const ref = { bookingId: b.id, version: b.version }
  return (
    <View style={s.block}>
      {valid ? (
        <View style={s.panel}>
          <Text weight={700} style={s.heading}>
            ¿Cancelar la reserva?
          </Text>
          <Note>
            {price(b.cost) ? refundText(preview.cost) : 'Esta reserva no consumió días ni créditos.'}
          </Note>
          {preview.cost.money > 0 && (
            <Text>La devolución de prueba queda pendiente hasta que se procese.</Text>
          )}
          <Button
            label="Cancelar reserva"
            testID="booking.cancel.confirm"
            variant="black"
            disabled={op.busy || !online}
            onPress={() =>
              op.run(async () => {
                await act({ type: 'cancel', ...ref })
              })
            }
          />
          <Button
            label="Mantener reserva"
            variant="outline"
            disabled={op.busy}
            onPress={() => {
              setPreview(undefined)
              op.clear()
            }}
          />
        </View>
      ) : (
        <>
          {preview && <Note>La reserva o el horario cambió. Volvé a revisar el reintegro.</Note>}
          <Button
            label="Cancelar reserva"
            variant="text"
            testID="booking.cancel"
            disabled={op.busy || !online}
            onPress={() =>
              op.run(async () =>
                setPreview({
                  cost: await act({ type: 'refund', ...ref }),
                  version: b.version,
                  now: state.now,
                }),
              )
            }
          />
        </>
      )}
      {op.error && <Note error>{op.error}</Note>}
    </View>
  )
}
export function Detail({ item: b }: { item: Booking }) {
  const { state, params, home, go, online, act } = useDemo()
  const op = useOperation()
  const room = roomFor(state, b.roomId)
  const order = state.orders.find((o) => o.id === b.orderId)
  const cancelled = b.status === 'cancelled'
  const started = b.date < state.today || (b.date === state.today && b.start <= state.time)
  const ended = b.date < state.today || (b.date === state.today && b.end !== '00:00' && b.end <= state.time)
  const editable = !started && !b.orderId && !b.checkedInAt
  const sameAccount = state.profile.account === b.account
  const heading = cancelled
    ? 'Reserva cancelada'
    : ended
      ? 'Reserva finalizada'
      : params.result === 'changed'
        ? 'Reserva actualizada'
        : 'Reserva confirmada'
  return (
    <View style={s.page}>
      <View style={s.block}>
        <Text
          weight={700}
          accessibilityLiveRegion="polite"
          style={{
            backgroundColor: cancelled || ended ? '#F8F8F8' : '#B9FF5E',
            alignSelf: 'flex-start',
            paddingHorizontal: 10,
            paddingVertical: 6,
          }}
        >
          {heading}
        </Text>
        <Text selectable style={s.small}>
          Ref. {b.id}
        </Text>
      </View>
      <Itinerary item={b} />
      {room && (
        <View style={s.block}>
          <Text>
            {room.layout} · Hasta {quantity(room.capacity, 'persona')}
          </Text>
          <Text>
            {room.screen ? 'Pantalla' : 'Sin pantalla'} ·{' '}
            {room.video === null
              ? 'Videollamada a consultar'
              : room.video
                ? 'Videollamada'
                : 'Sin videollamada'}
          </Text>
          <Text>{room.accessibility}</Text>
        </View>
      )}
      <View style={s.rule}>
        <Label>{b.account === 'team' ? 'Cuenta de equipo' : 'Cuenta personal'}</Label>
        <Text weight={600}>{price(b.cost) ? 'Consumo · ' + price(b.cost) : 'Incluido en tu plan'}</Text>
        {cancelled &&
          (order?.status === 'refund_pending' ? (
            <>
              <Note>Devolución pendiente · {price(b.refund)}</Note>
              <Button
                variant="outline"
                label="Simular devolución"
                disabled={!online || op.busy}
                onPress={() =>
                  op.run(async () => {
                    await act({ type: 'payment', orderId: order.id, status: 'refunded' })
                  })
                }
              />
              {op.error && <Note error>{op.error}</Note>}
            </>
          ) : (
            <Note>{price(b.refund) ? 'Reintegro · ' + price(b.refund) : 'Sin reintegro'}</Note>
          ))}
        {sameAccount && b.cost.credits > 0 && (
          <Text>Saldo actual · {quantity(state.balance.credits, 'crédito')}</Text>
        )}
        {sameAccount && b.cost.days > 0 && state.balance.days !== null && (
          <Text>Saldo actual · {quantity(state.balance.days, 'día')}</Text>
        )}
        {sameAccount && b.cost.passes > 0 && (
          <Text>Saldo actual · {quantity(state.balance.passes, 'pase')}</Text>
        )}
        {(cancelled || params.result === 'changed') && (
          <Text style={s.small}>
            Si compartiste una copia, avisá del cambio y revisá el calendario externo.
          </Text>
        )}
      </View>
      <Button label="Volver a Hoy" testID="booking.home" onPress={home} />
      {!cancelled && !ended && (
        <>
          <DeviceActions item={b} />
          <View style={s.block}>
            {editable &&
              (sameAccount ? (
                <Button
                  label="Cambiar reserva"
                  testID="booking.change"
                  variant="outline"
                  onPress={() => go(room ? 'rooms' : 'desk', { bookingId: b.id })}
                />
              ) : (
                <Text>
                  Para cambiar la reserva, elegí la cuenta {b.account === 'team' ? 'de equipo' : 'personal'}
                  .
                </Text>
              ))}
            <Cancellation item={b} />
          </View>
          <View style={s.rule}>
            <Label>Tu visita a {siteFor(state, b.siteId).name}</Label>
            <Visit item={b} />
          </View>
        </>
      )}
    </View>
  )
}
