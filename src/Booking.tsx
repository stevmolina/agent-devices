import React from 'react'
import type { Booking as Reservation } from '../shared/contract'
import { useDemo } from './demo'
import { Button, Text, Title } from './ui'
import { Desk } from './booking/Desk'
import { Detail } from './booking/Detail'
import { Rooms } from './booking/Rooms'
import { Confirmation } from './booking/Summary'
import { useQuotes } from './booking/quotes'

export default function Booking() {
  const { route, params, state, home, back } = useDemo()
  const { current } = useQuotes()
  const own = (id: string): Reservation | undefined =>
    state.bookings.find((b) => b.id === id && b.profileId === state.profile.id)
  if (route === 'confirm') {
    if (current) return <Confirmation key={current.id} quote={current} />
    return (
      <>
        <Title>Volvé a revisar tu selección</Title>
        <Text>Necesitamos consultar el costo de nuevo.</Text>
        <Button label="Volver" onPress={back} />
      </>
    )
  }
  if (route === 'detail') {
    const item = own(params.id)
    if (item) return <Detail key={item.id} item={item} />
  }
  const original = own(params.bookingId)
  if (!params.bookingId || original?.status === 'confirmed') {
    if (route === 'rooms') return <Rooms original={original} />
    if (route === 'desk') return <Desk original={original} />
  }
  return (
    <>
      <Title>Reserva no disponible</Title>
      <Button label="Volver a Hoy" onPress={home} />
    </>
  )
}
