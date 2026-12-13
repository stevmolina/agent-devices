import { useState } from 'react'
import { View } from 'react-native'
import type { Booking, CommunityEvent, Ticket } from '../../shared/contract'
import { useDemo } from '../demo'
import { Button, Label, Text, Title } from '../ui'
import { Choices, day, Field, Refresh, s, status, time, useOperation } from './common'

const tabs = ['Reservas', 'Solicitudes', 'Salas', 'Eventos', 'Llegadas', 'Actividad']
export default function Reception() {
  const { state, params, online } = useDemo()
  const [tab, setTab] = useState(tabs.includes(params.tab) ? params.tab : 'Reservas')
  const { profile } = state
  const site = state.sites.find((v) => v.id === profile.siteId)
  if (profile.role !== 'staff' || !site)
    return <Text>Solo el equipo de recepción puede consultar esta sección.</Text>
  if (!online) return <Text>Conectate para verificar tu acceso a recepción.</Text>
  const bookings = state.bookings.filter((b) => b.siteId === site.id)
  const tickets = state.requests.filter((t) => t.siteId === site.id)
  const events = state.events.filter((e) => e.siteId === site.id)
  return (
    <View style={s.page}>
      <View style={s.group}>
        <Title>Recepción</Title>
        <Text weight={600}>
          {site.name} · {site.address}
        </Text>
        <Choices items={tabs.map((id) => ({ id, name: id }))} value={tab} onChange={setTab} />
        <Refresh label="Actualizar datos" />
      </View>
      {tab === 'Reservas' && <Search bookings={bookings} />}
      {tab === 'Llegadas' && <Checkin />}
      {tab === 'Solicitudes' &&
        (tickets.length ? (
          tickets.map((t) => <Request key={t.id} ticket={t} />)
        ) : (
          <Text>No hay solicitudes.</Text>
        ))}
      {tab === 'Salas' && <Blocks bookings={bookings} />}
      {tab === 'Eventos' &&
        (events.length ? events.map((e) => <Roster key={e.id} event={e} />) : <Text>No hay eventos.</Text>)}
      {tab === 'Actividad' &&
        (state.audit.length ? (
          state.audit.map((a, i) => (
            <View key={i} style={s.entry}>
              <Label>
                {new Date(a.createdAt).toLocaleDateString('es-AR', {
                  timeZone: 'America/Argentina/Buenos_Aires',
                })}{' '}
                · {time(a.createdAt)}
              </Label>
              <Text>{a.label}</Text>
            </View>
          ))
        ) : (
          <Text>No hay actividad.</Text>
        ))}
    </View>
  )
}
function Checkin() {
  const { run, feedback, disabled } = useOperation()
  const [token, setToken] = useState('')
  return (
    <View style={s.group}>
      <Field
        label="Código del QR de prueba"
        autoCapitalize="none"
        autoCorrect={false}
        value={token}
        onChangeText={setToken}
      />
      <Button
        label="Registrar llegada"
        testID="reception.checkin"
        disabled={disabled || !token.trim()}
        onPress={async () => {
          if (await run({ type: 'checkin', token: token.trim() }, 'Llegada registrada.')) setToken('')
        }}
      />
      {feedback}
    </View>
  )
}
function Summary({ booking: b }: { booking: Booking }) {
  const { state } = useDemo()
  return (
    <View>
      <Text weight={700}>
        {b.name} · {b.id}
      </Text>
      <Text>
        {day(b.date)} · {b.start} a {b.end} h
      </Text>
      <Text>
        {state.rooms.find((r) => r.id === b.roomId)?.name || 'Escritorio'} ·{' '}
        {b.status === 'cancelled' ? 'Cancelada' : b.checkedInAt ? 'Llegó' : 'Confirmada'}
      </Text>
      {!!b.guests.length && <Text>Invitados · {b.guests.join(', ')}</Text>}
    </View>
  )
}
function normalize(value: string) {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
}
function Search({ bookings }: { bookings: Booking[] }) {
  const { state } = useDemo()
  const [query, setQuery] = useState('')
  const matches = bookings.filter((b) =>
    normalize(
      [
        b.id,
        b.name,
        b.date,
        day(b.date),
        state.rooms.find((r) => r.id === b.roomId)?.name || 'Escritorio',
        ...b.guests,
      ].join(' '),
    ).includes(normalize(query)),
  )
  return (
    <View style={s.group}>
      <Field label="Buscar por nombre, fecha, sala o referencia" value={query} onChangeText={setQuery} />
      {!matches.length && <Text>No hay reservas que coincidan.</Text>}
      {matches.map((b) => (
        <View key={b.id} style={s.entry}>
          <Summary booking={b} />
          {b.status === 'confirmed' && b.date + b.end > state.today + state.time && <Adjust booking={b} />}
        </View>
      ))}
    </View>
  )
}
function Adjust({ booking: b }: { booking: Booking }) {
  const { run, disabled, feedback } = useOperation()
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  return (
    <View style={s.group}>
      {open && (
        <>
          <Field
            label="Créditos personales a sumar o restar"
            value={amount}
            onChangeText={setAmount}
            placeholder="+1 o -1"
          />
          <Field label="Motivo del ajuste" value={reason} onChangeText={setReason} />
          <Button
            label={'Aplicar ajuste a ' + b.name}
            disabled={
              disabled ||
              !reason.trim() ||
              !/^[-+]?\d+$/.test(amount) ||
              !Number(amount) ||
              Math.abs(Number(amount)) > 100
            }
            onPress={async () => {
              if (
                await run(
                  { type: 'adjust', profileId: b.profileId, credits: Number(amount), reason: reason.trim() },
                  'Ajuste registrado.',
                )
              ) {
                setOpen(false)
                setAmount('')
                setReason('')
              }
            }}
          />
        </>
      )}
      <Button variant="text" label={open ? 'Cancelar' : 'Ajustar créditos'} onPress={() => setOpen(!open)} />
      {feedback}
    </View>
  )
}

