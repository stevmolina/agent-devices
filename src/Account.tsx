import {useLanguage} from './language'
import React from 'react'
import { View } from 'react-native'
import type { State } from '../shared/contract'
import { useDemo } from './demo'
import { Button, Label, Text, Title } from './ui'
import { MyPlan, MyTeam, Orders } from './account/Plan'
import { Privacy, Requests, Support } from './account/Requests'
import { count, Directions, large, line, Row, section } from './account/common'

function summary({ profile, balance, team }: State) {
  if (profile.account === 'team')
    return [team?.name, count(balance.passes, 'pase'), count(balance.credits, 'crédito')]
      .filter(Boolean)
      .join(' · ')
  if (!profile.plan) return 'Conocé los planes'
  return [
    profile.plan,
    balance.days === null ? '' : count(balance.days, 'día'),
    count(balance.credits, 'crédito'),
  ]
    .filter(Boolean)
    .join(' · ')
}

function Overview() {
  const {en,toggle}=useLanguage()
  const { state, go, logout } = useDemo()
  const { profile, requests } = state
  const pending = requests.filter((t) => t.profileId === profile.id && t.status === 'pending').length
  return (
    <>
      <Label>[ Cuenta ]</Label>
      <Title>{profile.name}</Title>
      {profile.role === 'staff' ? (
        <Button label="Recepción" onPress={() => go('reception')} />
      ) : (
        <>
          {profile.plan ? (
            <Button testID="account.card" label="Mi carnet" onPress={() => go('card')} />
          ) : (
            <Button label="Pedir día de prueba" onPress={() => go('trial')} />
          )}
          <View style={{ marginTop: 8 }}>
            <Row testID="account.plan" title="Mi plan" note={summary(state)} onPress={() => go('plan')} />
            {profile.teamRole && (
              <Row
                title="Mi equipo"
                note={
                  profile.account === 'personal' ? 'Usás tu cuenta personal' : 'Usás la cuenta del equipo'
                }
                onPress={() => go('team')}
              />
            )}
            <Row title="Pagos y reintegros" onPress={() => go('orders')} />
            <Row
              title="Mis solicitudes"
              note={pending ? pending + ' en revisión' : undefined}
              onPress={() => go('requests')}
            />
            <Row title="Perfil y privacidad" onPress={() => go('privacy')} />
          </View>
        </>
      )}
      <View style={section}>
        <Label>[ Visitas ]</Label>
        <View>
          <Row title="Explorar sedes" note="Direcciones, horarios y acceso" onPress={() => go('venues')} />
          {profile.role !== 'staff' && (
            <>
              <Row title="Organizar un evento" onPress={() => go('support', { kind: 'event' })} />
              <Row title="Consultar a recepción" onPress={() => go('support')} />
            </>
          )}
        </View>
      </View>
      <View style={section}>
        <Button label={en?'Idioma · Español':'Language · English'} testID="account.language" variant="outline" onPress={toggle} />
        <Button label="Controles de demo" variant="outline" onPress={() => go('demo')} />
        <Button label="Cerrar sesión" variant="text" onPress={logout} />
      </View>
    </>
  )
}

function Venues() {
  const {
    state: { sites, profile },
    go,
  } = useDemo()
  return (
    <>
      <Title>Sedes</Title>
      <Text>Podés venir con tu mascota si la supervisás durante la visita.</Text>
      {sites.map((site) => (
        <View key={site.id} style={line}>
          <Label>
            [ {site.number} ] {profile.siteId === site.id ? '· Sede de registro' : ''}
          </Label>
          <Text weight={700} style={large}>
            {site.name}
          </Text>
          <Text>Recepción · {site.hours}</Text>
          <Text>
            {!site.access24
              ? 'Sin acceso las 24 horas.'
              : profile.access24
                ? 'Tenés acceso las 24 horas. Los invitados necesitan autorización aparte.'
                : 'Acceso las 24 horas solo para socios habilitados. Tu perfil no lo incluye.'}
          </Text>
          <Directions site={site} />
          {profile.role !== 'staff' && (
            <Button
              variant="outline"
              label={profile.plan ? 'Consultar por esta sede' : 'Pedir día de prueba'}
              onPress={() => go(profile.plan ? 'support' : 'trial', { siteId: site.id })}
            />
          )}
        </View>
      ))}
    </>
  )
}

const screens: Record<string, React.ComponentType> = {
  account: Overview,
  plan: MyPlan,
  venues: Venues,
  requests: Requests,
  team: MyTeam,
  privacy: Privacy,
  trial: Support,
  orders: Orders,
  support: Support,
}
export default function Account() {
  const { route, state, params } = useDemo()
  const Screen = screens[route] ?? Overview
  return (
    <View style={{ gap: 16, paddingBottom: 32 }}>
      <Screen key={[state.profile.id, route, params.kind].join('.')} />
    </View>
  )
}
