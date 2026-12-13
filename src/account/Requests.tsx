import React, { useState } from 'react'
import { View } from 'react-native'
import type { RequestKind, Ticket } from '../../shared/contract'
import { useDemo } from '../demo'
import { Button, Label, Text, Title } from '../ui'
import { day, Field, line, Notice, Row, useOperation } from './common'

const names: Record<RequestKind, string> = {
  trial: 'Día de prueba',
  event: 'Evento a medida',
  changePlan: 'Cambio de plan',
  cancelPlan: 'Baja del plan',
  delete: 'Baja de cuenta',
  report: 'Reportar perfil',
  support: 'Consulta a recepción',
}
const statuses = { pending: 'En revisión', approved: 'Aprobada', rejected: 'Rechazada' }
function RequestInfo({ ticket: t }: { ticket: Ticket }) {
  const { state, go } = useDemo()
  const site = state.sites.find((s) => s.id === t.siteId)
  return (
    <View style={line}>
      <Label>
        {statuses[t.status]} · {t.id}
      </Label>
      <Text weight={700}>{names[t.kind]}</Text>
      <Text>
        {day(t.date)} · {site?.name}
        {'\n'}
        {site?.address}
      </Text>
      <Text>{t.details}</Text>
      {t.bookingId && <Button label="Ver reserva" onPress={() => go('detail', { id: t.bookingId! })} />}
    </View>
  )
}

export function Requests() {
  const { state, go, refresh, online } = useDemo()
  const [error, setError] = useState('')
  const mine = state.requests.filter((t) => t.profileId === state.profile.id)
  return (
    <>
      <Title>Solicitudes</Title>
      <Button
        label="Consultar estado"
        variant="outline"
        onPress={() => {
          setError('')
          refresh().catch(() => setError('No pudimos actualizar las solicitudes.'))
        }}
      />
      <Notice error message={error} />
      {!mine.length && (
        <Text>
          {online ? 'Todavía no hiciste ningún pedido.' : 'Conectate para consultar tus solicitudes.'}
        </Text>
      )}
      {mine.map((t) => (
        <RequestInfo key={t.id} ticket={t} />
      ))}
      {state.profile.role === 'visitor' && <Row title="Pedir día de prueba" onPress={() => go('trial')} />}
      <Row title="Consultar por un evento" onPress={() => go('support', { kind: 'event' })} />
      <Row title="Otra consulta" onPress={() => go('support')} />
    </>
  )
}

function parseDate(value: string) {
  const [d, m, y] = value.split('/')
  const iso = y + '-' + m + '-' + d
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) &&
    Number.isFinite(Date.parse(iso)) &&
    new Date(iso).toISOString().startsWith(iso)
    ? iso
    : ''
}