const kinds = {
  trial: 'Día de prueba',
  event: 'Evento',
  changePlan: 'Cambio de plan',
  cancelPlan: 'Baja del plan',
  delete: 'Baja de cuenta',
  report: 'Reporte',
  support: 'Consulta',
}
function Request({ ticket: t }: { ticket: Ticket }) {
  const { run, feedback, disabled } = useOperation()
  return (
    <View style={s.entry}>
      <Label>
        {kinds[t.kind]} · {day(t.date)}
      </Label>
      <Text weight={700}>
        {t.name} · {t.id}
      </Text>
      <Text>{t.details}</Text>
      {t.status === 'pending' ? (
        <View style={s.group}>
          <Button
            label="Aprobar"
            testID="reception.approve"
            disabled={disabled}
            onPress={() => run({ type: 'approve', requestId: t.id }, 'Solicitud aprobada.')}
          />
          <Button
            variant="outline"
            label="Rechazar"
            disabled={disabled}
            onPress={() => run({ type: 'reject', requestId: t.id }, 'Solicitud rechazada.')}
          />
        </View>
      ) : (
        <Text>{t.status === 'approved' ? 'Aprobada' : 'Rechazada'}</Text>
      )}
      {feedback}
    </View>
  )
}
function Roster({ event: e }: { event: CommunityEvent }) {
  const { run, feedback, disabled } = useOperation()
  const [count, setCount] = useState('')
  return (
    <View style={s.entry}>
      <Text weight={700} style={s.heading}>
        {e.title}
      </Text>
      <Text>
        {day(e.date)} · {e.start} a {e.end} h
      </Text>
      <Text>
        Cupo de {e.capacity} · {e.available} libres · {e.waiting} en espera
      </Text>
      {!e.attendees?.length && <Text>Sin inscripciones.</Text>}
      {e.attendees?.map((r) => (
        <Text key={r.profileId}>
          {r.name} · {status(r)}
        </Text>
      ))}
      <Field label="Nuevo cupo total" keyboardType="number-pad" value={count} onChangeText={setCount} />
      <Button
        label="Cambiar cupo"
        variant="outline"
        disabled={disabled || !/^\d+$/.test(count) || Number(count) < 1}
        onPress={async () => {
          if (await run({ type: 'capacity', eventId: e.id, capacity: Number(count) }, 'Cupo actualizado.'))
            setCount('')
        }}
      />
      {feedback}
    </View>
  )
}

