import React, { useState } from 'react'
import { Linking, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'
import { ArrowRight, ArrowUpRight, CalendarDays, Check, ChevronDown, MapPin } from 'lucide-react-native'
import type { Booking, CommunityEvent, Site, State } from '../shared/contract'
import { Parrilla, RouteLine, Studios } from './Art'
import { useDemo } from './demo'
import { sidebarWidth } from './Navigation'
import { Button, Text } from './ui'

const lime = '#B9FF5E'
const weekdays = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const dayOf = (date: string) => new Date(date + 'T12:00:00Z')
const weekday = (date: string) => weekdays[dayOf(date).getUTCDay()]
function shortDate(date: string) {
  const d = dayOf(date)
  return `${weekday(date).slice(0, 3)} ${d.getUTCDate()} ${months[d.getUTCMonth()]}`
}
const hour = (time: string) => time.replace(/:00$/, '')
const press = ({ pressed }: { pressed: boolean }) => pressed && s.pressed

function DayPicker() {
  const { state, date, setDate } = useDemo()
  const [open, setOpen] = useState(false)
  const count = Math.floor((dayOf(state.cycleEnd).getTime() - dayOf(state.today).getTime()) / 86400000) + 1
  return (
    <View>
      <Pressable
        testID="today.date"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={(p) => [s.between, s.wrap, s.control, press(p)]}
      >
        <Text weight={700} style={s.label}>
          [ {shortDate(date).toUpperCase()} ]
        </Text>
        <View style={s.row}>
          <CalendarDays size={17} color="black" />
          <Text weight={600} style={s.small}>
            {open ? 'Cerrar' : 'Cambiar día'}
          </Text>
          <ChevronDown
            color="black"
            size={16}
            style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}
          />
        </View>
      </Pressable>
      {open && (
        <View style={[s.row, s.wrap, { paddingBottom: 20 }]}>
          {Array.from({ length: count }, (_, n) => {
            const d = dayOf(state.today)
            d.setUTCDate(d.getUTCDate() + n)
            const value = d.toISOString().slice(0, 10)
            return (
              <Pressable
                key={value}
                testID={`today.day.${value}`}
                accessibilityRole="button"
                accessibilityState={{ selected: date === value }}
                accessibilityLabel={shortDate(value)}
                onPress={() => {
                  setDate(value)
                  setOpen(false)
                }}
                style={(p) => [s.day, date === value && s.active, press(p)]}
              >
                <Text weight={600} style={s.small}>
                  {n === 0 ? 'Hoy' : weekday(value).slice(0, 3)} {d.getUTCDate()}
                </Text>
              </Pressable>
            )
          })}
        </View>
      )}
    </View>
  )
}

