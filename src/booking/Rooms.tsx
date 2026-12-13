import React, { useEffect, useRef, useState } from 'react'
import { Keyboard, Pressable, TextInput, View } from 'react-native'
import { ArrowRight, Check, ChevronLeft, ChevronRight, Search } from 'lucide-react-native'
import type { Action, Booking, Room, Slot } from '../../shared/contract'
import { useDemo } from '../demo'
import { Button, Label, Text, Title } from '../ui'
import { Choice, Counter, Dates, Note, Offline, Venue, styles as s, useOperation } from './controls'
import { clock, minutes, parseFinder, type Filters } from './finder'
import { dateName, errorText, quantity, roomFor, siteFor, slotFields, span } from './format'
import { useQuotes } from './quotes'
import { candidates } from './times'

function Finder({ filters, apply }: { filters: Filters; apply: (next: Filters) => void }) {
  const { state } = useDemo()
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState('')
  const [preview, setPreview] = useState<Filters>()
  const [error, setError] = useState('')
  function parse() {
    Keyboard.dismiss()
    const parsed = parseFinder(input, state.today)
    if (!parsed.changes) return setError(parsed.error)
    const next = { ...filters, ...parsed.changes }
    if (next.date > state.cycleEnd)
      return setError('Elegí una fecha hasta el ' + dateName(state.cycleEnd) + '.')
    setPreview(next)
  }
  return (
    <View style={s.block}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        testID="rooms.finder"
        onPress={() => {
          setOpen(!open)
          setPreview(undefined)
        }}
        style={({ pressed }) => [s.row, { minHeight: 48, opacity: pressed ? 0.6 : 1 }]}
      >
        <Search size={19} />
        <Text weight={600} style={{ textDecorationLine: 'underline' }}>
          {open ? 'Cerrar búsqueda' : 'Buscar con una frase'}
        </Text>
      </Pressable>
      {open && (
        <View style={s.block}>
          <Text style={s.small}>
            Por ejemplo, “Mañana en Dorrego a las 15 para cuatro con pantalla”. Completamos el resto con tus
            filtros.
          </Text>
          <TextInput
            testID="rooms.query"
            accessibilityLabel="Describí la sala y el horario"
            value={input}
            style={s.input}
            multiline
            maxLength={240}
            placeholderTextColor="#595959"
            placeholder="Necesito una sala…"
            onChangeText={(v) => {
              setInput(v)
              setPreview(undefined)
              setError('')
            }}
          />
          {error && <Note error>{error}</Note>}
          {preview ? (
            <View style={s.panel}>
              <Label>Revisá la búsqueda</Label>
              <Text weight={600}>
                {siteFor(state, preview.siteId).name} · {dateName(preview.date, true)}
              </Text>
              <Text>{siteFor(state, preview.siteId).address}</Text>
              <Text>
                {[
                  preview.asap ? 'Lo antes posible' : preview.start,
                  preview.duration + ' min',
                  quantity(preview.people, 'persona'),
                  preview.screen && 'Pantalla',
                  preview.video && 'Videollamada',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              <Button
                label="Aplicar filtros"
                testID="rooms.apply"
                onPress={() => {
                  apply(preview)
                  setOpen(false)
                  setPreview(undefined)
                }}
              />
            </View>
          ) : (
            <Button label="Revisar búsqueda" variant="black" disabled={!input.trim()} onPress={parse} />
          )}
        </View>
      )}
    </View>
  )
}
function Time({ filters: f, update }: { filters: Filters; update: (patch: Partial<Filters>) => void }) {
  const [expanded, setExpanded] = useState(false)
  const [offset, setOffset] = useState(0)
  const minute = minutes(f.start)
  const lower = Math.max(0, Math.min(1440 - 120, minute - 60 + offset))
  return (
    <View style={s.block}>
      <View style={s.apart}>
        <Text weight={600}>Inicio</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: f.asap }}
          onPress={() => update({ asap: !f.asap })}
          style={{ justifyContent: 'center', minHeight: 48 }}
        >
          <Text weight={600} style={{ textDecorationLine: 'underline' }}>
            {f.asap ? 'Elegir horario' : 'Lo antes posible'}
          </Text>
        </Pressable>
      </View>
      {f.asap ? (
        <Text weight={600}>Lo antes posible</Text>
      ) : (
        <>
          <View style={[s.row, { gap: 4 }]}>
            <Choice
              label="Media hora antes"
              disabled={minute < 30}
              onPress={() => update({ start: clock(minute - 30) })}
            >
              <ChevronLeft size={18} />
            </Choice>
            <Choice
              grow
              label={'Inicio ' + f.start + '. Elegir horario'}
              selected
              testID={'rooms.slot.' + f.start.replace(':', '')}
              onPress={() => {
                setExpanded(!expanded)
                setOffset(0)
              }}
            >
              <Text weight={700} style={s.heading}>
                {f.start}
              </Text>
            </Choice>
            <Choice
              label="Media hora después"
              disabled={minute + 30 + f.duration > 1440}
              onPress={() => update({ start: clock(minute + 30) })}
            >
              <ChevronRight size={18} />
            </Choice>
          </View>
          {expanded && (
            <View style={s.row}>
              <Choice
                label="Dos horas antes"
                disabled={!lower}
                onPress={() => setOffset(lower - 120 - minute + 60)}
              >
                <ChevronLeft size={16} />
              </Choice>
              {Array.from({ length: 8 }, (_, i) => clock(lower + i * 15)).map((t) => (
                <Choice
                  key={t}
                  label={t}
                  selected={t === f.start}
                  testID={t === f.start ? undefined : 'rooms.slot.' + t.replace(':', '')}
                  onPress={() => {
                    update({ start: t })
                    setExpanded(false)
                  }}
                />
              ))}
              <Choice
                label="Dos horas después"
                disabled={lower + 120 >= 1440}
                onPress={() => setOffset(lower + 120 - minute + 60)}
              >
                <ChevronRight size={16} />
              </Choice>
            </View>
          )}
        </>
      )}
    </View>
  )
}

