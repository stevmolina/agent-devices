import {Platform} from 'react-native'
import * as Crypto from 'expo-crypto'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import type {Action,ProfileId,Result,State} from '../shared/contract'

const api=process.env.EXPO_PUBLIC_API_URL || 'http://'+(Platform.OS==='android'?'10.0.2.2':'127.0.0.1')+':4179'
const web=Platform.OS==='web'
const session='huerta.profile'
export const readProfile=()=>web?Promise.resolve(sessionStorage.getItem(session)):SecureStore.getItemAsync(session).catch(()=>AsyncStorage.getItem(session))
export const writeProfile=(id:string)=>web?Promise.resolve(sessionStorage.setItem(session,id)):SecureStore.setItemAsync(session,id).catch(()=>AsyncStorage.setItem(session,id))
export class DemoError extends Error{
  constructor(public code:string,message:string){super(message)}
}
export const offline=()=>new DemoError('OFFLINE','No pudimos comprobar la disponibilidad. Tu selección sigue acá.')
async function request(profile:ProfileId,path:string,body?:Action,key?:string){
  const abort=new AbortController()
  const timeout=setTimeout(()=>abort.abort(),5500)
  try{
    const response=await fetch(api+path,{
      method:body?'POST':'GET', signal:abort.signal,
      headers:{'X-Profile':profile,...(key?{'Idempotency-Key':key,'Content-Type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined
    })
    const result=await response.json()
    if(!response.ok)throw new DemoError(result.code,result.message)
    return result
  }catch(error){
    if(error instanceof DemoError)throw error
    throw offline()
  }finally{clearTimeout(timeout)}
}
export const getState=(id:ProfileId):Promise<State>=>request(id,'/state')
const pending=(id:string)=>'huerta.op.'+id
const cache=(id:string)=>'huerta.agenda.'+id
export async function saveCache(s:State){
  if(s.profile.role!=='member')return
  const local:State={...s,people:[],requests:[],orders:[],ledger:[],team:null,events:[],audit:[],busy:[],blocks:[],
    bookings:s.bookings.filter(b=>b.status==='confirmed'&&b.date>=s.today).map(b=>({...b,guests:[]}))}
  await AsyncStorage.setItem(cache(s.profile.id),JSON.stringify({at:Date.now(),local}))
}
export async function loadCache(id:string){
  const value=await AsyncStorage.getItem(cache(id))
  if(value){
    const record=JSON.parse(value) as {at:number,local:State}
    if(Date.now()-record.at<12*3600000&&record.local.profile.id===id)return record
    await AsyncStorage.removeItem(cache(id))
  }
}
export const clearLocal=(id:string)=>AsyncStorage.multiRemove([cache(id),pending(id)])
export async function reconcile(id:ProfileId){
  const key=await AsyncStorage.getItem(pending(id))
  if(!key)return
  try{
    const result=await request(id,'/operations/'+key)
    await AsyncStorage.removeItem(pending(id))
    return result
  }catch(e){
    if(e instanceof DemoError&&e.code!=='OFFLINE')await AsyncStorage.removeItem(pending(id))
    throw e
  }
}
export async function submit<A extends Action>(profile:ProfileId,action:A):Promise<Result<A>>{
  const key=Crypto.randomUUID()
  const track=['confirm','cancel','pay','payment','join','leave','accept','checkin','request','block','adjust'].includes(action.type)
  if(track)await AsyncStorage.setItem(pending(profile),key)
  try{
    const result=await request(profile,'/action',action,key)
    if(track)await AsyncStorage.removeItem(pending(profile))
    return result
  }catch(e){
    if(track&&e instanceof DemoError&&e.code==='OFFLINE'){
      try{return await reconcile(profile)}
      catch{throw new DemoError('UNCERTAIN','Estamos verificando si se confirmó. Consultá tu agenda antes de volver a intentar.')}
    }
    if(track)await AsyncStorage.removeItem(pending(profile))
    throw e
  }
}
