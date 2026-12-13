// Huerta Demo v1. GET /state -> State. POST /action -> Result<typeof action>.
// All requests require X-Profile. Every action requires a fresh Idempotency-Key
// (reuse it ONLY to retry the same payload). GET /operations/:key replays the
// actor's direct response including its status. Errors are {code,message}.
// Refresh state after mutations. Dates YYYY-MM-DD, start/end HH:mm in Buenos
// Aires, durations in minutes, *At timestamps UTC ISO, money ARS centavos.
export type ProfileId = 'malena'|'tomas'|'lv'|'desk'|'visita'|'recepcion'|'flex'
export type SiteId = 'humboldt'|'dorrego'|'retiro'
export type PlanId = 'LV'|'4D'|'8D'|'12D'|'Flex'|'Desk'
export type Account = 'personal'|'team'
export interface Profile {
  id: ProfileId; name: string; plan: PlanId|null; siteId: SiteId
  role: 'member'|'visitor'|'staff'; access24: boolean
  visible: boolean; project: string; profession: string; topic: string
  account: Account; teamRole: 'admin'|'member'|null
}
export interface Site {
  id: SiteId; name: string; number: string; address: string; hours: string
  access24: boolean; desks: number
}
export interface Plan {id: PlanId; days: number|null; credits: number; price: number}
export interface Room {
  id: string; siteId: SiteId; name: string; capacity: number
  screen: boolean; video: boolean|null; credits: number // per hour
  layout: string; accessibility: string
}
export interface Cost { credits: number; days: number; passes: number; money: number }
export interface Balance { credits: number; days: number|null; passes: number }
export interface Slot {
  siteId: SiteId; date: string; start: string; duration: number; people: number
  screen?: boolean; video?: boolean
}
export interface Selection extends Slot {
  kind: 'room'|'desk'|'pass'; roomId?: string // patio, taller etc. Omit for desks/day passes.
}
export interface Quote extends Selection {
  id: string; account: Account; cost: Cost; after: Balance; refund: Cost
  expiresAt: string; policy: string; bookingId?: string; version?: number
}
export interface Booking extends Selection {
  id: string; profileId: ProfileId; name: string; account: Account
  status: 'confirmed'|'cancelled'; version: number; cost: Cost; refund: Cost
  end: string; checkedInAt: string|null; guests: string[]; orderId?: string
}
export interface Movement extends Cost {
  id: string; createdAt: string; label: string; bookingId?: string; account: Account
}
export interface Block { id: string; roomId: string; date: string; start: string; duration: number; reason: string }
export interface RSVP {
  eventId: string; profileId: ProfileId; name: string
  status: 'confirmed'|'waiting'|'offered'|'expired'|'cancelled'
  expiresAt: string|null; position: number|null
}
export interface CommunityEvent {
  id: string; siteId: SiteId; title: string; date: string; start: string; end: string
  host: string; accessibility: string; conditions: string
  capacity: number; available: number; waiting: number; mine: RSVP|null
  attendees?: RSVP[] // reception only
}
export type RequestKind = 'trial'|'event'|'changePlan'|'cancelPlan'|'delete'|'report'|'support'
export interface Ticket {
  id: string; profileId: ProfileId; name: string; kind: RequestKind; siteId: SiteId
  date: string; details: string; status: 'pending'|'approved'|'rejected'; bookingId?: string
}
export type Payment = 'approved'|'pending'|'rejected'|'refunded'|'refund_pending'
export interface Order { id: string; quoteId: string; amount: number; status: Payment; bookingId?: string; incident?: string }
export interface Person {id: ProfileId; name: string; project: string; profession: string; topic: string; date: string; siteId: SiteId}
export interface Team {name: string; passes: number; expires: string; members: {id: ProfileId; name: string; passes: number}[]}
export interface State {
  now: string; today: string; time: string; cycleEnd: string; profile: Profile
  balance: Balance; plans: Plan[]; sites: Site[]; rooms: Room[]
  bookings: Booking[] // all own (incl history) or reception's site
  ledger: Movement[]; blocks: Block[]; events: CommunityEvent[] // asado
  requests: Ticket[]; orders: Order[]; people: Person[]; team: Team|null
  audit: {createdAt: string; label: string}[] // reception only
  benefits: {siteId: SiteId; name: string; details: string; expires: string}[]
  busy: {siteId: SiteId; roomId?: string; date: string; start: string; duration: number}[] // anonymous active slots
}
export interface ApiError {code: string; message: string}
export type Action =
  | ({type:'availability'; bookingId?: string} & Slot) // Room[], best fit first
  | ({type:'quote'; bookingId?: string; version?: number} & Selection) // Quote. For changes include both. Desk/pass use 08:00, 720, 1 (server normalizes).
  | {type:'confirm'; quoteId: string} // Booking, including changes
  | {type:'simulateTaken'; quoteId: string} // {ok:true}, Tomás takes Malena's slot
  | {type:'cancel'|'refund'; bookingId: string; version: number} // cancel -> Booking, refund -> Cost preview
  | {type:'join'|'leave'|'accept'; eventId: string} // RSVP, join auto-waitlists. Offer lasts 10 min.
  | {type:'request'; kind: RequestKind; siteId: SiteId; date: string; details: string} // Ticket
  | {type:'approve'|'reject'; requestId: string} // Ticket, reception at Humboldt
  | {type:'block'; roomId: string; date: string; start: string; duration: number; reason: string; cancelIds?: string[]} // Block. Require exact affected IDs to cancel with refunds.
  | {type:'unblock'; blockId: string} // {ok:true}
  | {type:'adjust'; profileId: ProfileId; credits: number; reason: string} // {ok:true}
  | {type:'capacity'; eventId: string; capacity: number} // {ok:true}
  | {type:'guest'; bookingId: string; name: string} // Booking
  | {type:'qr'; bookingId: string} // {token,expiresAt} single-use check-in code, no door access
  | {type:'checkin'; token: string} // Booking (reception)
  | {type:'profile'; visible?: boolean; name?: string; project?: string; profession?: string; topic?: string} // Profile
  | {type:'hide'; profileId: ProfileId} // {ok:true}, block directory listing mutually
  | {type:'account'; account: Account} // Profile. Malena admin, Tomás member.
  | {type:'assign'; profileId: ProfileId; passes: number} // Team, set remaining allocation
  | {type:'pay'; quoteId: string; status: 'approved'|'pending'|'rejected'} // Order for pass/visitor room
  | {type:'payment'; orderId: string; status: 'approved'|'rejected'|'refunded'} // Order simulated provider callback
  | {type:'advance'; minutes: number} // {ok:true}, demo clock
  | {type:'reset'} // {ok:true}, fresh scenario for all clients
export type Result<A extends Action> = A['type'] extends 'availability' ? Room[]
  : A['type'] extends 'quote' ? Quote : A['type'] extends 'refund' ? Cost
  : A['type'] extends 'confirm'|'cancel'|'guest'|'checkin' ? Booking
  : A['type'] extends 'join'|'leave'|'accept' ? RSVP
  : A['type'] extends 'request'|'approve'|'reject' ? Ticket
  : A['type'] extends 'block' ? Block : A['type'] extends 'assign' ? Team
  : A['type'] extends 'account'|'profile' ? Profile
  : A['type'] extends 'qr' ? {token: string; expiresAt: string}
  : A['type'] extends 'payment'|'pay' ? Order : {ok:true}
