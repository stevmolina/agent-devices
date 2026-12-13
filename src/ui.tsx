import React, {useState} from 'react'
import {Text as NativeText, Pressable, StyleSheet, type TextProps} from 'react-native'

import {translate,useLanguage} from './language'
export const ink='#000000', lime='#B9FF5E', paper='#FFFFFF', mist='#F8F8F8', red='#D40C1A'
export function Text({weight=400,style,...props}:TextProps & {weight?:400|500|600|700}){
  const {en}=useLanguage()
  return <NativeText {...props} style={[{fontFamily:'Space'+weight,fontSize:16,lineHeight:23,color:ink,fontVariant:['tabular-nums']},style]}>{en?translate(props.children):props.children}</NativeText>
}
export function Label({children}:{children:React.ReactNode}){
  return <Text weight={600} style={{fontSize:12,lineHeight:18,letterSpacing:1.05,textTransform:'uppercase'}}>{children}</Text>
}
export function Title({children}:{children:React.ReactNode}){
  return <Text weight={700} accessibilityRole="header" style={{fontSize:38,lineHeight:42,letterSpacing:-1.1}}>{children}</Text>
}
export type ButtonProps = {label:string,onPress:()=>void,testID?:string,variant?:'primary'|'outline'|'text'|'black',disabled?:boolean}
export function Button({label,onPress,testID,variant='primary',disabled=false}:ButtonProps){
  const [focus,setFocus]=useState(false)
  const {en}=useLanguage()
  const dark=variant==='black'
  return <Pressable testID={testID} onFocus={()=>setFocus(true)} onBlur={()=>setFocus(false)}
    accessibilityRole="button" accessibilityLabel={en?String(translate(label)):label} accessibilityState={{disabled}} disabled={disabled}
    onPress={onPress} style={({pressed})=>[styles.button,{
      backgroundColor:disabled?'#eee':pressed?'#d8ffac':dark?ink:variant==='primary'?lime:'transparent',
      borderColor:variant==='outline'?ink:'transparent',paddingHorizontal:variant==='text'?2:16,
      outlineWidth:focus?2:0,outlineOffset:2,outlineColor:ink}]}>
    {({pressed})=><Text weight={700} style={{textAlign:'center',color:disabled?'#585858':dark&&!pressed?paper:ink,
      textDecorationLine:variant==='text'?'underline':'none'}}>{label}</Text>}
  </Pressable>
}
const styles=StyleSheet.create({button:{minHeight:50,borderWidth:1,justifyContent:'center',alignItems:'center',paddingVertical:12}})
