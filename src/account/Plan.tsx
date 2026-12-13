import React, { useState } from 'react'
import { View } from 'react-native'
import type { Movement, Plan, Payment, Team } from '../../shared/contract'
import { useDemo } from '../demo'
import { Button, Label, Text, Title } from '../ui'
import { count, day, Field, large, line, money, Row, section, useOperation } from './common'

function amounts(m: Movement) {
  const sign = (n: number) => (n > 0 ? '+' : '−')
  return (
    [
      m.days && sign(m.days) + count(Math.abs(m.days), 'día'),
      m.credits && sign(m.credits) + count(Math.abs(m.credits), 'crédito'),
      m.passes && sign(m.passes) + count(Math.abs(m.passes), 'pase'),
      m.money && sign(m.money) + money(Math.abs(m.money)),
    ]
      .filter(Boolean)
      .join(' · ') || 'Sin cambio de saldo'
  )
}

function History({ team = false }: { team?: boolean }) {
  const { state, go, online } = useDemo()
  const [open, setOpen] = useState('')
  const ledger = state.ledger
    .filter((m) => m.account === (team ? 'team' : 'personal'))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return (
    <View style={section}>
      <Label>{team ? 'Movimientos de equipo' : 'Movimientos personales'}</Label>
      {!ledger.length && (
        <Text>{online ? 'Todavía no hay movimientos.' : 'Conectate para ver los movimientos.'}</Text>
      )}
      {ledger.map((m, i) => {
        const when = new Date(m.createdAt).toLocaleString('es-AR', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'America/Argentina/Buenos_Aires',
        })
        const id = m.bookingId
        const booking = state.bookings.find((b) => b.id === id)
        const own = booking?.profileId === state.profile.id
        const source =
          booking && own
            ? [
                state.sites.find((v) => v.id === booking.siteId)?.name,
                state.rooms.find((r) => r.id === booking.roomId)?.name ??
                  (booking.kind === 'pass' ? 'Pase diario' : 'Escritorio'),
                booking.status === 'cancelled' ? 'Cancelada' : 'Ver reserva',
              ].join(' · ')
            : 'Ver movimiento'
        return (
          <View key={m.id}>
            <Row
              testID={'plan.movement.' + i}
              title={amounts(m)}
              note={when + '\n' + m.label + '\n' + source}
              onPress={() => (own && id ? go('detail', { id }) : setOpen(m.id === open ? '' : m.id))}
            />
            {open === m.id && (
              <View style={{ backgroundColor: '#F8F8F8', padding: 16, gap: 8 }}>
                <Text weight={600}>
                  {team ? 'Equipo' : 'Cuenta personal'} · {amounts(m)}
                </Text>
                <Text>Referencia {m.id}</Text>
                {id && <Text>Reserva {id}</Text>}
                <Button
                  label="Consultar movimiento"
                  variant="outline"
                  onPress={() => go('support', { details: 'Movimiento ' + m.id })}
                />
              </View>
            )}
          </View>
        )
      })}
    </View>
  )
}

export function rights(p: Plan) {
  return p.days !== null
    ? count(p.days, 'día') + ' por mes'
    : p.id === 'LV'
      ? 'Lunes y viernes'
      : p.id === 'Desk'
        ? 'Puesto fijo en tu sede'
        : 'Días habilitados sin puesto fijo'
}

export function MyPlan() {
  const { state: s, go } = useDemo()
  if (s.profile.account === 'team') return <MyTeam />
  const plan = s.plans.find((p) => p.id === s.profile.plan)
  const site = s.sites.find((v) => v.id === s.profile.siteId)
  return (
    <>
      <Title>Mi plan</Title>
      {plan ? (
        <View style={line}>
          <Label>{plan.id} · Cuenta personal</Label>
          {plan.days !== null && s.balance.days !== null && (
            <Text weight={700} style={large} testID="balance.days">
              {s.balance.days} de {plan.days} días
            </Text>
          )}
          <Text weight={700} style={large} testID="balance.credits">
            {s.balance.credits} de {plan.credits} créditos
          </Text>
          <Text>{rights(plan)} · Salas en las tres sedes</Text>
          <Text>Cierre del ciclo · {day(s.cycleEnd)}</Text>
          <Text>
            Sede de registro · {site?.name}
            {'\n'}
            {site?.address}
          </Text>
        </View>
      ) : (
        <Text>No tenés una membresía activa.</Text>
      )}
      {s.team && (
        <Row
          title={count(s.team.members.find((m) => m.id === s.profile.id)?.passes ?? 0, 'pase') + ' de equipo'}
          note={s.team.name}
          onPress={() => go('team')}
        />
      )}
      <History />
      <Row title="Pagos y reintegros" onPress={() => go('orders')} />
      <Label>Planes · Ejemplo</Label>
      {s.plans.map((p) => (
        <View key={p.id} style={line}>
          <Text weight={700}>
            {p.id} · {money(p.price)} + IVA por mes
          </Text>
          <Text>
            {rights(p)} · {count(p.credits, 'crédito')}
          </Text>
          {p.id !== plan?.id && (
            <Button
              variant="outline"
              label={plan ? 'Pedir cambio a ' + p.id : 'Consultar por ' + p.id}
              onPress={() =>
                go('support', { kind: plan ? 'changePlan' : 'support', details: 'Plan ' + p.id })
              }
            />
          )}
        </View>
      ))}
      {plan && (
        <Button
          variant="text"
          label="Solicitar baja del plan"
          onPress={() => go('support', { kind: 'cancelPlan' })}
        />
      )}
    </>
  )
}

