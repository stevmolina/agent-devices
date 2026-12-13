import React, { useState } from 'react'
import { Platform, Pressable, View } from 'react-native'
import DateTimePicker from '@react-native-community/datetimepicker'
import { CalendarDays } from 'lucide-react-native'
import { useDemo } from '../demo'

// The native picker edits local calendar fields. Send those exact fields back
// as the Buenos Aires service date, even if the device is in another zone.
const date = (value: string) => new Date(value + 'T12:00:00')
export default function CalendarDate({ value, change }: { value: string; change: (d: string) => void }) {
  const { state } = useDemo()
  const [open, setOpen] = useState(false)
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={open ? 'Cerrar calendario' : 'Elegir día en el calendario'}
        style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
        onPress={() => setOpen(!open)}
      >
        <CalendarDays size={20} color="#000" />
      </Pressable>
      {open && (
        <DateTimePicker
          mode="date"
          value={date(value)}
          minimumDate={date(state.today)}
          maximumDate={date(state.cycleEnd)}
          display={Platform.OS === 'ios' ? 'inline' : 'default'}
          themeVariant="light"
          onDismiss={() => setOpen(false)}
          onValueChange={(_, d) => {
            setOpen(false)
            change(
              [
                d.getFullYear(),
                String(d.getMonth() + 1).padStart(2, '0'),
                String(d.getDate()).padStart(2, '0'),
              ].join('-'),
            )
          }}
        />
      )}
    </View>
  )
}
