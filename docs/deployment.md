# Deployment

This guide is for deploying When? with Convex, OAuth sign-in, and a hosted frontend.

## Required Services

- A Convex project.
- A Google OAuth 2.0 web client.
- A frontend host: nginx, Caddy, another static server, or any host that can
  serve a Vite SPA.

## Convex

Create a project at `convex.dev`, then note both deployment URLs:

| Value | Example | Used by |
| --- | --- | --- |
| Convex URL | `https://your-deployment.convex.cloud` | Frontend client |
| Convex Site URL | `https://your-deployment.convex.site` | HTTP callbacks |

Deploy backend functions:

```bash
npx convex deploy
```

## Google OAuth

Create an OAuth 2.0 Client ID in Google Cloud Console using the Web application
type.

Add both authorized redirect URIs:

```text
https://your-deployment.convex.site/auth/google/callback
https://your-deployment.convex.site/auth/google/calendar-callback
```

These are two different OAuth surfaces:

| Flow | Redirect URI | Scope | Purpose |
| --- | --- | --- | --- |
| Normal login | `/auth/google/callback` | `openid profile email` | Signs users into When? |
| Calendar sync | `/auth/google/calendar-callback` | `https://www.googleapis.com/auth/calendar.readonly` | Lets signed-in users import busy times |

The current app uses the same Google OAuth web client for both flows. Set the
client ID and secret on Convex:

```bash
npx convex env set AUTH_GOOGLE_ID your_google_client_id
npx convex env set AUTH_GOOGLE_SECRET your_google_client_secret
npx convex env set SITE_URL https://your-frontend-domain.com
```

`SITE_URL` is the public frontend URL. For local development use
`http://localhost:5173`.

Convex automatically provides `CONVEX_SITE_URL` to functions. The frontend
still needs the same Site URL in its runtime config.

You can review Convex environment variables with:

```bash
npx convex env list
```

## Discord and Twitch sign-in

Configure the OAuth redirects on the Discord and Twitch applications.

| Provider | Convex Site callback | Convex environment | Frontend config |
| --- | --- | --- | --- |
| Discord | `/auth/discord/callback` | `AUTH_DISCORD_ID`, `AUTH_DISCORD_SECRET` | `AUTH_DISCORD_ENABLED: true` |
| Twitch | `/auth/twitch/callback` | `AUTH_TWITCH_ID`, `AUTH_TWITCH_SECRET` | `AUTH_TWITCH_ENABLED: true` |

Prefix each callback path with the deployment's Convex Site URL. Discord
sign-in credentials are configured independently of the Discord bot integration.
Set the frontend flags after the corresponding backend credentials are set.
When email matching is enabled, Discord requests `identify email` and Twitch
uses OpenID Connect with `user:read:email` and the `email_verified` claim.

The Convex backend must support `ctx.auth.signJwt` and expose its deployment
JWKS at `CONVEX_CLOUD_URL/.well-known/jwks.json`. Use the same deployment URL
for frontend `CONVEX_URL` so the client recognizes the JWT issuer.

## Verified-email migration

When defaults to `AUTH_VERIFIED_EMAIL_MATCHING=off`. Use the following rollout
if users should be able to sign in to an existing profile through another
provider with a verified matching email.

1. Deploy the additive auth component and When schema. Keep Discord and Twitch
   sign-in credentials and frontend flags disabled during the seed stage.
   Existing Google sessions and profile IDs remain valid.
2. Set `AUTH_VERIFIED_EMAIL_MATCHING=seed` on the target Convex deployment.
   Fresh Google sign-ins and successful legacy Google refreshes record verified
   Google claims against their existing identity IDs.
