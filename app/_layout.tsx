import {requireOptionalNativeModule} from 'expo'
import {LanguageProvider} from '../src/language'
import {Stack} from 'expo-router'
import {useFonts} from 'expo-font'
import {StatusBar} from 'expo-status-bar'
import {useEffect,useState} from 'react'
import {AccessibilityInfo,ActivityIndicator} from 'react-native'
import {SafeAreaProvider} from 'react-native-safe-area-context'
import {Provider} from '../src/demo'

export default function Layout(){
  const [loaded,error]=useFonts({
    Space400:require('@expo-google-fonts/space-grotesk/400Regular/SpaceGrotesk_400Regular.ttf'),
    Space500:require('@expo-google-fonts/space-grotesk/500Medium/SpaceGrotesk_500Medium.ttf'),
    Space600:require('@expo-google-fonts/space-grotesk/600SemiBold/SpaceGrotesk_600SemiBold.ttf'),
    Space700:require('@expo-google-fonts/space-grotesk/700Bold/SpaceGrotesk_700Bold.ttf')
  })
  const [reduce,setReduce]=useState(true)
  useEffect(()=>{
    if (__DEV__) requireOptionalNativeModule<{setToolsButtonVisible:(value:boolean)=>void}>('ExpoDevMenu')?.setToolsButtonVisible?.(false)
    AccessibilityInfo.isReduceMotionEnabled().then(setReduce)
    const sub=AccessibilityInfo.addEventListener('reduceMotionChanged',setReduce)
    return ()=>sub.remove()
  },[])
  if(error)throw error
  if(!loaded)return <ActivityIndicator color="black"/>
  return <SafeAreaProvider><StatusBar style="dark"/><LanguageProvider><Provider>
    <Stack screenOptions={{headerShown:false,contentStyle:{backgroundColor:'white'},animation:reduce?'none':'default',gestureEnabled:true}}>
      <Stack.Screen name="index"/>
      <Stack.Screen name="[page]" />
    </Stack>
  </Provider></LanguageProvider></SafeAreaProvider>
}