export function Results({
  slot,
  original,
  changeTime,
}: {
  slot: Slot
  original?: Booking
  changeTime?: (start: string) => void
}) {
  const { state, act, online, params } = useDemo()
  const { review } = useQuotes()
  const op = useOperation()
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{ key: string; rooms?: Room[]; error?: string }>()
  const query = JSON.stringify({ type: 'availability', ...slotFields(slot), bookingId: original?.id })
  const key = JSON.stringify([query, state.busy, state.blocks, state.time, online, retry])
  const send = useRef(act)
  useEffect(() => {
    send.current = act
  }, [act])
  useEffect(() => {
    if (!online) return
    let active = true
    const timer = setTimeout(async () => {
      try {
        const rooms: Room[] = await send.current(
          JSON.parse(query) as Extract<Action, { type: 'availability' }>,
        )
        if (active) setResult({ key, rooms })
      } catch (e) {
        if (active) setResult({ key, error: errorText(e) })
      }
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [online, key, query])
  if (!online) return null
  if (!result || result.key !== key) return <Note>Consultando salas…</Note>
  const alternatives = candidates(state, slot, original)
    .filter((t) => t !== slot.start)
    .sort(
      (a, b) =>
        Math.abs(minutes(a) - minutes(slot.start)) - Math.abs(minutes(b) - minutes(slot.start)) ||
        b.localeCompare(a),
    )
    .slice(0, 2)
  return (
    <View style={s.block}>
      <Label>
        {siteFor(state, slot.siteId).name} · {span(slot)}
      </Label>
      {result.error ? (
        <>
          <Note error>{result.error}</Note>
          <Button label="Volver a intentar" variant="outline" onPress={() => setRetry(retry + 1)} />
        </>
      ) : (
        !result.rooms?.length && <Note>No hay salas disponibles con estos filtros.</Note>
      )}
      {op.error && <Note error>{op.error}</Note>}
      {params.roomId &&
        result.rooms &&
        !result.rooms.some((r) => r.id === params.roomId) &&
        roomFor(state, params.roomId)?.siteId === slot.siteId && (
          <Note>{roomFor(state, params.roomId)?.name} no está disponible con estos filtros.</Note>
        )}
      {result.rooms?.map((room) => (
        <Pressable
          accessibilityRole="button"
          key={room.id}
          testID={'rooms.room.' + room.id}
          disabled={op.busy}
          accessibilityState={{ disabled: op.busy }}
          onPress={() =>
            op.run(() => review({ ...slotFields(slot), kind: 'room', roomId: room.id }, original?.id))
          }
          style={({ pressed }) => [
            s.rule,
            { backgroundColor: pressed ? '#F0FFD8' : 'white', paddingBottom: 12 },
          ]}
        >
          {params.roomId === room.id && <Label>Tu selección</Label>}
          <View style={s.apart}>
            <Text weight={700} style={s.heading}>
              {room.name}
            </Text>
            <View style={s.row}>
              <Text weight={600}>
                {state.profile.plan
                  ? quantity(Math.ceil((room.credits * slot.duration) / 60), 'crédito')
                  : 'Ver precio'}
              </Text>
              <ArrowRight size={20} />
            </View>
          </View>
          <Text>
            {room.layout} · Hasta {quantity(room.capacity, 'persona')}
          </Text>
          <Text style={s.small}>
            {room.screen ? 'Pantalla' : 'Sin pantalla'} ·{' '}
            {room.video === null
              ? 'Videollamada a consultar'
              : room.video
                ? 'Videollamada'
                : 'Sin videollamada'}
          </Text>
          <Text style={s.small}>{room.accessibility}</Text>
        </Pressable>
      ))}
      {op.busy && <Note>Calculando el total…</Note>}
      {changeTime && alternatives.length > 0 && (
        <View style={s.rule}>
          <Text weight={600}>Probar otro horario</Text>
          <View style={s.row}>
            {alternatives.map((t) => (
              <Choice key={t} label={t} grow onPress={() => changeTime(t)} />
            ))}
          </View>
        </View>
      )}
    </View>
  )
}

export function Rooms({ original }: { original?: Booking }) {
  const { state, date, params, online } = useDemo()
  const [filters, setFilters] = useState<Filters>(() => {
    const day = date < state.today ? state.today : date
    const existing = state.bookings.find(
      (b) => b.date === day && b.status === 'confirmed' && b.kind !== 'room',
    )
    const chosen = roomFor(state, params.roomId)
    return original
      ? { ...slotFields(original), asap: false }
      : {
          siteId:
            chosen?.siteId ??
            state.sites.find((x) => x.id === params.siteId)?.id ??
            existing?.siteId ??
            state.profile.siteId,
          date: day,
          people: 4,
          start: '15:00',
          duration: 60,
          screen: true,
          video: false,
          asap: day === state.today && state.time >= '15:00',
        }
  })
  const update = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch })
  const earliest = filters.asap ? candidates(state, filters, original)[0] : filters.start
  const site = siteFor(state, filters.siteId)
  return (
    <View style={s.page}>
      <View>
        <Title>{original ? 'Cambiar sala' : 'Reservar sala'}</Title>
        {original && (
          <Text>Tu reserva de {span(original)} sigue vigente hasta que confirmes el cambio.</Text>
        )}
        <Finder filters={filters} apply={setFilters} />
      </View>
      <Venue value={filters.siteId} change={(siteId) => update({ siteId })} />
      <Dates key={filters.date} value={filters.date} change={(date) => update({ date })} />
      <View style={s.apart}>
        <Counter label="Personas" value={filters.people} max={99} change={(people) => update({ people })} />
        <Counter
          label="Minutos"
          value={filters.duration}
          by={30}
          max={480}
          change={(duration) => update({ duration })}
        />
      </View>
      <Time key={String(filters.asap)} filters={filters} update={update} />
      <View style={s.row}>
        {(['screen', 'video'] as const).map((k) => {
          const label = k === 'screen' ? 'Pantalla' : 'Videollamada'
          return (
            <Choice
              key={k}
              grow
              label={label}
              testID={'rooms.' + k}
              selected={!!filters[k]}
              onPress={() => update({ [k]: !filters[k] })}
            >
              {filters[k] && <Check size={16} />}
              <Text weight={600}>{label}</Text>
            </Choice>
          )
        })}
      </View>
      <Offline />
      {online &&
        (earliest ? (
          <Results
            key={JSON.stringify(filters)}
            slot={{ ...filters, start: earliest }}
            original={original}
            changeTime={(start) => update({ start, asap: false })}
          />
        ) : (
          <Note>No encontramos un horario para ese día. Probá con otra fecha o sede.</Note>
        ))}
      <Text style={s.small}>
        Recepción · {site.hours}.{' '}
        {site.access24 && state.profile.access24
          ? 'Tenés acceso 24 h. Tus visitas ingresan con recepción abierta.'
          : 'Tu ingreso requiere recepción abierta.'}
      </Text>
    </View>
  )
}