function Address({ site, full = false }: { site: Site; full?: boolean }) {
  const [failed, setFailed] = useState(false)
  const openMap = async () => {
    const query = encodeURIComponent(site.address)
    try {
      await Linking.openURL(
        Platform.OS === 'ios'
          ? 'https://maps.apple.com/?q=' + query
          : 'https://www.google.com/maps/search/?api=1&query=' + query,
      )
    } catch {
      setFailed(true)
    }
  }
  return (
    <View>
      <View style={[s.between, s.wrap]}>
        <View style={[s.row, { flexShrink: 1 }]}>
          <MapPin color="black" size={18} />
          <Text weight={500} style={s.flexText}>
            {full || failed ? site.address : site.address.split(',')[0]}
          </Text>
        </View>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Cómo llegar a ${site.address}`}
          onPress={openMap}
          style={(p) => [s.row, s.control, press(p)]}
        >
          <Text weight={600} style={[s.small, s.link]}>
            Cómo llegar
          </Text>
          <ArrowUpRight color="black" size={18} />
        </Pressable>
      </View>
      {failed && <Text accessibilityRole="alert">No se pudo abrir el mapa. Usá la dirección de arriba.</Text>}
    </View>
  )
}

function Headline({ site, width, multiple }: { site?: Site; width: number; multiple: boolean }) {
  const { date, state } = useDemo()
  const { fontScale } = useWindowDimensions()
  const today = date === state.today
  const first = multiple ? 'TU' : today ? 'HOY EN' : weekday(date).toUpperCase() + ' EN'
  const second = multiple ? weekday(date).toUpperCase() : site?.name.toUpperCase()
  const size = Math.min(108, width / (second === 'PUERTO RETIRO' ? 6.9 : 5.13)) / Math.max(1, fontScale)
  const firstSize = first.length > 6 ? size * 0.61 : size
  const type = (n: number) => ({
    fontSize: n,
    lineHeight: n * 1.05,
    letterSpacing: -0.05 * n,
    includeFontPadding: false,
  })
  return (
    <View style={s.headline} accessible accessibilityRole="header" accessibilityLabel={`${first} ${second}`}>
      <View style={[s.row, { gap: 14 }]}>
        <Text weight={700} style={type(firstSize)}>
          {first}
        </Text>
        {first.length <= 6 && (
          <View style={{ flex: 1, height: size * fontScale }}>
            <RouteLine />
          </View>
        )}
      </View>
      <Text weight={700} style={[type(size), { marginTop: -0.09 * size }]}>
        {second}
      </Text>
    </View>
  )
}

function BookingLine({ booking, showSite }: { booking: Booking; showSite: boolean }) {
  const { state, go } = useDemo()
  const site = state.sites.find((v) => v.id === booking.siteId)
  const room = state.rooms.find((r) => r.id === booking.roomId)
  const label =
    room?.name ??
    (booking.kind === 'pass'
      ? 'Pase diario'
      : state.profile.plan === 'Desk'
        ? 'Escritorio fijo'
        : 'Escritorio flexible')
  const when = `${hour(booking.start)}–${hour(booking.end)} h`
  return (
    <View style={s.rule}>
      {showSite && site && (
        <View style={{ paddingTop: 12 }}>
          <Text weight={700} style={s.title}>
            {site.name}
          </Text>
          <Address site={site} full />
        </View>
      )}
      <Pressable
        testID={`today.booking.${booking.roomId || booking.kind}`}
        accessibilityRole="button"
        accessibilityHint="Ver detalle de la reserva"
        onPress={() => go('detail', { id: booking.id })}
        style={(p) => [s.between, s.item, press(p)]}
      >
        <View style={[s.row, s.wrap, { flex: 1, columnGap: 20 }]}>
          <Text weight={700} style={s.when}>
            {when}
          </Text>
          <View style={{ flexGrow: 1, flexShrink: 1 }}>
            <Text weight={600} style={s.itemTitle}>
              {label}
            </Text>
            <View style={[s.row, s.wrap, { gap: 4 }]}>
              <Check color="black" size={14} strokeWidth={2.6} />
              <Text style={s.meta}>
                {room ? 'Confirmada' : 'Confirmado'}
                {room ? ` · ${booking.people} ${booking.people === 1 ? 'persona' : 'personas'}` : ''}
              </Text>
            </View>
          </View>
        </View>
        <ArrowRight color="black" size={22} />
      </Pressable>
    </View>
  )
}

function Balance() {
  const {
    state: { balance, profile, plans },
    go,
  } = useDemo()
  const plan = plans.find((p) => p.id === profile.plan)
  const team = profile.account === 'team'
  if (!plan) return null
  const entries = [
    {
      id: team ? 'passes' : 'days',
      amount: team ? balance.passes : balance.days,
      total: team ? null : plan.days,
      unit: team ? 'pases' : 'días',
    },
    { id: 'credits', amount: balance.credits, total: team ? null : plan.credits, unit: 'créditos' },
  ]
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Ver movimientos"
      accessibilityLiveRegion="polite"
      testID="today.plan"
      style={(p) => [s.rule, s.balance, press(p)]}
      onPress={() => go('plan')}
    >
      <View style={s.between}>
        <Text weight={600} style={s.label}>
          {team ? 'EQUIPO' : `MI PLAN · ${plan.id}`}
        </Text>
        <ArrowRight color="black" size={20} />
      </View>
      <View style={[s.row, s.wrap, { columnGap: 32 }]}>
        {entries.map(
          ({ id, amount, total, unit }) =>
            amount !== null && (
              <View key={id} style={[s.row, s.wrap, { alignItems: 'baseline', gap: 5 }]}>
                <Text testID={`balance.${id}`} weight={700} style={s.amount}>
                  {amount}
                </Text>
                <Text weight={500} style={s.small}>
                  {total !== null ? `de ${total} ` : ''}
                  {total === null && amount === 1 ? (unit === 'pases' ? 'pase' : 'crédito') : unit}
                </Text>
              </View>
            ),
        )}
      </View>
    </Pressable>
  )
}

function Agenda() {
  const { date, state, go } = useDemo()
  const entries = state.events.filter(
    (e) => e.date === date && e.mine && ['confirmed', 'waiting', 'offered'].includes(e.mine.status),
  )
  const trials = state.requests.filter((r) => r.kind === 'trial' && r.date === date && r.status === 'pending')
  return (
    <>
      {trials.map((r) => (
        <View key={r.id} style={[s.rule, s.item]}>
          <Text weight={600}>Día de prueba · {state.sites.find((v) => v.id === r.siteId)?.name}</Text>
          <Text style={s.meta}>Pedido en revisión</Text>
        </View>
      ))}
      {entries.map((event) => (
        <Pressable
          key={event.id}
          accessibilityRole="button"
          onPress={() => go('event', { id: event.id })}
          style={(p) => [s.between, s.rule, s.item, press(p)]}
        >
          <View style={{ flex: 1 }}>
            <Text weight={600}>
              {hour(event.start)} h · {event.title}
            </Text>
            <Text style={s.meta}>{eventStatus(event)}</Text>
          </View>
          <ArrowRight color="black" size={22} />
        </Pressable>
      ))}
    </>
  )
}

function eventStatus(e: CommunityEvent) {
  if (e.mine?.status === 'confirmed') return 'Lugar confirmado'
  if (e.mine?.status === 'offered') return 'Tenés un lugar para aceptar'
  if (e.mine?.status === 'waiting') return 'En lista de espera'
  if (!e.available) return 'Lista de espera'
  return e.available === 1 ? 'Queda 1 lugar' : `Quedan ${e.available} lugares`
}

function Asado({ event, width }: { event: CommunityEvent; width: number }) {
  const { go } = useDemo()
  const { fontScale } = useWindowDimensions()
  const size = Math.min(94, width * 0.14) / Math.max(1, fontScale)
  return (
    <View style={{ marginTop: 24 }}>
      <Text weight={600} style={[s.label, s.section]}>
        [ EN LA TERRAZA ]
      </Text>
      <Pressable
        testID="today.event"
        accessibilityRole="button"
        onPress={() => go('event', { id: event.id })}
        style={({ pressed }) => pressed && { opacity: 0.78 }}
      >
        <View style={[s.poster, { minHeight: width * 0.34 }]}>
          <View style={{ width: '55%', paddingLeft: '4%', paddingVertical: 16 }}>
            <Text weight={700} style={[s.label, { letterSpacing: 0.5 }]}>
              {shortDate(event.date).toUpperCase()} · {hour(event.start)} H
            </Text>
            <Text
              weight={700}
              style={{ fontSize: size, lineHeight: size * 1.08, letterSpacing: -size * 0.05 }}
            >
              ASADO
            </Text>
          </View>
          <View style={s.grill}>
            <Parrilla />
          </View>
        </View>
        <View style={[s.between, { paddingVertical: 12 }]}>
          <View style={{ flex: 1 }}>
            <Text weight={700} style={s.itemTitle}>
              {event.title}
            </Text>
            <Text style={s.meta}>{eventStatus(event)}</Text>
          </View>
          <ArrowRight color="black" size={22} />
        </View>
      </Pressable>
    </View>
  )
}

// Occupancy is an anonymous snapshot. Pricing and eligibility are checked in Rooms.
function occupancy(state: State, date: string, roomId: string) {
  const overlaps = (slot: State['busy'][number] | State['blocks'][number]) => {
    const [h, m] = slot.start.split(':').map(Number)
    const start = h * 60 + m
    return slot.roomId === roomId && slot.date === date && start < 16 * 60 && start + slot.duration > 15 * 60
  }
  const mine = state.bookings.find((b) => b.status === 'confirmed' && overlaps(b))
  if (mine) return { label: 'Tu reserva', id: mine.id }
  if (state.blocks.some(overlaps)) return { label: 'Bloqueada' }
  if (state.busy.some(overlaps)) return { label: 'Ocupada' }
  return { label: 'Sin reservas', free: true }
}

function RoomMap({ width }: { width: number }) {
  const { state, date, online, go } = useDemo()
  const { fontScale } = useWindowDimensions()
  const patio = state.rooms.find((r) => r.id === 'patio')
  const taller = state.rooms.find((r) => r.id === 'taller')
  if (!patio || !taller) return null
  const timed = date > state.today || (date === state.today && state.time < '15:00')
  const rooms = [patio, taller].map((room) => ({
    room,
    status: !online
      ? { label: 'Sin conexión' }
      : timed
        ? occupancy(state, date, room.id)
        : { label: 'Ver horarios' },
  }))
  const stacked = width / fontScale < 272
  return (
    <View>
      <View style={[s.between, s.wrap, s.control]}>
        <Text weight={700} style={s.label}>
          [ SALAS EN HUMBOLDT ]
        </Text>
        {timed && (
          <Text weight={600} style={s.small}>
            15–16 h
          </Text>
        )}
      </View>
      <View style={s.map}>
        <View
          style={[
            { aspectRatio: 520 / 300, width: '100%' },
            !stacked && { position: 'absolute', top: 0, left: 0 },
          ]}
          pointerEvents="none"
        >
          <Studios patio={!!rooms[0].status.free} taller={!!rooms[1].status.free} />
        </View>
        <View style={stacked ? undefined : s.mapFooter}>
          {rooms.map(({ room, status }, i) => {
            const id = status.id
            return (
              <Pressable
                key={room.id}
                accessibilityRole="button"
                accessibilityLabel={`${room.name}, ${room.capacity} personas, ${status.label}`}
                accessibilityHint={id ? 'Ver tu reserva' : 'Buscar sala en Humboldt'}
                testID={`today.map.${room.id}`}
                onPress={() => (id ? go('detail', { id }) : go('rooms', { roomId: room.id }))}
                style={({ pressed }) => [
                  s.mapRoom,
                  !stacked && s.half,
                  !stacked && { paddingTop: (width * 300) / 520 },
                  pressed && { backgroundColor: '#0002' },
                ]}
              >
                <View style={[s.mapInfo, !stacked && i === 1 && { borderLeftWidth: 1 }]}>
                  <View style={s.between}>
                    <Text weight={700} style={[s.itemTitle, s.flexText]}>
                      {room.name}
                    </Text>
                    <ArrowRight color="black" size={18} />
                  </View>
                  <Text weight={500} style={s.meta}>
                    {room.capacity} pers. · {status.label}
                  </Text>
                </View>
              </Pressable>
            )
          })}
        </View>
      </View>
      <Text style={s.caption}>Ilustración ficticia · Elegí una sala para ver horarios.</Text>
    </View>
  )
}

export default function Home() {
  const { state, date, go } = useDemo()
  const { width, height, fontScale } = useWindowDimensions()
  const rail = sidebarWidth(width, height, fontScale)
  const [measured, setMeasured] = useState(0)
  const canvas = measured || Math.min(1240, width - rail)
  const split = rail > 0 && canvas >= 760 && canvas / fontScale >= 700
  const pad = canvas < 360 ? 16 : canvas < 600 ? 20 : canvas < 940 ? 32 : 48
  const gap = canvas >= 940 ? 56 : 32
  const column = Math.max(0, split ? (canvas - 2 * pad - gap) / 2 : Math.min(680, canvas - 2 * pad))
  const bookings = state.bookings.filter(
    (b) => b.date === date && b.status === 'confirmed' && b.profileId === state.profile.id,
  )
  const earlier = (b: Booking) => date < state.today || (date === state.today && b.end <= state.time)
  const past = bookings.filter(earlier)
  const upcoming = bookings.filter((b) => !earlier(b))
  const multiple = new Set(upcoming.map((b) => b.siteId)).size > 1
  const siteId = upcoming[0]?.siteId ?? state.profile.siteId
  const site = state.sites.find((v) => v.id === siteId)
  const visitor = !state.profile.plan
  const hasRoom = upcoming.some((b) => b.kind === 'room')
  const event = state.events.find(
    (e) => e.id === 'asado' && (e.date > state.today || (e.date === state.today && e.end > state.time)),
  )
  const book = hasRoom ? 'Reservar otra sala' : 'Reservar sala'
  return (
    <View
      onLayout={(e) => setMeasured(e.nativeEvent.layout.width)}
      style={{ width: '100%', paddingHorizontal: pad, paddingTop: split ? 24 : 8, paddingBottom: 40 }}
    >
      <View style={[split ? s.columns : s.stack, { gap: split ? gap : 24 }]}>
        <View style={{ width: column }}>
          <DayPicker />
          {upcoming.length > 0 && site ? (
            <>
              <Headline site={site} width={column} multiple={multiple} />
              {!multiple && <Address site={site} />}
              {upcoming.map((booking) => (
                <BookingLine key={booking.id} booking={booking} showSite={multiple} />
              ))}
            </>
          ) : (
            <View style={s.empty}>
              <Text
                weight={700}
                style={[s.question, { fontSize: column > 440 ? 52 : 38, lineHeight: column > 440 ? 56 : 42 }]}
                accessibilityRole="header"
              >
                ¿Dónde trabajás {date === state.today ? 'hoy' : 'el ' + weekday(date)}?
              </Text>
              {site && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => go('venues')}
                  style={(p) => [s.between, s.item, s.rule, press(p)]}
                >
                  <View style={{ flex: 1 }}>
                    <Text weight={600}>{site.name}</Text>
                    <Text style={s.meta}>{site.address}</Text>
                  </View>
                  <ArrowRight color="black" size={22} />
                </Pressable>
              )}
              {visitor ? (
                <>
                  <Button label="Pedir día de prueba" onPress={() => go('trial', { siteId, date })} />
                  <Button
                    label="Comprar pase diario"
                    variant="outline"
                    onPress={() => go('desk', { kind: 'pass', siteId })}
                  />
                </>
              ) : (
                <Button
                  label="Buscar escritorio"
                  testID="today.bookDesk"
                  onPress={() => go('desk', { siteId })}
                />
              )}
            </View>
          )}
          <Agenda />
          <Balance />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={book}
            testID="today.bookRoom"
            onPress={() => go('rooms', { siteId })}
            style={(p) => [s.between, s.cta, upcoming.length === 0 && s.outline, press(p)]}
          >
            <Text weight={700} style={[s.ctaLabel, s.flexText]}>
              {book}
            </Text>
            <ArrowRight color="black" size={25} strokeWidth={2.2} />
          </Pressable>
          {upcoming.length > 0 && !upcoming.some((b) => b.kind !== 'room') && (
            <Button label="Buscar escritorio" variant="text" onPress={() => go('desk', { siteId })} />
          )}
          {past.length > 0 && (
            <View style={{ marginTop: 24 }}>
              <Text weight={600} style={s.section}>
                Más temprano
              </Text>
              {past.map((booking) => (
                <BookingLine key={booking.id} booking={booking} showSite />
              ))}
            </View>
          )}
        </View>
        <View style={{ width: column }}>
          <RoomMap width={column} />
          {event && <Asado event={event} width={column} />}
        </View>
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  columns: { flexDirection: 'row', alignItems: 'flex-start' },
  stack: { alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  wrap: { flexWrap: 'wrap' },
  control: { minHeight: 48 },
  pressed: { backgroundColor: '#E8E8E8' },
  day: {
    minHeight: 48,
    minWidth: 58,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    backgroundColor: '#F5F5F5',
  },
  active: { backgroundColor: lime },
  label: { fontSize: 13, lineHeight: 19, letterSpacing: 1.05 },
  small: { fontSize: 14, lineHeight: 20 },
  meta: { fontSize: 13, lineHeight: 19, color: '#414141' },
  flexText: { flexShrink: 1 },
  link: { textDecorationLine: 'underline' },
  headline: { marginTop: 6, marginBottom: 4 },
  empty: { gap: 12, marginVertical: 16 },
  question: { letterSpacing: -1.7 },
  title: { fontSize: 24, lineHeight: 28, letterSpacing: -0.7 },
  rule: { borderTopWidth: 1 },
  item: { paddingVertical: 16, minHeight: 64 },
  itemTitle: { fontSize: 17, lineHeight: 23, letterSpacing: -0.35 },
  when: { fontSize: 18, lineHeight: 24, letterSpacing: -0.5 },
  balance: { paddingVertical: 18, gap: 6 },
  amount: { fontSize: 34, lineHeight: 39, letterSpacing: -1.3 },
  cta: { minHeight: 57, backgroundColor: lime, paddingHorizontal: 20, paddingVertical: 14 },
  outline: { borderWidth: 1, backgroundColor: 'white' },
  ctaLabel: { fontSize: 19, lineHeight: 25, letterSpacing: -0.5 },
  section: { paddingVertical: 12 },
  map: { backgroundColor: '#C7DEFF' },
  mapFooter: { flexDirection: 'row' },
  mapRoom: { minHeight: 56, justifyContent: 'flex-end' },
  half: { flex: 1 },
  mapInfo: { paddingVertical: 12, paddingHorizontal: 10, borderTopWidth: 1, gap: 3, flexGrow: 1 },
  caption: { fontSize: 12, lineHeight: 18, color: '#525252', marginTop: 8 },
  poster: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FF623E', overflow: 'hidden' },
  grill: { position: 'absolute', right: 0, top: 0, bottom: 0, width: '47%' },
})
