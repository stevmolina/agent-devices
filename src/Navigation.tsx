import React from 'react'
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native'
import {
  ArrowRight,
  CalendarDays,
  CalendarPlus,
  ContactRound,
  IdCard,
  UserRound,
  UsersRound,
} from 'lucide-react-native'
import { useDemo } from './demo'
import { Text } from './ui'

const tabs = [
  { route: 'today', label: 'Hoy', icon: CalendarDays },
  { route: 'rooms', label: 'Reservar', icon: CalendarPlus },
  { route: 'community', label: 'Comunidad', icon: UsersRound },
  { route: 'account', label: 'Cuenta', icon: UserRound },
]

export function sidebarWidth(width: number, height: number, scale: number) {
  if (width < 960 || width < height || scale > 1.5) return 0
  return Math.round(Math.min(240, Math.max(184 * scale, width * 0.165)))
}

export default function Navigation({ children }: { children: React.ReactNode }) {
  const { go, route, state, setDate } = useDemo()
  const { width, height, fontScale } = useWindowDimensions()
  const rail = sidebarWidth(width, height, fontScale)
  const wide = rail > 0
  const large = width / fontScale < 300
  const staff = state.profile.role === 'staff'
  const demo = (
    <Pressable
      testID="nav.demo"
      accessibilityRole="button"
      accessibilityLabel="Huerta. Demo independiente · Datos ficticios. Abrir controles de demo"
      onPress={() => go('demo')}
      style={({ pressed }) => [s.brand, pressed && s.pressed]}
    >
      <Text weight={700} style={[s.wordmark, wide && s.bigWordmark]}>
        HUERTA
      </Text>
      <Text weight={500} style={[s.notice, wide && s.railNotice]}>
        Demo independiente · Datos ficticios
      </Text>
    </Pressable>
  )

  const carnet = (
    <Pressable
      testID={staff ? 'nav.reception' : 'nav.card'}
      accessibilityRole="button"
      onPress={() => go(staff ? 'reception' : 'card')}
      style={({ pressed }) => [s.card, wide && s.railCard, pressed && s.pressed]}
    >
      {staff ? <ContactRound color="black" size={20} /> : <IdCard color="black" size={21} />}
      <Text weight={600} style={s.cardText}>
        {staff ? 'Recepción' : 'Mi carnet'}
      </Text>
      {wide && <ArrowRight size={18} color="black" />}
    </Pressable>
  )

  const links = !staff && (
    <View role="tablist" style={wide ? s.railLinks : [s.bar, large && s.wrap]}>
      {tabs.map(({ route: to, label, icon: Icon }) => {
        const selected = to === route || (to === 'rooms' && route === 'desk')
        return (
          <Pressable
            key={to}
            testID={`nav.${to}`}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => {
              if (to === 'today') setDate(state.today)
              if (!selected) go(to)
            }}
            style={({ pressed }) => [
              wide ? s.railLink : s.tab,
              large && s.largeTab,
              selected && s.selected,
              pressed && s.pressed,
            ]}
          >
            <Icon
              size={wide ? 22 : 21}
              color={selected ? 'black' : '#454545'}
              strokeWidth={selected ? 2.4 : 1.8}
            />
            <Text
              weight={selected ? 700 : 500}
              style={[
                {
                  fontSize: wide ? 16 : width < 365 ? 11 : 12,
                  lineHeight: wide ? 22 : 16,
                  color: selected ? 'black' : '#454545',
                },
                large && s.cardText,
              ]}
            >
              {label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )

  if (wide) {
    return (
      <View style={s.shell}>
        <ScrollView style={[s.rail, { width: rail }]} contentContainerStyle={s.railInner}>
          <View style={s.brandWrap}>{demo}</View>
          {links}
          <View style={s.railBottom}>
            <Text style={s.profile} weight={600}>
              {state.profile.name}
            </Text>
            {carnet}
          </View>
        </ScrollView>
        <View style={s.content}>{children}</View>
      </View>
    )
  }
  return (
    <View style={s.content}>
      <View style={[s.header, width < 360 && s.narrowHeader, large && s.wrap]}>
        {demo}
        {carnet}
      </View>
      <View style={s.content}>{children}</View>
      {links}
    </View>
  )
}

const s = StyleSheet.create({
  shell: { flex: 1, flexDirection: 'row', backgroundColor: 'white' },
  content: { flex: 1, minWidth: 0, minHeight: 0, backgroundColor: 'white' },
  rail: { flexGrow: 0, flexShrink: 0, borderRightWidth: 1, borderColor: 'black' },
  railInner: { flexGrow: 1, paddingVertical: 32 },
  brandWrap: { paddingHorizontal: 20, marginBottom: 52 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderColor: '#111',
    columnGap: 8,
  },
  narrowHeader: { paddingHorizontal: 16 },
  brand: { minHeight: 48, justifyContent: 'center', flexShrink: 1, alignItems: 'flex-start' },
  wordmark: { fontSize: 25, lineHeight: 27, letterSpacing: -1.55 },
  bigWordmark: { fontSize: 32, lineHeight: 36, letterSpacing: -2 },
  notice: { fontSize: 11, lineHeight: 15, color: '#474747' },
  railNotice: { fontSize: 12, lineHeight: 17, marginTop: 6 },
  railLinks: { gap: 4 },
  railLink: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, minHeight: 56 },
  railBottom: { marginTop: 'auto', paddingHorizontal: 18, paddingTop: 40, gap: 12 },
  profile: { fontSize: 16, lineHeight: 22 },
  bar: { borderTopWidth: 1, flexDirection: 'row', alignItems: 'stretch' },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    minHeight: 64,
    gap: 4,
  },
  wrap: { flexWrap: 'wrap' },
  largeTab: { flexBasis: '50%', flexDirection: 'row', minHeight: 48, paddingHorizontal: 5 },
  selected: { backgroundColor: '#B9FF5E' },
  pressed: { backgroundColor: '#E6E6E6' },
  card: { minHeight: 48, gap: 7, alignItems: 'center', flexDirection: 'row', flexShrink: 0 },
  railCard: { borderWidth: 1, paddingHorizontal: 10, justifyContent: 'space-between', flexShrink: 1 },
  cardText: { fontSize: 14, flexShrink: 1 },
})