function minutes(value: string) {
  const [h, m] = value.split(':').map(Number)
  return h * 60 + m
}
function Blocks({ bookings }: { bookings: Booking[] }) {
  const { state } = useDemo()
  const rooms = state.rooms.filter((r) => r.siteId === state.profile.siteId)
  const { run, feedback, disabled } = useOperation()
  const [roomId, setRoom] = useState(rooms[0]?.id ?? '')
  const [date, setDate] = useState(state.today)
  const [start, setStart] = useState('15:00')
  const [duration, setDuration] = useState('60')
  const [reason, setReason] = useState('')
  const [review, setReview] = useState('')
  const affected = bookings.filter(
    (b) =>
      b.status === 'confirmed' &&
      b.roomId === roomId &&
      b.date === date &&
      minutes(b.start) < minutes(start) + Number(duration) &&
      minutes(b.end) > minutes(start),
  )
  const action = {
    type: 'block' as const,
    roomId,
    date,
    start,
    duration: Number(duration),
    reason: reason.trim(),
    cancelIds: affected.map((b) => b.id),
  }
  const snapshot = JSON.stringify([action, affected.map((b) => b.version)])
  const valid =
    !!roomId &&
    /^\d{4}-\d\d-\d\d$/.test(date) &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(start) &&
    /^\d+$/.test(duration) &&
    Number(duration) > 0 &&
    !!reason.trim()
  if (!rooms.length) return <Text>No hay salas en esta sede.</Text>
  return (
    <View style={s.group}>
      <Label>Bloquear sala</Label>
      <Choices items={rooms} value={roomId} onChange={setRoom} />
      <Field label="Fecha (AAAA-MM-DD)" value={date} onChangeText={setDate} />
      <Field label="Inicio (HH:mm)" value={start} onChangeText={setStart} />
      <Field
        label="Duración en minutos"
        keyboardType="number-pad"
        value={duration}
        onChangeText={setDuration}
      />
      <Field label="Motivo" value={reason} onChangeText={setReason} />
      {review === snapshot && valid ? (
        <>
          {affected.length ? (
            <>
              <Text weight={700}>Se cancelarán estas reservas con reintegro</Text>
              {affected.map((b) => (
                <Summary key={b.id} booking={b} />
              ))}
            </>
          ) : (
            <Text>No hay reservas afectadas.</Text>
          )}
          <Button
            testID="reception.block.confirm"
            label={affected.length ? 'Cancelar reservas y bloquear' : 'Confirmar bloqueo'}
            disabled={disabled}
            onPress={async () => {
              if (await run(action, 'Sala bloqueada.')) setReason('')
              setReview('')
            }}
          />
          <Button variant="text" label="Volver a editar" onPress={() => setReview('')} />
        </>
      ) : (
        <Button disabled={disabled || !valid} label="Revisar bloqueo" onPress={() => setReview(snapshot)} />
      )}
      {feedback}
      {state.blocks
        .filter((b) => rooms.some((r) => r.id === b.roomId))
        .map((b) => (
          <View style={s.entry} key={b.id}>
            <Text weight={700}>
              {rooms.find((r) => r.id === b.roomId)?.name} · {day(b.date)} · {b.start} h · {b.duration} min
            </Text>
            <Text>{b.reason}</Text>
            <Button
              variant="outline"
              label="Quitar bloqueo"
              disabled={disabled}
              onPress={() => run({ type: 'unblock', blockId: b.id }, 'Bloqueo eliminado.')}
            />
          </View>
        ))}
    </View>
  )
}
