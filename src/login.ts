import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  auth,
  type OAuthClientProvider,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { requireThat } from "./provider.js";

// One browser authorization, in memory only. No keyring or token files.
export async function login(serverUrl: URL) {
  const state = randomBytes(32).toString("hex");
  const callback = createServer();
  callback.listen(0, "127.0.0.1");
  await once(callback, "listening");
  const address = callback.address();
  requireThat(address && typeof address === "object", "No callback address");
  const redirectUrl = "http://127.0.0.1:" + address.port + "/callback";
  let client: OAuthClientInformationMixed | undefined,
    tokens: OAuthTokens | undefined,
    verifier = "";
  const code = Promise.withResolvers<string>();
  const timer = setTimeout(() => code.reject(Error()), 120000);
  callback.on("request", (req, res) => {
    const url = new URL(req.url ?? "/", redirectUrl);
    const value = url.searchParams.get("code");
    if (
      req.method !== "GET" ||
      url.pathname !== "/callback" ||
      url.searchParams.get("state") !== state ||
      !value
    ) {
      res.writeHead(400).end("Invalid callback");
      return;
    }
    res
      .writeHead(200, {
        "Content-Type": "text/plain",
        "Cache-Control": "no-store",
      })
      .end("Signed in. You can close this tab.");
    code.resolve(value);
  });
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: "Agent Devices CLI",
      redirect_uris: [redirectUrl],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    },
    state: () => state,
    clientInformation: () => client,
    saveClientInformation: (v) => {
      client = v;
    },
    tokens: () => tokens,
    saveTokens: (v) => {
      tokens = v;
    },
    codeVerifier: () => verifier,
    saveCodeVerifier: (v) => {
      verifier = v;
    },
    redirectToAuthorization: (url) => {
      requireThat(url.protocol === "https:", "Unsafe authorization URL");
      const mac = process.platform === "darwin";
      execFile(
        mac ? "/usr/bin/open" : "xdg-open",
        mac ? ["-g", url.href] : [url.href],
        (err) => {
          if (err) code.reject(Error());
        },
      );
    },
  };
  try {
    const opts = {
      serverUrl,
      scope: "openid profile email",
      resourceMetadataUrl: new URL(
        "/.well-known/oauth-protected-resource/mcp",
        serverUrl,
      ),
    };
    if ((await auth(provider, opts)) === "REDIRECT")
      await auth(provider, { ...opts, authorizationCode: await code.promise });
    requireThat(tokens?.access_token, "Sign-in failed");
    return tokens.access_token;
  } finally {
    clearTimeout(timer);
    callback.close();
  }
}