export function Support() {
  const { state: s, route, params, go, date } = useDemo()
  const kind: RequestKind =
    route === 'trial'
      ? 'trial'
      : Object.prototype.hasOwnProperty.call(names, params.kind)
        ? (params.kind as RequestKind)
        : 'support'
  const trial = kind === 'trial',
    event = kind === 'event',
    plan = kind === 'cancelPlan' || kind === 'changePlan'
  const [siteId, setSite] = useState(
    s.sites.find((v) => v.id === (params.siteId || params.site))?.id ??
      (trial ? 'humboldt' : s.profile.siteId),
  )
  const initial = plan ? s.cycleEnd : trial || event ? params.date || date : s.today
  const [value, setValue] = useState((initial < s.today ? s.today : initial).split('-').reverse().join('/'))
  const [details, setDetails] = useState(params.details || params.message || '')
  const [people, setPeople] = useState('')
  const [layout, setLayout] = useState('')
  const [tech, setTech] = useState('')
  const [sent, setSent] = useState<Ticket>()
  const op = useOperation()
  const requested = parseDate(value)
  const body = event
    ? [people + ' personas', layout.trim(), tech.trim(), details.trim()].filter(Boolean).join(' · ')
    : details.trim() || names[kind]
  const valid =
    requested >= s.today &&
    (event
      ? Number(people) > 0 && /^\d+$/.test(people) && layout.trim() && tech.trim()
      : trial || kind === 'cancelPlan' || kind === 'delete' || details.trim())
  if (trial && s.profile.role !== 'visitor') return <Text>El día de prueba es para visitas.</Text>
  if (sent)
    return (
      <>
        <Title>Solicitud enviada</Title>
        <Notice message="Recibimos tu pedido. Podés seguirlo en Solicitudes." />
        <RequestInfo ticket={s.requests.find((t) => t.id === sent.id) ?? sent} />
        <Button label="Ver solicitudes" onPress={() => go('requests')} />
      </>
    )
  return (
    <>
      <Title>{names[kind]}</Title>
      {trial && <Text>La prueba es gratis. Esperá la confirmación del equipo antes de venir.</Text>}
      {event && <Text>Contanos qué necesitás. El pedido no reserva el espacio.</Text>}
      {plan && (
        <Text>
          La fecha es tentativa. Tu plan y tus reservas siguen vigentes hasta que el equipo revise el pedido y
          confirme las condiciones.
        </Text>
      )}
      {kind === 'delete' && (
        <Text>
          El equipo revisará tus reservas y pagos pendientes. Enviar el pedido no elimina tu cuenta ni cancela
          reservas.
        </Text>
      )}
      <Label>Sede</Label>
      <View>
        {s.sites.map((v) => (
          <Row
            key={v.id}
            selected={v.id === siteId}
            title={v.name}
            note={v.address}
            onPress={() => setSite(v.id)}
          />
        ))}
      </View>
      {(trial || plan || event) && (
        <>
          <Field
            label={(plan ? 'Fecha de cambio solicitada' : 'Fecha solicitada') + ' (DD/MM/AAAA)'}
            value={value}
            set={setValue}
            max={10}
          />
          {requested < s.today && <Notice error message="Ingresá una fecha válida a partir de hoy." />}
        </>
      )}
      {event && (
        <>
          <Field numeric label="Cantidad de personas" value={people} set={setPeople} max={4} />
          <Field label="Armado del espacio" value={layout} set={setLayout} />
          <Field label="Necesidades técnicas" value={tech} set={setTech} />
        </>
      )}
      <Field
        multiline
        label={
          trial || event || kind === 'delete' || kind === 'cancelPlan'
            ? 'Comentarios (opcional)'
            : 'Detalle del pedido'
        }
        value={details}
        set={setDetails}
        max={240}
      />
      {op.notice}
      <Button
        testID={trial ? 'trial.submit' : 'support.submit'}
        label={trial ? 'Pedir día de prueba' : 'Enviar solicitud'}
        disabled={!valid || op.disabled}
        onPress={() =>
          op.run(
            { type: 'request', kind, siteId, date: requested, details: body },
            'Solicitud enviada',
            setSent,
          )
        }
      />
    </>
  )
}

export function Privacy() {
  const {
    state: { profile: p },
    go,
  } = useDemo()
  const [name, setName] = useState(p.name)
  const [project, setProject] = useState(p.project)
  const [profession, setProfession] = useState(p.profession)
  const [topic, setTopic] = useState(p.topic)
  const op = useOperation()
  return (
    <>
      <Title>Privacidad</Title>
      {p.role === 'member' && (
        <>
          <Text weight={700}>{p.visible ? 'Aparecés en Personas' : 'Tu perfil está oculto'}</Text>
          <Text>
            Si participás, otros socios que reservaron para el mismo día y sede en la misma modalidad de
            cuenta pueden ver los datos de abajo. Podés ocultarte y seguir reservando.
          </Text>
          <Button
            testID="privacy.toggle"
            variant="outline"
            label={p.visible ? 'Ocultar mi perfil' : 'Mostrar mi perfil'}
            disabled={op.disabled}
            onPress={() =>
              op.run(
                { type: 'profile', visible: !p.visible },
                p.visible ? 'Perfil oculto.' : 'Perfil visible.',
              )
            }
          />
        </>
      )}
      <Field label="Nombre elegido" value={name} set={setName} />
      <Field label="Proyecto" value={project} set={setProject} />
      <Field label="Oficio" value={profession} set={setProfession} />
      <Field label="Podés consultarme sobre" value={topic} set={setTopic} />
      {op.notice}
      <Button
        label="Guardar perfil"
        disabled={!name.trim() || op.disabled}
        onPress={() =>
          op.run({ type: 'profile', name: name.trim(), project, profession, topic }, 'Perfil guardado.')
        }
      />
      <Row title="Solicitar baja de cuenta" onPress={() => go('support', { kind: 'delete' })} />
    </>
  )
}
