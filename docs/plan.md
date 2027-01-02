# Phone plan

US$20 a month for 500 phone minutes. Steven approved the price on 2027-01-02. **Billing is off.** Without `SHIPLY_BILLING=1` there is no card in Studio, no payment route and no webhook.

## What a person gets

- iPhone simulators and Android emulators on Run Cloud, installing their own app by link, and the recording of each session.
- One phone at a time. Minutes do not carry over.
- Nothing else. Limrun, Agent Computer and a shell stay closed, because the plan opens the `run-cloud` provider only.

## How it works

```mermaid
flowchart LR
A[Studio: Subscribe] --> B[Polar checkout]
B --> C[Signed webhook]
C --> D[Shiply reads the plan at Polar]
D --> E[Agent books a phone]
```

- The webhook never carries the answer. It says whose plan to read again, so late, repeated or forged messages change nothing.
- Each checkout carries the Shiply account in its metadata. Polar knows a buyer by email and reuses an existing customer of the same Polar account, so the external customer id alone is not enough.
- Booking holds the whole time first. Release corrects it to the seconds used. A device that never started costs nothing.
- Manage plan opens Polar's public portal, which asks for a code sent to the buyer's email. Shiply does not open it for them, because a buyer can type somebody else's email.
- Shiply sends Polar no name or email, only the digest of the account.

## Switch it on

1. In Polar, finish the identity and bank details and wait for approval. Only the owner can.
2. Create the product, US$20 monthly, and a token with `checkouts:write` and `customers:read`.
3. Create a webhook to `https://devices.mcpbox.dev/billing/webhook` with the events `subscription.*` and `customer.state_changed`, API version `2026-10`.
4. Add a card to Run Cloud. Its free credit is US$5 a month, and one full plan uses about US$10.
5. Set the variables below and redeploy.

| Variable               | Value                         |
| ---------------------- | ----------------------------- |
| `SHIPLY_BILLING`       | `1`                           |
| `POLAR_SERVER`         | `production` or `sandbox`     |
| `POLAR_ORGANIZATION`   | short name in Polar's address |
| `POLAR_ACCESS_TOKEN`   | secret                        |
| `POLAR_WEBHOOK_SECRET` | secret                        |
| `POLAR_PRODUCT_ID`     | id of the product             |

It also needs `RUN_CLOUD_API_KEY`, `STUDIO_ORIGIN`, `DEVICES_PUBLIC_ACCESS=1` and `DEVICES_OWNER_PAID=1`. With a part missing the server does not start.

To stop, set `SHIPLY_BILLING=0`. New bookings on a plan stop. Polar keeps charging until the subscriptions are cancelled there.

The plans and their use are in `/data/plan.sqlite`. Back it up with the other databases. Polar removes API version `2026-10` in its April 2027 release, so move `src/plan.ts` and the webhook before then.