function Allocation({ member }: { member: Team['members'][number] }) {
  const [value, set] = useState(String(member.passes))
  const op = useOperation()
  return (
    <View style={line}>
      <Field label={member.name + ' · Pases restantes'} numeric value={value} set={set} max={4} />
      {op.notice}
      <Button
        variant="outline"
        label="Guardar asignación"
        disabled={op.disabled || !/^\d+$/.test(value) || Number(value) === member.passes}
        onPress={() =>
          op.run({ type: 'assign', profileId: member.id, passes: Number(value) }, 'Asignación guardada.')
        }
      />
    </View>
  )
}

export function MyTeam() {
  const {
    state: { profile, team, balance },
  } = useDemo()
  const op = useOperation()
  if (!team && profile.teamRole) return <Text>Conectate para consultar tu equipo.</Text>
  if (!team || !profile.teamRole) return <Text>No tenés un equipo asignado.</Text>
  return (
    <>
      <Title>{team.name}</Title>
      <Text>
        Tenés {count(team.members.find((m) => m.id === profile.id)?.passes ?? 0, 'pase')} para usar hasta el{' '}
        {day(team.expires)}.
      </Text>
      <Label>Cuenta para reservar</Label>
      <Text>Si cambiás de cuenta, volvé a cotizar antes de confirmar.</Text>
      <View>
        {(['personal', 'team'] as const).map((account) => (
          <Row
            key={account}
            title={account === 'personal' ? 'Personal' : team.name}
            selected={profile.account === account}
            disabled={op.disabled || profile.account === account}
            onPress={() => op.run({ type: 'account', account }, 'Cuenta actualizada.')}
          />
        ))}
      </View>
      {op.notice}
      {profile.teamRole === 'admin' && (
        <View style={section}>
          <Text>
            Cuando aumentás los pases de un integrante, se descuentan de los tuyos. Si los reducís, vuelven a
            tu saldo.
          </Text>
          <Label>Asignación · {count(team.passes, 'pase')} en el equipo</Label>
          {team.members
            .filter((m) => m.id !== profile.id)
            .map((m) => (
              <Allocation key={m.id + '-' + m.passes} member={m} />
            ))}
        </View>
      )}
      {profile.account === 'team' ? (
        <>
          <Text weight={700} style={large}>
            {count(balance.credits, 'crédito')} de equipo
          </Text>
          <History team />
        </>
      ) : (
        <Text>Elegí el equipo para ver sus créditos y tus movimientos.</Text>
      )}
    </>
  )
}

const statuses: Record<Payment, string> = {
  approved: 'Pago aprobado',
  pending: 'Pago pendiente',
  rejected: 'Pago rechazado',
  refunded: 'Reintegrado',
  refund_pending: 'Reintegro pendiente',
}
export function Orders() {
  const { state, go, refresh, online } = useDemo()
  const op = useOperation()
  const [failed, setFailed] = useState(false)
  return (
    <>
      <Title>Pagos</Title>
      <Text>Comprobantes de demo · Sin cobros reales ni validez fiscal.</Text>
      <Button
        label="Consultar estado"
        variant="outline"
        onPress={() => {
          setFailed(false)
          refresh().catch(() => setFailed(true))
        }}
      />
      {failed && <Text>No pudimos actualizar los pagos.</Text>}
      {!state.orders.length && (
        <Text>{online ? 'Todavía no hay pagos.' : 'Conectate para consultar tus pagos.'}</Text>
      )}
      {state.orders.map((o) => (
        <View key={o.id} style={line}>
          <Label>{statuses[o.status]}</Label>
          <Text weight={700} style={large}>
            {money(o.amount)}
          </Text>
          <Text>Orden {o.id}</Text>
          {!!o.incident && <Text>{o.incident}</Text>}
          {o.bookingId ? (
            <Row title="Ver reserva" onPress={() => go('detail', { id: o.bookingId! })} />
          ) : (
            <Text>Sin reserva asociada.</Text>
          )}
          {(['approved', 'rejected', 'refunded'] as const)
            .filter((status) =>
              o.status === 'pending'
                ? status !== 'refunded'
                : o.status === 'refund_pending' && status === 'refunded',
            )
            .map((status) => (
              <Button
                key={status}
                variant="outline"
                label={
                  'Simular ' + { approved: 'aprobación', rejected: 'rechazo', refunded: 'reintegro' }[status]
                }
                disabled={op.disabled}
                onPress={() => op.run({ type: 'payment', orderId: o.id, status }, 'Pago actualizado.')}
              />
            ))}
        </View>
      ))}
      {op.notice}
    </>
  )
}
