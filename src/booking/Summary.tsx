import React, { useState } from 'react'
import { View } from 'react-native'
import type { Booking, Order, Quote } from '../../shared/contract'
import { useDemo } from '../demo'
import { Button, Label, Text, Title } from '../ui'
import { Note, Offline, styles as s, useOperation } from './controls'
import { dateName, hour, price, quantity, refundText, resource, siteFor, slotFields, span } from './format'
import { Results } from './Rooms'
import { useQuotes } from './quotes'

export function Itinerary({ item }: { item: Quote | Booking }) {
  const { state } = useDemo()
  const site = siteFor(state, item.siteId)
  const other = state.bookings.find(
    (b) =>
      b.status === 'confirmed' &&
      b.date === item.date &&
      b.siteId !== item.siteId &&
      b.id !== ('bookingId' in item ? item.bookingId : item.id),
  )
  return (
    <View style={s.block}>
      <Title>
        {site.name} · {resource(state, item)}
      </Title>
      <Text weight={600} style={{ fontSize: 20, lineHeight: 26 }}>
        {item.date === state.today ? 'Hoy, ' : ''}
        {span(item)}
        {item.kind === 'room' ? ' · ' + quantity(item.people, 'persona') : ''}
      </Text>
      <Text>{dateName(item.date)}</Text>
      <Text>{site.address}</Text>
      {other && (
        <View style={s.panel}>
          <Text weight={600}>También vas a {siteFor(state, other.siteId).name}</Text>
          <Text>
            {span(other)} · {siteFor(state, other.siteId).address}
          </Text>
        </View>
      )}
    </View>
  )
}
function balanceText(q: Quote, old?: Booking) {
  const { after, cost } = q
  const unit = cost.credits ? 'credits' : cost.days ? 'days' : cost.passes ? 'passes' : undefined
  if (!unit) return cost.money ? 'Total de prueba · ' + price(cost) : 'Incluido en tu plan'
  const diff = cost[unit] - (old?.cost[unit] ?? 0)
  const n = after[unit]
  const noun = unit === 'credits' ? 'crédito' : unit === 'days' ? 'día' : 'pase'
  const total =
    diff === 0
      ? 'Sin consumo adicional'
      : (diff > 0 ? 'Usás ' : 'Recuperás ') + quantity(Math.abs(diff), noun)
  return total + (n === null ? '' : '. Te ' + (n === 1 ? 'queda ' : 'quedan ') + n)
}

