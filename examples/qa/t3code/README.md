# T3 Code web QA

Run from the Agent Devices root. Use Node 26.14.0 for the upstream build and pnpm with package manager version switching enabled. The checkout and build stay local.

```sh
pnpm install --frozen-lockfile
PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright install chromium firefox webkit
git clone https://github.com/pingdotgg/t3code artifacts/t3code
git -C artifacts/t3code checkout --detach cf3804b24220e0d3bbc6c459cce79d16c2eeddef
(cd artifacts/t3code && pnpm install --frozen-lockfile)
node examples/qa/t3code/setup.mjs
```

Register app.json and the two case JSON files. The engine starts a static server on 127.0.0.1 port 43871. Keep that port free. Rebuild after changing revisions and check that the Vite transforms still match upstream.

The build uses T3 Code's own fake environment and 60 synthetic threads. Each fresh browser loads the same in-memory data. No T3 backend, model provider or user profile is needed. The message search RPC returns no hits for this fixture. The real sidebar handles filtering and clearing. Its scroll viewport is capped at 500 CSS pixels so 3.32 screens moves the list by 1660 pixels across profiles. Verify Chat 20 in the scroll screenshot before interpreting a failure. This case tests the UI only. Reloading a selected thread tests route restoration in the same browser session.
