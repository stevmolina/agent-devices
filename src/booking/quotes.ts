import type { ProfileId, Quote, Selection } from '../../shared/contract'
import { useDemo } from '../demo'
import { changeFields } from './format'

// Keep cached summaries off URLs. Only the server can consume their opaque IDs.
const recent = new Map<string, { owner: ProfileId; quote: Quote }>()
export function useQuotes() {
  const { go, state, params, act } = useDemo()
  const cached = recent.get(params.quoteId)
  const current =
    cached?.owner === state.profile.id && cached.quote.account === state.profile.account
      ? cached.quote
      : undefined
  async function review(selection: Selection, original?: string) {
    const booking = state.bookings.find((b) => b.id === original)
    if (original && !booking) throw new Error('No encontramos tu reserva original.')
    const quote: Quote = await act({ type: 'quote', ...selection, ...changeFields(booking) })
    if (recent.size >= 20) recent.delete(Array.from(recent.keys())[0])
    recent.set(quote.id, { owner: state.profile.id, quote })
    go('confirm', { quoteId: quote.id })
  }
  return { current, review }
}
