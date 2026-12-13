import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { ArrowRight, Asterisk } from 'lucide-react-native'
import type { CommunityEvent, Person, SiteId } from '../shared/contract'
import { useDemo } from './demo'
import { Button, Label, Text, Title } from './ui'
import { Choices, day, Field, Refresh, lime, s, status, useOperation } from './community/common'
import Reception from './community/Reception'
import Card from './community/Card'

export default function Community() {
  const { route, params, state } = useDemo()
  const key = state.profile.id
  if (route === 'event') return <EventDetail key={key + params.id} />
  if (route === 'card') return <Card key={key} />
  if (route === 'reception') return <Reception key={key} />
  return <Directory key={key + params.tab} />
}

function Directory() {
  const { state, params, date, go, online } = useDemo()
  const [tab, setTab] = useState(params.tab === 'barrio' ? 'Barrio' : 'Agenda')
  const [site, setSite] = useState<SiteId | ''>('')
  const [when, setWhen] = useState('')
  const source = tab === 'Agenda' ? state.events : state.people
  const dates = [...new Set(source.map((item) => item.date))].sort()
  const show = (item: { siteId: SiteId; date?: string }) =>
    (!site || site === item.siteId) && (!when || item.date === when)
  const events = state.events.filter(show).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))
  const benefits = state.benefits.filter(show)
  const people = state.people.filter(show)
  const venue = (id: SiteId) => state.sites.find((v) => v.id === id)?.name
  return (
    <View style={s.page}>
      <Title>Comunidad</Title>
      <Choices
        items={['Agenda', 'Personas', 'Barrio'].map((id) => ({ id, name: id }))}
        value={tab}
        onChange={(id) => {
          setTab(id)
          setWhen(id === 'Personas' ? date : '')
        }}
      />
      <View style={s.group}>
        <Choices<SiteId | ''>
          items={[{ id: '', name: 'Todas las sedes' }, ...state.sites]}
          value={site}
          onChange={setSite}
        />
        {tab !== 'Barrio' && (
          <Choices
            items={[
              { id: '', name: 'Todos los días' },
              ...[...new Set([date, ...dates])].sort().map((id) => ({ id, name: day(id) })),
            ]}
            value={when}
            onChange={setWhen}
          />
        )}
      </View>
      {tab === 'Agenda' && (
        <>
          {!events.length && (
            <Text>
              {online ? 'No hay encuentros para esta selección.' : 'Conectate para consultar los encuentros.'}
            </Text>
          )}
          {events.map((event) => (
            <Pressable
              key={event.id}
              accessibilityRole="button"
              onPress={() => go('event', { id: event.id })}
              style={({ pressed }) => [s.group, { opacity: pressed ? 0.65 : 1 }]}
            >
              <Poster event={event} />
              <View style={s.row}>
                <Text style={[s.heading, { flex: 1 }]} weight={700}>
                  {event.title}
                </Text>
                <ArrowRight color="black" />
              </View>
              <Text>{event.mine ? status(event.mine) : availability(event)}</Text>
            </Pressable>
          ))}
        </>
      )}
      {tab === 'Personas' &&
        (state.profile.role !== 'member' ? (
          <Text>El directorio es solo para socios.</Text>
        ) : !online ? (
          <Text>Conectate para consultar los perfiles visibles.</Text>
        ) : (
          <>
            <Text>Estas personas planean ir. La reserva no confirma que estén en la sede.</Text>
            <Visibility />
            {!people.length && <Text>No hay perfiles visibles para esta selección.</Text>}
            {people.map((p) => (
              <View style={s.entry} key={[p.id, p.date, p.siteId].join('-')}>
                <Label>
                  {day(p.date)} · {venue(p.siteId)}
                </Label>
                <Text weight={700} style={s.heading}>
                  {p.name}
                </Text>
                <Text>{[p.profession, p.project].filter(Boolean).join(' · ')}</Text>
                {!!p.topic && <Text>Podés preguntarle sobre {p.topic}.</Text>}
                {p.id !== state.profile.id && <PersonActions person={p} />}
              </View>
            ))}
          </>
        ))}
      {tab === 'Barrio' && (
        <View style={s.group}>
          <Text>Comercios ficticios. Mostrá tu carnet antes de pagar.</Text>
          {!benefits.length && <Text>No hay beneficios para esta sede.</Text>}
          {benefits.map((b) => (
            <View style={s.entry} key={b.siteId + b.name}>
              <Label>{venue(b.siteId)}</Label>
              <Text weight={700} style={s.heading}>
                {b.name}
              </Text>
              <Text>{b.details}</Text>
              <Text style={s.small}>
                {b.expires < state.today ? 'Venció el' : 'Hasta el'} {day(b.expires, true)}
              </Text>
            </View>
          ))}
          <Button label="Mi carnet" onPress={() => go('card')} />
        </View>
      )}
    </View>
  )
}

function Visibility() {
  const {
    state: { profile },
  } = useDemo()
  const { run, disabled, feedback } = useOperation()
  return (
    <View style={s.group}>
      <Text weight={600}>{profile.visible ? 'Tu perfil es visible' : 'Tu perfil está oculto'}</Text>
      <Text style={s.small}>
        Lo ven socios que coinciden con vos en día, sede y tipo de cuenta. Podés ocultarlo cuando quieras.
      </Text>
      <Button
        variant="outline"
        disabled={disabled}
        label={profile.visible ? 'Ocultarme' : 'Mostrar mi perfil'}
        onPress={() => run({ type: 'profile', visible: !profile.visible }, 'Visibilidad actualizada.')}
      />
      {feedback}
    </View>
  )
}

