import {Linking,Platform,Share} from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import type {Booking,State} from '../shared/contract'

const web=Platform.OS==='web'
let sites:State['sites']=[]
const location=(b:Booking)=>{
  const site=sites.find(s=>s.id===b.siteId)
  return site?site.name+' · '+site.address+', CABA':b.siteId+', Buenos Aires'
}
const meeting=(b:Booking)=>({
  title:'Huerta Demo · '+b.name,location:location(b),
  startDate:new Date(b.date+'T'+b.start+':00-03:00'),
  endDate:new Date(b.date+'T'+b.end+':00-03:00')
})
export async function share(b:Booking){
  const message=[location(b), b.date.split('-').reverse().join('/'),b.start+' a '+b.end+' h'].join('\n')
  if(web&&!navigator.share){await navigator.clipboard.writeText(message);return 'Indicaciones copiadas.'}
  if(web)await navigator.share({text:message})
  else await Share.share({message})
  return 'Solo se incluyen la sede, la dirección, el día y la hora.'
}
export async function directions(b:Booking){
  const q=encodeURIComponent(location(b))
  await Linking.openURL(Platform.OS==='ios'?'https://maps.apple.com/?q='+q:'https://www.google.com/maps/search/?api=1&query='+q)
  return 'Abrimos las indicaciones en Mapas.'
}
const key=(b:Booking)=>'huerta.'+b.profileId+'.'+b.id
type Link={event?:string,alarm?:string,version:number}
const read=async(b:Booking):Promise<Link>=>JSON.parse(await AsyncStorage.getItem(key(b))||'null')||{version:b.version}
const save=(b:Booking,link:Link)=>AsyncStorage.setItem(key(b),JSON.stringify({...link,version:b.version}))
export async function calendar(b:Booking){
  const data=meeting(b)
  if(web){
    const stamp=(d:Date)=>d.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'')
    const content=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Huerta Demo//ES','BEGIN:VEVENT','UID:'+b.id+'@huerta.invalid','SEQUENCE:'+b.version,'DTSTAMP:'+stamp(new Date()),'SUMMARY:'+data.title,'LOCATION:'+data.location.replaceAll(',','\\,'),'DTSTART:'+stamp(data.startDate),'DTEND:'+stamp(data.endDate),'END:VEVENT','END:VCALENDAR',''].join('\r\n')
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([content],{type:'text/calendar'}));a.download='huerta.ics';a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),1000)
    return 'Importá el archivo en tu calendario. Si cambia la reserva, actualizá la copia.'
  }
  const C=await import('expo-calendar')
  if(!(await C.requestCalendarPermissions()).granted)return 'Podés habilitar Calendario desde Ajustes. Tu reserva sigue confirmada.'
  const link=await read(b)
  if(link.event)await (await C.ExpoCalendarEvent.get(link.event)).update(data)
  else{
    const target=Platform.OS==='ios'?C.getDefaultCalendarSync():(await C.getCalendars(C.EntityTypes.EVENT)).find(c=>c.allowsModifications)
    if(!target)return 'No hay un calendario disponible para guardar la reserva.'
    link.event=(await target.createEvent(data)).id
    await save(b,link)
  }
  return 'Reserva guardada en el calendario. Abrí la app para sincronizar cambios.'
}
async function schedule(b:Booking,link:Link){
  const N=await import('./notifications')
  if(link.alarm)await N.cancelScheduledNotificationAsync(link.alarm)
  const date=new Date(meeting(b).startDate.getTime()-600000)
  if(date.getTime()<=Date.now())return undefined
  return N.scheduleNotificationAsync({content:{title:'Tu próxima sala',body:'Faltan 10 minutos para tu reserva de prueba.',data:{id:b.id,actor:b.profileId}},
    trigger:{type:N.SchedulableTriggerInputTypes.DATE,date,channelId:'reservas'}})
}
export async function remind(b:Booking){
  if(web)return 'Los avisos locales están disponibles en la app para iPhone y Android.'
  const N=await import('./notifications')
  if(Platform.OS==='android')await N.setNotificationChannelAsync('reservas',{name:'Reservas',importance:N.AndroidImportance.HIGH})
  if(!(await N.requestPermissionsAsync()).granted)return 'Activá las notificaciones desde Ajustes para recibir avisos.'
  const link=await read(b)
  link.alarm=await schedule(b,link)
  await save(b,link)
  return link.alarm?'Te avisamos 10 minutos antes, según el reloj de tu dispositivo.':'La fecha de prueba ya pasó en el reloj de tu dispositivo.'
}
export async function syncDevice(s:State){
  sites=s.sites
  if(web||s.profile.role!=='member')return
  const prefix='huerta.'+s.profile.id+'.'
  const keys=(await AsyncStorage.getAllKeys()).filter(k=>k.startsWith(prefix))
  for(const k of keys){
    const link=JSON.parse(await AsyncStorage.getItem(k)||'null') as Link|null
    if(!link)continue
    const b=s.bookings.find(b=>key(b)===k&&b.status==='confirmed')
    if(!b){
      if(link.alarm)await (await import('./notifications')).cancelScheduledNotificationAsync(link.alarm)
      if(link.event)await (await (await import('expo-calendar')).ExpoCalendarEvent.get(link.event)).delete()
      await AsyncStorage.removeItem(k)
    }else if(b.version!==link.version){
      if(link.alarm)link.alarm=await schedule(b,link)
      if(link.event)await (await (await import('expo-calendar')).ExpoCalendarEvent.get(link.event)).update(meeting(b))
      await save(b,link)
    }
  }
}
export async function clearNotices(actor:string){
  if(web)return
  const keys=(await AsyncStorage.getAllKeys()).filter(k=>k.startsWith('huerta.'+actor+'.'))
  await (await import('./notifications')).cancelAllScheduledNotificationsAsync()
  await AsyncStorage.multiRemove(keys)
}