export function Confirmation({ quote: q }: { quote: Quote }) {
  const { state, online, act, go, home, back, setDate } = useDemo()
  const { review } = useQuotes()
  const [simulated, setSimulated] = useState(false)
  const [issue, setIssue] = useState('')
  const [another, setAnother] = useState(q.start)
  const [payment, setPayment] = useState<Order>()
  const op = useOperation()
  const old = state.bookings.find((b) => b.id === q.bookingId)
  const changed = q.bookingId && (!old || old.version !== q.version || old.status !== 'confirmed')
  const staleBalance = (['credits', 'days', 'passes'] as const).some((unit) => {
    const balance = state.balance[unit]
    return (
      q.cost[unit] > 0 &&
      balance !== null &&
      balance + (old?.cost[unit] ?? 0) - q.cost[unit] !== q.after[unit]
    )
  })
  const expired = q.expiresAt <= state.now || issue === 'QUOTE_EXPIRED' || staleBalance
  const taken = issue === 'SLOT_TAKEN'
  const unknown = issue === 'UNCERTAIN' || issue === 'QUOTE_USED'
  const amount = price(q.cost)
  const invalid = op.busy || !online
  function done(id: string) {
    setDate(q.date)
    go('detail', { id, result: q.bookingId ? 'changed' : 'confirmed' })
  }
  function submit(status: 'approved' | 'pending' | 'rejected' = 'approved') {
    return op.run(async () => {
      try {
        if (!q.cost.money) {
          const b: Booking = await act({ type: 'confirm', quoteId: q.id })
          done(b.id)
        } else {
          const order: Order = await act({ type: 'pay', quoteId: q.id, status })
          if (order.status === 'approved' && order.bookingId) done(order.bookingId)
          else setPayment(order)
        }
      } catch (e) {
        const code = (e as { code?: string })?.code || 'ERROR'
        setIssue(code)
        if (code !== 'SLOT_TAKEN' || q.kind !== 'room') throw e
      }
    })
  }
  if (taken && q.kind === 'room')
    return (
      <View style={s.page}>
        <Title>Se ocupó la sala de las {hour(q.start)}.</Title>
        <Note>Tu saldo no cambió. Tenés {quantity(state.balance.credits, 'crédito')}.</Note>
        {old && (
          <Text>
            Se mantiene {resource(state, old)} · {dateName(old.date, true)}, {span(old)}.
          </Text>
        )}
        <Text>
          {dateName(q.date)} · {quantity(q.people, 'persona')} · {q.duration} min
          {q.screen ? ' · Pantalla' : ''}
          {q.video ? ' · Videollamada' : ''}
        </Text>
        <Offline />
        <Results
          key={another}
          slot={{ ...slotFields(q), start: another }}
          original={old}
          changeTime={setAnother}
        />
        <Button label="Editar búsqueda" variant="outline" onPress={back} />
      </View>
    )
  return (
    <View style={s.page}>
      <Label>{q.bookingId ? 'Revisá el cambio' : 'Revisá tu reserva'}</Label>
      <Itinerary item={q} />
      {old && (
        <View style={s.rule}>
          <Label>Reemplaza tu reserva</Label>
          <Text>
            {resource(state, old)} · {dateName(old.date, true)}, {span(old)}
          </Text>
          <Text>{siteFor(state, old.siteId).address}</Text>
          <Text>El cambio se hace al confirmar. Si falla, conservás la reserva anterior.</Text>
        </View>
      )}
      <View style={s.panel}>
        <Label>
          {q.account === 'team'
            ? 'Equipo · ' + (state.team?.name ?? 'Pases')
            : 'Cuenta personal · ' + state.profile.name}
        </Label>
        <Text weight={700} style={s.heading}>
          {balanceText(q, old)}
        </Text>
        {old && amount && <Text>Total de la nueva reserva · {amount}</Text>}
        {q.kind === 'room' && !q.cost.money && <Text>No se descuenta un día de escritorio.</Text>}
        {!!amount && <Text>{refundText(q.refund)}</Text>}
        <Text style={s.small}>{q.policy}</Text>
      </View>
      <Offline />
      {op.error && <Note error>{op.error}</Note>}
      {unknown || changed ? (
        <>
          {changed && <Note>La reserva original cambió. Revisá el estado actual.</Note>}
          <Button label="Consultar mi agenda" onPress={home} />
        </>
      ) : payment && payment.status !== 'rejected' ? (
        <>
          <Note>
            {payment.status === 'pending'
              ? 'Pago pendiente. La reserva todavía no se confirmó.'
              : (payment.incident ?? 'Hay una devolución pendiente.')}
          </Note>
          {payment.status === 'pending' && (
            <Button label="Simular aprobación" disabled={invalid} onPress={() => submit()} />
          )}
          <Button label="Ver pagos y reintegros" variant="outline" onPress={() => go('orders')} />
        </>
      ) : expired ? (
        <>
          <Note error>
            {staleBalance ? 'Cambió tu saldo.' : 'La cotización venció.'} Revisá el costo antes de
            confirmar.
          </Note>
          <Button
            disabled={invalid}
            label="Volver a cotizar"
            onPress={() =>
              op.run(() => review({ ...slotFields(q), kind: q.kind, roomId: q.roomId }, q.bookingId))
            }
          />
        </>
      ) : (
        !taken && (
          <>
            {payment?.status === 'rejected' && (
              <Note error>Pago rechazado. No se confirmó la reserva.</Note>
            )}
            <Button
              label={
                op.busy
                  ? 'Verificando…'
                  : q.bookingId
                    ? 'Confirmar cambio'
                    : q.cost.money
                      ? 'Simular pago de ' + amount
                      : amount
                        ? 'Confirmar por ' + amount
                        : 'Confirmar reserva'
              }
              testID="booking.confirm"
              disabled={invalid}
              onPress={() => submit()}
            />
            {q.cost.money > 0 && (
              <>
                <Text style={s.small}>Ejemplo · No se cobra dinero real.</Text>
                <Button
                  label="Simular pago pendiente"
                  variant="outline"
                  disabled={invalid}
                  onPress={() => submit('pending')}
                />
                <Button
                  label="Simular rechazo"
                  variant="outline"
                  disabled={invalid}
                  onPress={() => submit('rejected')}
                />
              </>
            )}
          </>
        )
      )}
      <Button label="Editar selección" variant="text" disabled={op.busy} onPress={back} />
      {state.profile.id === 'malena' &&
        q.kind === 'room' &&
        !expired &&
        !unknown &&
        !changed &&
        (simulated ? (
          <Note>Simulación activa. Tocá confirmar para comprobar el resultado.</Note>
        ) : (
          <Button
            label="Simular que se ocupó"
            variant="outline"
            testID="booking.simulateTaken"
            disabled={invalid}
            onPress={() =>
              op.run(async () => {
                await act({ type: 'simulateTaken', quoteId: q.id })
                setSimulated(true)
              })
            }
          />
        ))}
    </View>
  )
}
