import base from "./vite.config";
export default (env) => {
  const config = base(env);
  config.build.watch = null;
  config.plugins.unshift({
    name: "qa-environment",
    enforce: "pre",
    // The contract scrolls by screen fractions. Keep one list screen the same size across profiles.
    transformIndexHtml() {
      return [
        {
          tag: "style",
          children:
            "[data-slot=scroll-area-viewport]:has(> [data-sidebar=content]) {max-height:500px}",
        },
      ];
    },
    transform(code, id) {
      // Upstream leaves unsupported RPCs pending. The seeded messages contain no search hits.
      if (id.endsWith("/test/fakeEnvironment.ts"))
        return code.replace(
          "[ORCHESTRATION_V2_WS_METHODS.subscribeThread]:",
          "[ORCHESTRATION_V2_WS_METHODS.searchThreads]:()=>Effect.succeed({matches:[]}),[ORCHESTRATION_V2_WS_METHODS.subscribeThread]:",
        );
      if (id.endsWith("/client-runtime/src/connection/driver.ts"))
        return (
          "import {fakeDriver} from '/test/fakeEnvironment';" +
          code.replace(
            "Layer.effect(ConnectionDriver, make)",
            "Layer.succeed(ConnectionDriver, fakeDriver)",
          )
        );
      if (id.endsWith("/src/main.tsx"))
        return (
          "import {installFakeEnvironment,threadWithHistory} from '../test/fakeEnvironment';import {__setClientSettingsForTests} from './hooks/useSettings';import {DEFAULT_CLIENT_SETTINGS} from '@t3tools/contracts/settings';" +
          code.replace(
            "const router = startAppServices();",
            `
 installFakeEnvironment(Array.from({length:60},(_,i)=>{
 const n=String(i).padStart(2,'0')
 return {...threadWithHistory(n,1),title:'Chat '+n}
 }))
 __setClientSettingsForTests({...DEFAULT_CLIENT_SETTINGS,onboardingCompletedAt:'2026-01-01T00:00:00.000Z'})
 const router = startAppServices();`,
          )
        );
    },
  });
  return config;
};
