# Mailbox Unlimited

An open-source, multi-domain webmail app that runs entirely on Cloudflare. It receives mail with **Cloudflare Email Routing**, stores messages in **D1**, stores attachments in **KV**, and sends mail with **Cloudflare Email Sending**. There is no mail server to run and no Google Workspace seat to pay for.

Free to use, modify and redistribute under the [MIT License](LICENSE). Contributions are welcome.

![Mailbox Unlimited inbox showing demo messages with numbered pages](docs/screenshot.png)

*The inbox with demo data: 12 messages per page, domain workspaces and a mailbox picker.*

## Features

- Inbox, Sent, Starred, Spam and Trash, with bulk actions, attachments, reply and forward
- Numbered pages (12 messages per page) with Previous / Next, and "Load older messages"
- Readable, shareable addresses: `/{domain}/{mailbox}/{folder}/{message-id}` and `/settings`
- Multiple domains, each its own workspace, with grouped mailboxes and per-domain storage
- Admin login plus extra users who are limited to the domains you assign
- Optional "send a copy of incoming mail to" addresses for each mailbox
- `name+tag@domain` plus-addressing delivers to `name@domain`
- Signed, HTTP-only session cookies and recovery-email verification
- Inbound mail is processed by a separate Email Worker, so mail arrives even when the website is closed

## Requirements

- A Cloudflare account with a domain whose DNS is on Cloudflare
- Node.js 20+ and [pnpm](https://pnpm.io)

## Deploy

1. Install dependencies: `pnpm install --frozen-lockfile`
2. Log in to Cloudflare: `npx wrangler login`
3. Create storage:
   - `npx wrangler d1 create mailbox-unlimited` and copy the database ID.
   - `npx wrangler kv namespace create ATTACHMENTS` and copy the namespace ID.
4. Edit `wrangler.jsonc` and `wrangler.email.jsonc`: replace every `REPLACE_WITH_...` placeholder, and set `PRIMARY_DOMAIN` to your main domain (it is also used as the sender of login-code emails, `security@your-domain`).
5. Edit `migrations/0001_init.sql`, `0005_domains.sql` and `0006_domain_sending_status.sql`: replace `example.com` with your primary domain before the first migration run.
6. Create the database tables: `npm run db:remote`
7. Add these secrets to the Pages project (Dashboard → Workers & Pages → your project → Settings, or `npx wrangler pages secret put NAME --project-name mailbox-unlimited`):
   - `ADMIN_PASSWORD`: the administrator password
   - `SESSION_SECRET`: a long random string
   - `CLOUDFLARE_API_TOKEN`: needs **Email Sending: Edit**; to let the app configure routing for new domains, also **Zone: Read**, **Zone Settings: Edit** and **Email Routing Rules: Edit**
8. Deploy the inbound Worker: `npm run deploy:email`
9. In the Cloudflare dashboard, open **Email Service → Email Routing**, enable routing, and set the catch-all action to the Worker `mailbox-unlimited-inbound`. Unknown addresses are rejected until you add them in Settings.
10. Open **Email Service → Email Sending → Onboard Domain** for each domain you want to send from.
11. Build and deploy the site: `npm run deploy`
12. Attach your own hostname (for example `mail.your-domain.com`) under the Pages project's **Custom domains**. The app does not need a hard-coded hostname.

Then sign in, add a mailbox in **Settings**, and send yourself a test message.

## Add another domain

Add the zone to the same Cloudflare account and add it under **Authorized domains** in Settings. With `CLOUDFLARE_API_TOKEN` configured, the app sets up Email Routing for you; use **Sync receiving** to retry. Onboard the domain for Email Sending, create a mailbox, and send a test email. The app shows **Connected** only after receiving has worked end to end.

## Local development

Run `npm run db:local`, put `ADMIN_PASSWORD` and `SESSION_SECRET` in a `.dev.vars` file (never commit it), then run `npm run dev`. Inbound email can only be fully tested after deployment.

## Useful commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm run typecheck` | Type-check the app and the workers |
| `npm run check` | Type-check, build, and bundle the Email Worker without publishing |
| `npm run deploy` | Build and deploy the site to Cloudflare Pages |
| `npm run deploy:email` | Deploy the inbound Email Worker |
| `npm run db:remote` | Apply database migrations to the live database |

`GET /api/health` reports the release and whether D1 is reachable. Apply migrations before deploying code that depends on them.

## Scope and limitations

This is a practical shared mailbox, not a full mail server. It has no IMAP/POP, calendar, contacts, spam training or end-to-end encryption. Put Cloudflare Access in front of the site if you need stronger identity controls.

## Contributing

Issues and pull requests are welcome. Please run `npm run typecheck` before opening a pull request, and never commit secrets, `.dev.vars`, or your own Cloudflare IDs.

## License

[MIT](LICENSE)