3. Run the bounded migration action from the deployment's dashboard or CLI.
   Start with an empty argument object and repeat with the returned `cursor`
   until it is `null`.

   ```bash
   npx convex run auth:seedGoogleEmails '{}'
   npx convex run auth:seedGoogleEmails '{"cursor":"<returned cursor>"}'
   ```

   Add `--prod` if the CLI is linked to a Convex Cloud project and the target
   is its production deployment. Each result counts the page's seeded,
   unverified, and unavailable Google credentials. The action obtains fresh
   claims using live legacy Google sessions. Rerun it after recovering from
   transient provider errors.

4. Ask users with expired, revoked, or missing legacy sessions to sign in
   with Google again before trying another provider. Users whose Google account
   has no verified email can continue using Google with their original profile.
   Keep matching disabled if every existing Google identity must be covered
   before rollout. If you proceed with gaps, a user who tries another provider
   before seeding may get a separate profile. Signing in with Google still
   recovers the original profile. Two established profiles stay separate and
   require a deliberate data migration if they need to be combined.
5. Once coverage is acceptable, set `AUTH_VERIFIED_EMAIL_MATCHING=enabled` and
   enable Discord and Twitch sign-in. A first sign-in with a verified email
   can reuse the single identity indexed for that address. A missing,
   unverified, or ambiguous address leaves a new provider credential on its own
   account. Returning provider credentials keep their established identity IDs.
   Set the flag to `off` to stop new email matches.

Google Calendar can be connected from any signed-in profile. Its consent
requests Calendar read access and attaches the Google grant to the When profile
that initiated the request, including profiles signed in with Discord or Twitch.

## Session Lifetime

New Google, Discord, and Twitch sign-ins issue a 15-minute Convex access token
and an opaque, HMAC-signed When session token. Refresh rotates the session token.
Legacy Google sessions continue to refresh through Google.

Sessions end at whichever of these comes first:

| Bound | Default | Measured from | Enforced in |
| --- | --- | --- | --- |
| Absolute | 180 days | initial sign-in | `/auth/refresh` |
| Idle | 60 days | last successful refresh | `/auth/refresh` |
| Explicit | immediate | sign-out (`/auth/sign-out`) | client sign-out |

These are the `@clammet/convex-googly-auth` defaults. They can be changed in the shared
`GooglyAuth` instance with `sessionAbsoluteTtlMs` and `sessionIdleTtlMs`.

Signing out deletes the component session. Expired component sessions are swept every 6 hours by the
`auth-session-cleanup` cron.

## Frontend Runtime Config

The frontend needs these public values:

| Value | Description |
| --- | --- |
| `CONVEX_URL` | `https://your-deployment.convex.cloud` |
| `CONVEX_SITE_URL` | `https://your-deployment.convex.site` |
| `GOOGLE_CLIENT_ID` | Same public client ID as `AUTH_GOOGLE_ID` |
| `DISCORD_CLIENT_ID` | Optional Discord bot integration client ID |
| `AUTH_DISCORD_ENABLED` | Optional boolean that enables the Discord sign-in button |
| `AUTH_TWITCH_ENABLED` | Optional boolean that enables the Twitch sign-in button |

They are written to a `config.json` served at the site root (see below).

## Docker Image

The published image `ghcr.io/whenwhenwhenwhenwhen/when` is a file-only
artifact built `FROM scratch`: it contains the built site under `/srv/www` and
nothing else — no web server, no entrypoint. It cannot be run. Instead, extract
the files and let your reverse proxy serve them.

After CI succeeds on `main`, the `Publish image` workflow builds that exact
revision. Image publication is independent of the Convex production deployment,
so disabling or failing that deployment cannot leave the registry on an
obsolete Dockerfile.

Every image publication writes the same manifest under three names:

| Reference | Meaning |
| --- | --- |
| `when@sha256:...` | Immutable digest, printed in the publish run's job summary |
| `when:sha-<commit>` | The commit that produced it |
| `when:latest` | Whatever was published last |

Pin the digest on the deployment host, so the host serves exactly what CI
built and tested, and let host-side automation bump the pin (Renovate updates
Docker digests in infra repos the same way it updates them here). `latest` is
fine for a one-off look, not for the pin.

