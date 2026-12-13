import React, { useState } from 'react'
import { View } from 'react-native'
import type { Booking, SiteId } from '../../shared/contract'
import { useDemo } from '../demo'
import { Button, Label, Text, Title } from '../ui'
import { Choice, Dates, Note, Offline, Venue, styles as s, useOperation } from './controls'
import { addDays, weekday } from './finder'
import { dateName, siteFor, quantity } from './format'
import { useQuotes } from './quotes'

export function Desk({ original }: { original?: Booking }) {
  const { state, date, params, go, online } = useDemo()
  const { profile, sites, balance } = state
  const { review } = useQuotes()
  const op = useOperation()
  const [day, setDay] = useState(original?.date ?? (date < state.today ? state.today : date))
  const [siteId, setSite] = useState<SiteId>(
    original?.siteId ?? sites.find((x) => x.id === params.siteId)?.id ?? profile.siteId,
  )
  const [pass, setPass] = useState(
    original?.kind === 'pass' || !profile.plan || params.kind === 'pass' || params.pass === '1',
  )
  const team = profile.account === 'team'
  const fixed = profile.plan === 'Desk' && !team && !pass
  const lv = profile.plan === 'LV' && !team && !pass
  const allowed = (d: string) =>
    lv ? [1, 5].includes(weekday(d)) : pass ? weekday(d) > 0 && weekday(d) < 6 : true
  const next = Array.from({ length: 7 }, (_, i) => addDays(day, i + 1)).find(
    (d) => d <= state.cycleEnd && allowed(d),
  )
  const existing = state.bookings.find(
    (b) => b.id !== original?.id && b.status === 'confirmed' && b.kind !== 'room' && b.date === day,
  )
  const wrongSite = fixed && siteId !== profile.siteId
  const site = siteFor(state, siteId)
  const registration = siteFor(state, profile.siteId)
  const kind = pass ? 'pass' : 'desk'
  const submit = () =>
    op.run(() =>
      review({ siteId, date: day, kind, start: '08:00', duration: 720, people: 1 }, original?.id),
    )
  return (
    <View style={s.page}>
      <Title>{original ? 'Cambiar escritorio' : pass ? 'Pase diario' : 'Reservar escritorio'}</Title>
      {!original && profile.plan && !team && (
        <View style={s.row}>
          <Choice
            grow
            label={'Mi plan · ' + profile.plan}
            selected={!pass}
            onPress={() => {
              setPass(false)
              op.clear()
            }}
          />
          <Choice
            grow
            label="Pase diario"
            selected={pass}
            onPress={() => {
              setPass(true)
              op.clear()
            }}
          />
        </View>
      )}
      <Dates
        key={day}
        value={day}
        change={(d) => {
          setDay(d)
          op.clear()
        }}
        allowed={allowed}
      />
      {(lv || pass) && (
        <View style={s.block}>
          <Text>{lv ? 'Tu plan cubre lunes y viernes.' : 'El pase diario es de lunes a viernes.'}</Text>
          {!allowed(day) && next && (
            <Button
              label={'Ver el ' + dateName(next, true)}
              variant="outline"
              onPress={() => {
                setDay(next)
                op.clear()
              }}
            />
          )}
        </View>
      )}
      <Venue
        value={siteId}
        change={(id) => {
          setSite(id)
          op.clear()
        }}
      />
      <View style={s.block}>
        <Label>{team ? 'Cuenta de equipo' : pass ? 'Pago de prueba' : 'Cuenta personal'}</Label>
        <Text weight={700} style={s.heading}>
          {fixed ? 'Tu puesto fijo' : 'Sector flexible'}
        </Text>
        <Text>
          {fixed
            ? 'Tu puesto está en ' + registration.name + '. Podés reservar salas en las otras sedes.'
            : 'Reservás un lugar en el sector. Elegís el escritorio al llegar.'}
        </Text>
        {!pass && !fixed && !team && siteId !== profile.siteId && (
          <Text>Te registraste en {registration.name}. Tu plan permite rotar entre sedes.</Text>
        )}
        {wrongSite && (
          <Button
            label={'Elegir ' + registration.name}
            variant="outline"
            onPress={() => {
              setSite(profile.siteId)
              op.clear()
            }}
          />
        )}
        {!!team && <Text>Disponibles · {quantity(balance.passes, 'pase')}</Text>}
        {!team && !pass && balance.days !== null && (
          <Text>Disponibles · {quantity(balance.days, 'día')}</Text>
        )}
        <Text style={s.small}>Recepción · {site.hours}</Text>
      </View>
      <Offline />
      {existing ? (
        <View style={s.panel}>
          <Note>
            Ya tenés escritorio en {siteFor(state, existing.siteId).name} ese día. Revisá esa reserva antes
            de elegir otro lugar.
          </Note>
          <Button label="Ver reserva vigente" onPress={() => go('detail', { id: existing.id })} />
        </View>
      ) : (
        <>
          {op.error && <Note error>{op.error}</Note>}
          <Button
            label={op.busy ? 'Consultando…' : 'Revisar reserva'}
            testID="desk.quote"
            disabled={!online || wrongSite || !allowed(day) || op.busy}
            onPress={submit}
          />
        </>
      )}
      {!profile.plan && <Button label="Pedir día de prueba" variant="text" onPress={() => go('trial')} />}
    </View>
  )
}
