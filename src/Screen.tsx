import React,{useState} from 'react'
import {KeyboardAvoidingView,Platform,ScrollView,View,useWindowDimensions,Pressable} from 'react-native'
import {SafeAreaView} from 'react-native-safe-area-context'
import {ArrowLeft,Check} from 'lucide-react-native'
import {profiles,useDemo} from './demo'
import {Button,Label,Text,Title,lime} from './ui'
import type {ProfileId} from '../shared/contract'
import Home from './Home'
import Booking from './Booking'
import Navigation from './Navigation'
import Community from './Community'
import Reception from './community/Reception'
import Account from './Account'

function Controls(){
  const {state,act,online,change,home,setDate,go}=useDemo()
  const [note,setNote]=useState('')
  const [working,setWorking]=useState(false)
  async function command(reset:boolean){
    setWorking(true)
    try{
      await act(reset?{type:'reset'}:{type:'advance',minutes:11})
      if(reset){
        setDate('2026-12-15')
        if(state.profile.id!=='malena')await change('malena')
        else home()
      }else setNote('Avanzaste el reloj 11 minutos.')
    }catch(e){setNote((e as Error).message)}finally{setWorking(false)}
  }
  return <View style={{gap:18}}>
    <Title>Probar la demo</Title>
    <Text>Usá dos dispositivos o ventanas. Elegí una persona distinta en cada uno y confirmá la misma sala a la vez.</Text>
    <Label>Perfiles de prueba</Label>
    <View>{(Object.keys(profiles) as ProfileId[]).map(id=>{
      const selected=id===state.profile.id
      return <Pressable key={id} testID={'demo.'+id} accessibilityRole="radio" accessibilityState={{checked:selected}}
        onPress={()=>selected?home():change(id)}
        style={({pressed})=>({borderTopWidth:1,flexDirection:'row',padding:14,gap:8,backgroundColor:selected?lime:pressed?'#eee':'white'})}>
        <Text weight={600} style={{flex:1}}>{profiles[id]}</Text>{selected&&<Check size={20} color="black"/>}
      </Pressable>
    })}</View>
    {state.profile.role==='staff'&&<Button label="Ir a recepción" onPress={()=>go('reception')}/>}
    <Label>Reloj compartido · Buenos Aires</Label>
    <Text>{state.today.split('-').reverse().join('/')} · {state.time} h</Text>
    <Button label="Avanzar 11 minutos" testID="demo.advance" variant="outline" disabled={working||!online} onPress={()=>command(false)}/>
    <Text>El reinicio borra los cambios de prueba en todos los dispositivos y vuelve al martes 15 con Malena.</Text>
    <Button label="Restablecer demo" testID="demo.reset" variant="black" disabled={working||!online} onPress={()=>command(true)}/>
    {note&&<Text accessibilityRole="alert">{note}</Text>}
  </View>
}
function Page(){
  const {route,state,params,go}=useDemo()
  if(route==='demo')return <Controls/>
  if(state.profile.role==='staff'&&route==='today')return <Reception/>
  if(route==='today')return <Home/>
  if(route==='detail'&&!state.bookings.some(b=>b.id===params.id&&b.profileId===state.profile.id))
    return <><Title>Reserva no disponible</Title><Text>Verificá el perfil o volvé a tu agenda.</Text><Button label="Ir a Hoy" onPress={()=>go('today')}/></>
  if(['rooms','desk','detail','confirm'].includes(route))return <Booking/>
  if(['community','event','card','reception'].includes(route))return <Community/>
  return <Account/>
}
export default function Screen(){
  const {route,online,at,back,refresh,state}=useDemo()
  const {width}=useWindowDimensions()
  const root=['today','community','account'].includes(route)
  const full=route==='today'&&state.profile.role!=='staff'
  const padding=width<=340?16:width<720?20:40
  const body=<KeyboardAvoidingView style={{flex:1,minWidth:0}} behavior={Platform.OS==='ios'?'padding':undefined}>
    {!online&&<View style={{paddingHorizontal:padding,backgroundColor:'#fff1cc'}}>
      <Text accessibilityRole="alert">Sin conexión · Agenda guardada {new Date(at).toLocaleString('es-AR')}</Text>
      <Button variant="text" label="Volver a intentar" onPress={refresh}/>
    </View>}
    {!root&&<View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12,paddingHorizontal:padding,minHeight:56,borderBottomWidth:1}}>
      <Pressable testID="nav.back" accessibilityRole="button" accessibilityLabel="Volver" onPress={back} style={{minHeight:48,flexDirection:'row',gap:6,alignItems:'center'}}><ArrowLeft size={20} color="#000"/><Text weight={600}>Volver</Text></Pressable>
      <Text style={{flexShrink:1,fontSize:12,lineHeight:16,textAlign:'right'}}>Demo independiente · Datos ficticios</Text>
    </View>}
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{alignItems:'center',flexGrow:1}}>
      <View style={{width:'100%',maxWidth:full?1240:840,padding:full?0:padding,paddingBottom:full?0:56,gap:full?0:18}}>
        <Page/>
      </View>
    </ScrollView>
  </KeyboardAvoidingView>
  return <SafeAreaView style={{flex:1,backgroundColor:'white'}}>{root?<Navigation>{body}</Navigation>:body}</SafeAreaView>
}