```bash
image=ghcr.io/whenwhenwhenwhenwhen/when@sha256:...  # from the Publish image job summary
docker pull "$image"
id=$(docker create "$image" true)
docker cp "$id:/srv/www/." /path/to/dist/
docker rm "$id"
```

To resolve the current digest without digging up the job summary:

```bash
docker buildx imagetools inspect ghcr.io/whenwhenwhenwhenwhen/when:latest
```

Then follow [Static Hosting](#static-hosting) with `/path/to/dist`. Because
the site is served from a file mount, updating means re-extracting the new
image; nothing needs restarting.

## Static Hosting

Either extract `dist/` from the Docker image as above, or build it yourself:

```bash
pnpm install
tsc -b --pretty false && vite build
```

Create `dist/config.json` (or serve it from an overlay directory alongside
`dist/` so re-extracting the image does not overwrite it):

```json
{
  "CONVEX_URL": "https://your-deployment.convex.cloud",
  "CONVEX_SITE_URL": "https://your-deployment.convex.site",
  "GOOGLE_CLIENT_ID": "your_google_client_id"
}
```

Serve `dist/` with an SPA fallback so unknown routes return `index.html`.
`config.json` should not be cached; Vite's content-hashed `/assets/` can be
cached indefinitely.

nginx:

```nginx
root /path/to/dist;
index index.html;

location = /config.json {
    add_header Cache-Control "no-store" always;
}

location ^~ /assets/ {
    add_header Cache-Control "public, max-age=31536000, immutable" always;
}

location / {
    add_header Cache-Control "no-cache" always;
    try_files $uri $uri/ /index.html;
}
```

Caddy:

```caddy
your-domain.com {
    root * /path/to/dist
    try_files {path} /index.html
    file_server
}
```

## Production Checklist

- `SITE_URL` on Convex is the production frontend URL.
- Google OAuth includes both production Convex Site redirect URIs.
- Convex functions have been deployed with `npx convex deploy`.
- Frontend runtime config points to the production Convex URL and Site URL.
- If using Google Calendar sync, the Google OAuth consent screen includes the
  Calendar API scope and the Google Calendar API is enabled for the project.

## Optional Discord Integration

Discord support lets schedule creators post live schedule summaries into a
channel and exposes a `/when` command.

Create a Discord application, then set these Convex env vars:

```bash
npx convex env set DISCORD_APP_ID your_application_id
npx convex env set DISCORD_BOT_TOKEN your_bot_token
npx convex env set DISCORD_PUBLIC_KEY your_public_key
npx convex env set DISCORD_CLIENT_SECRET your_client_secret
```

Expose the application ID to the frontend as `DISCORD_CLIENT_ID` or
`VITE_DISCORD_CLIENT_ID`.

In Discord OAuth2 settings, add:

```text
https://your-deployment.convex.site/discord/install-callback
```

Set the Interactions Endpoint URL:

```text
https://your-deployment.convex.site/discord/interactions
```

The production GitHub Actions workflow registers the global slash command after
deploying Convex. For other deployments, register it manually:

```bash
npx convex run discordSetup:registerCommands
```

For faster single-server iteration:

```bash
npx convex run discordSetup:registerGuildCommands '{"guildId":"YOUR_GUILD_ID"}'
```

Optional debounce override:

```bash
npx convex env set DISCORD_DEBOUNCE_MS 60000
```

Optional default age before a relevant update posts a new summary message
instead of editing the latest one:

```bash
npx convex env set DISCORD_NEW_MESSAGE_AFTER_MS 21600000
```

Set this to `0` to always edit the current latest message, or `-1` to never
start a replacement and stay anchored to the original linked message. Schedule
creators can override the default per linked channel in the Discord schedule
submenu. A matching pinned When? schedule message overrides the age policy.
