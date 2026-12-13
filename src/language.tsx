import React,{createContext,useContext,useEffect,useState} from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {english} from './i18n'

const Language=createContext({en:false,toggle:()=>{}})
const key='huerta.language'
export function LanguageProvider({children}:{children:React.ReactNode}){
  const [en,set]=useState(false)
  useEffect(()=>{AsyncStorage.getItem(key).then(v=>set(v==='en')).catch(()=>{})},[])
  return <Language.Provider value={{en,toggle:()=>{
    void AsyncStorage.setItem(key,en?'es':'en').catch(()=>{})
    set(!en)
  }}}>{children}</Language.Provider>
}
export const useLanguage=()=>useContext(Language)
export function translate(value:React.ReactNode){
  if(typeof value==='string')return english(value)
  if(Array.isArray(value)&&value.every(v=>['string','number'].includes(typeof v))){
    const label=value.join('')
    const translated=english(label)
    return translated!==label?translated:value.map(v=>typeof v==='string'?english(v):v)
  }
  return value
}
