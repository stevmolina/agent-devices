import React,{createContext,useCallback,useContext,useEffect,useMemo,useRef,useState} from 'react'
import {AppState,Platform,View,ActivityIndicator,AccessibilityInfo} from 'react-native'
import {router,useLocalSearchParams,usePathname,type Href} from 'expo-router'
import type {ProfileId,State,Action,Result} from '../shared/contract'
import {readProfile,writeProfile,getState,submit,saveCache,loadCache,clearLocal,reconcile,DemoError,offline} from './api'
import {syncDevice,clearNotices} from './native'
import {Text,Title,Button,Label} from './ui'

const today='2026-12-15'
export const profiles={malena:'Malena Ríos · 8D',tomas:'Tomás · Socio',recepcion:'Recepción · Humboldt',visita:'Visita · Sin plan',lv:'Lunes y viernes',desk:'Desk · Puesto fijo',flex:'Flex · Días libres'}
type Session={
  state:State,online:boolean,at:number,date:string,setDate:(d:string)=>void,
  refresh:()=>Promise<void>,act:<A extends Action>(a:A)=>Promise<Result<A>>,
  change:(id:ProfileId)=>Promise<void>,logout:()=>void
}
const Demo=createContext<Session|null>(null)
const home=()=>{if(router.canDismiss())router.dismissAll();router.replace('/')}
const back=()=>router.canGoBack()?router.back():router.replace('/')
const go=(name:string,params:Record<string,string>={})=>{
  const href={pathname:name==='today'?'/':'/'+name,params} as Href
  if(['today','community','account'].includes(name))router.navigate(href)
  else router.push(href)
}
export function useDemo(){
  const session=useContext(Demo)!
  const {page,...params}=useLocalSearchParams<Record<string,string>>()
  return {...session,params,route:page||'today',go,back,home}
}
function useNotification(s?:State){
  const path=usePathname()
  const saved=useRef<{id:string,actor:string}|undefined>(undefined)
  useEffect(()=>{
    if(!s||Platform.OS==='web')return
    let dispose:(()=>void)|undefined,alive=true
    import('./notifications').then(n=>{
      if(!alive)return
      const open=(r:import('expo-notifications').NotificationResponse|null)=>{
        if(!r)return
        const data=r.notification.request.content.data
        n.clearLastNotificationResponse()
        if(data?.actor===s.profile.id&&typeof data.id==='string'){
          saved.current={actor:s.profile.id,id:data.id}
          if(s.bookings.some(b=>b.id===data.id&&b.status==='confirmed')){
            go('detail',{id:data.id})
            saved.current=undefined
          }
        }
      }
      const subscription=n.addNotificationResponseReceivedListener(open)
      dispose=()=>subscription.remove()
      open(n.getLastNotificationResponse())
    })
    return ()=>{alive=false;dispose?.()}
  },[s,path])
}
export function Provider({children}:{children:React.ReactNode}){
  const [actor,setActor]=useState<ProfileId|null>()
  const [state,setState]=useState<State>()
  const [online,setOnline]=useState(false)
  const [at,setAt]=useState(0)
  const [failed,setFailed]=useState(false)
  const [date,setDate]=useState(today)
  const active=useRef<ProfileId|null>(null)
  const counter=useRef(0)
  const mutating=useRef(false)
  const prev=useRef('')
  const mounted=useRef(true)
  useNotification(state)
  useEffect(()=>{
    mounted.current=true
    readProfile().catch(()=>null).then(id=>{
      const p=id==='out'?null:id&&Object.hasOwn(profiles,id)?id as ProfileId:'malena'
      active.current=p;setActor(p)
    })
    return ()=>{mounted.current=false}
  },[])
  const refresh=useCallback(async()=>{
    const id=active.current
    if(!id)return
    const request=++counter.current
    try{
      const s=await getState(id)
      if(!mounted.current||request!==counter.current||active.current!==id||s.profile.id!==id)return
      const next=JSON.stringify(s)
      if(next!==prev.current){
        prev.current=next
        setState(s)
        void saveCache(s).catch(()=>{})
        void syncDevice(s).catch(()=>AccessibilityInfo.announceForAccessibility('Revisá los avisos y el calendario en Ajustes.'))
      }
      setOnline(true);setFailed(false);setAt(Date.now())
    }catch{
      if(request===counter.current&&active.current===id){setOnline(false);setFailed(true)}
    }
  },[])
  useEffect(()=>{
    if(!actor)return
    let live=true
    loadCache(actor).then(c=>{
      if(live&&c&&!prev.current){setAt(c.at);setState(c.local)}
    }).catch(()=>{})
    void reconcile(actor).catch(()=>{}).finally(()=>{if(live)void refresh()})
    let timer:ReturnType<typeof setTimeout>
    const sync=async()=>{
      if(AppState.currentState!=='background'&&!mutating.current)await refresh()
      if(live)timer=setTimeout(sync,1350)
    }
    timer=setTimeout(sync,1500)
    const listener=AppState.addEventListener('change',v=>{if(v==='active')void refresh()})
    return ()=>{live=false;clearTimeout(timer);listener.remove()}
  },[actor,refresh])
  const change=useCallback(async(id:ProfileId|null)=>{
    if(mutating.current)return
    const old=active.current
    active.current=id;counter.current++;prev.current=''
    setState(undefined);setActor(id);setFailed(false);setOnline(false);setDate(today)
    if(old&&old!==id)await Promise.all([clearLocal(old),clearNotices(old)]).catch(()=>{})
    await writeProfile(id||'out')
  },[])
  const act=useCallback(async<A extends Action,>(a:A):Promise<Result<A>>=>{
    const id=active.current
    if(!id||!online)throw offline()
    const write=!['availability','quote','refund','qr'].includes(a.type)
    if(write&&mutating.current)throw new DemoError('BUSY','Ya estamos procesando tu pedido.')
    if(write)mutating.current=true
    try{
      const result=await submit(id,a)
      if(write)await refresh()
      return result
    }catch(e){
      if(e instanceof DemoError&&['OFFLINE','UNCERTAIN'].includes(e.code))setOnline(false)
      else if(write)await refresh()
      throw e
    }finally{if(write)mutating.current=false}
  },[online,refresh])
  const value=useMemo(()=>state?{state,online,at,date,setDate,refresh,act,change,logout:()=>void change(null)}:null,[state,online,at,date,refresh,act,change])
  if(!state)return <View style={{flex:1,backgroundColor:'white',justifyContent:'center',padding:28,gap:18}}>
    <Label>Huerta Demo</Label>
    {actor===null?<><Title>¡Hola!</Title><Button label="Ya soy miembro · Malena" onPress={()=>change('malena')}/><Button variant="outline" label="Quiero conocer Huerta" onPress={()=>change('visita')}/></>:failed?<><Title>Sin conexión</Title><Text>No pudimos abrir tu agenda. Verificá que el servidor de prueba esté encendido.</Text><Button label="Volver a intentar" onPress={refresh}/></>:<ActivityIndicator color="black" accessibilityLabel="Buscando tu agenda"/>}
    <Text>Demo independiente · Datos ficticios</Text>
  </View>
  return <Demo.Provider value={value}>{children}</Demo.Provider>
}
