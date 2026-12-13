# Verify Google API access

Only the configured device owner can use this pilot. In public mode they must also be a current admin. It checks a Google connection, without signing a browser or a device into Google. No device is booked.

In the WorkOS environment matching the deployed issuer, configure Google in Pipes with User ownership, the confirmation screen enabled and a dedicated Google web client. Copy the exact redirect URI from Pipes. Request only openid and https://www.googleapis.com/auth/userinfo.email. Use the same environment’s WORKOS_API_KEY through the server secret manager. Set DEVICES_GOOGLE_PIPES=1 to enable. Unset the flag and remove the runtime key to disable. Never place the key on a device.

Set DEVICES_URL to the deployed HTTPS origin and run these from the checkout.

```sh
pnpm devices google connect
pnpm devices google check
```

Verify the destination on the WorkOS confirmation screen and choose the intended Google account. Run connect again to renew consent. The check calls Google UserInfo with a fresh request to Pipes on each run. It returns only a verification boolean. A successful response proves access to Google identity, not an email match with WorkOS or access to mail or files.

The private HTTP interface accepts an authenticated POST with an empty JSON object at /api/v1/google/connect or /api/v1/google/check. Treat the consent URL as private. Never log, record, forward or persist it.