function PersonActions({ person: p }: { person: Person }) {
  const { run, disabled, feedback } = useOperation()
  const [mode, setMode] = useState('')
  const [reason, setReason] = useState('')
  return (
    <View style={s.group}>
      {!mode ? (
        <View style={s.row}>
          <Button variant="text" label="Bloquear" onPress={() => setMode('hide')} />
          <Button variant="text" label="Reportar" onPress={() => setMode('report')} />
        </View>
      ) : (
        <>
          {mode === 'hide' ? (
            <Text>Ambos dejarán de verse en el directorio.</Text>
          ) : (
            <Field label="Motivo del reporte" value={reason} onChangeText={setReason} />
          )}
          <Button
            disabled={disabled || (mode === 'report' && !reason.trim())}
            label={mode === 'hide' ? 'Confirmar bloqueo' : 'Enviar a recepción'}
            onPress={async () => {
              const result =
                mode === 'hide'
                  ? await run({ type: 'hide', profileId: p.id }, 'Perfil bloqueado.')
                  : await run(
                      {
                        type: 'request',
                        kind: 'report',
                        siteId: p.siteId,
                        date: p.date,
                        details: p.name + ' · ' + reason.trim(),
                      },
                      'Reporte enviado.',
                    )
              if (result) {
                setMode('')
                setReason('')
              }
            }}
          />
          <Button variant="text" label="Cancelar" onPress={() => setMode('')} />
        </>
      )}
      {feedback}
    </View>
  )
}

function Poster({ event }: { event: CommunityEvent }) {
  const { state } = useDemo()
  return (
    <View style={[s.row, { backgroundColor: 'black', padding: 20, justifyContent: 'space-between' }]}>
      <View style={{ flexGrow: 1, flexShrink: 1, gap: 4 }}>
        <Text weight={700} style={{ color: lime, fontSize: 34, lineHeight: 40, letterSpacing: -1 }}>
          {day(event.date).toUpperCase()}
        </Text>
        <Text weight={500} style={{ color: 'white' }}>
          {state.sites.find((v) => v.id === event.siteId)?.name} · {event.start} a {event.end} h
        </Text>
      </View>
      <Asterisk size={64} strokeWidth={3} color={lime} />
    </View>
  )
}
function availability(e: CommunityEvent) {
  return e.available === 1
    ? 'Último lugar'
    : e.available > 0
      ? e.available + ' lugares libres'
      : 'Cupo completo · Lista de espera'
}

function EventDetail() {
  const { params, state, go, online } = useDemo()
  const { run, disabled, feedback } = useOperation()
  const [leaving, setLeaving] = useState(false)
  const event = state.events.find((e) => e.id === params.id)
  if (!event)
    return <Text>{online ? 'Este encuentro no está disponible.' : 'Conectate para ver este encuentro.'}</Text>
  const { mine, id } = event
  const joined = mine && ['confirmed', 'waiting', 'offered'].includes(mine.status)
  const site = state.sites.find((v) => v.id === event.siteId)
  const closed = event.date + event.start <= state.today + state.time
  return (
    <View style={s.page}>
      <Title>{event.title}</Title>
      <Poster event={event} />
      <View style={s.group}>
        <Text weight={600}>
          {day(event.date, true)} · {site?.address}
        </Text>
        <Text>Organiza {event.host}</Text>
        <Text>{event.accessibility}</Text>
        <Text>{event.conditions}</Text>
      </View>
      <View style={s.entry}>
        <Text weight={700} style={s.heading} accessibilityLiveRegion="polite">
          {mine ? status(mine) : closed ? 'Inscripción cerrada' : availability(event)}
        </Text>
        <Text>
          Cupo de {event.capacity} · {event.available} libres · {event.waiting} en espera
        </Text>
        <Text style={s.small}>
          Ejemplo ·{' '}
          {event.conditions.includes('10 minutos')
            ? 'Si vence la oferta, el lugar pasa a la siguiente persona.'
            : 'Si se libera un lugar, la primera persona en espera tiene 10 minutos para aceptarlo. Después pasa a la siguiente.'}
        </Text>
        {feedback}
        {state.profile.role === 'staff' ? (
          <Button label="Ver inscripciones" onPress={() => go('reception', { tab: 'Eventos' })} />
        ) : state.profile.role === 'visitor' ? (
          <Text>La inscripción es solo para socios.</Text>
        ) : (
          !closed &&
          (leaving && joined ? (
            <>
              <Text>Si te bajás, perdés tu lugar.</Text>
              <Button
                testID="event.leave.confirm"
                disabled={disabled}
                label="Confirmar baja"
                onPress={async () => {
                  if (await run({ type: 'leave', eventId: id }, 'Te diste de baja.')) setLeaving(false)
                }}
              />
              <Button variant="text" label="Mantener inscripción" onPress={() => setLeaving(false)} />
            </>
          ) : (
            <>
              {mine?.status === 'offered' && (
                <Button
                  testID="event.accept"
                  disabled={disabled}
                  label="Aceptar lugar"
                  onPress={() => run({ type: 'accept', eventId: id }, 'Lugar aceptado.')}
                />
              )}
              {joined ? (
                <Button
                  testID="event.leave"
                  disabled={disabled}
                  variant="outline"
                  label={mine.status === 'waiting' ? 'Salir de la lista' : 'Bajarme'}
                  onPress={() => setLeaving(true)}
                />
              ) : (
                <Button
                  testID="event.join"
                  disabled={disabled}
                  label={event.available ? 'Sumarme' : 'Anotarme en espera'}
                  onPress={() => run({ type: 'join', eventId: id }, 'Inscripción registrada.')}
                />
              )}
            </>
          ))
        )}
        <Refresh label="Actualizar cupos" />
      </View>
    </View>
  )
}
