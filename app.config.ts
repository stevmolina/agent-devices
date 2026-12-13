import type { ExpoConfig } from 'expo/config'
const channel = process.env.HUERTA_CHANNEL || 'development'
if (!['development', 'preview'].includes(channel)) {
  throw new Error('Construcción bloqueada. Este cliente solo admite datos de demostración.')
}
const id = 'dev.stevmolina.huertademo' + (channel === 'preview' ? '.preview' : '')
const config: ExpoConfig = {
  name: 'Huerta Demo', slug: 'huerta-demo', scheme: 'huertademo', version: '1.0.0',
  icon: './assets/icon.png', userInterfaceStyle: 'light', orientation: 'default',
  ios: {bundleIdentifier:id, supportsTablet:true, infoPlist: {
    NSLocalNetworkUsageDescription:'Conecta esta demo con tu servidor local de reservas ficticias.',
    NSAppTransportSecurity:{NSAllowsLocalNetworking:true},
  }},
  android:{package:id, adaptiveIcon:{foregroundImage:'./assets/icon.png',backgroundColor:'#B9FF5E'},
    blockedPermissions:['android.permission.RECORD_AUDIO','android.permission.ACCESS_FINE_LOCATION','android.permission.ACCESS_COARSE_LOCATION']},
  web:{bundler:'metro',output:'single',favicon:'./assets/icon.png'},
  plugins:['expo-router','expo-font','expo-secure-store','expo-notifications',
    ['expo-calendar',{calendarPermission:'Guardá tus reservas de prueba en el calendario.', remindersPermission:false}],
    ['expo-build-properties',{android:{usesCleartextTraffic:true}}],
    ['expo-splash-screen',{backgroundColor:'#B9FF5E',image:'./assets/icon.png',imageWidth:140}],
    ...(channel==='development'?['expo-dev-client']:[])],
  experiments:{typedRoutes:true},
  extra:{channel,liveActivity:false}
}
export default config
