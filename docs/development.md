# Development

This guide is for contributors changing the app.

## Setup

Prerequisites:

- Node.js 22+
- pnpm

For a new checkout, install dependencies and create the local environment file:

```bash
pnpm install
cp .env.example .env.local
```

Set `VITE_GOOGLE_CLIENT_ID` in `.env.local` and initialize Convex. The CLI saves
the anonymous deployment name and its localhost URLs in `.env.local`.

```bash
pnpm exec convex init
```

Set `AUTH_GOOGLE_ID` to the same Google client ID on the local backend and set
the URL that OAuth should return to.

```bash
pnpm exec convex env set AUTH_GOOGLE_ID your_google_client_id
pnpm exec convex env set SITE_URL http://localhost:5173
```

For Google sign-in and Calendar sync, also set `AUTH_GOOGLE_SECRET` on the
local deployment with `pnpm exec convex env set AUTH_GOOGLE_SECRET`. In Google
Cloud, register `/auth/google/callback` and `/auth/google/calendar-callback`
under the exact origin in `VITE_CONVEX_SITE_URL`.

Start Vite and Convex together:

```bash
pnpm dev
```

For separate processes:

```bash
npx convex dev
npx vite
```

## Build And Check

Use this build command instead of `pnpm build` in the sandbox:

```bash
tsc -b --pretty false && vite build
```

## Architecture Notes

The app is a React/Vite frontend backed by Convex.

Authentication is provided by the `@clammet/convex-googly-auth` Convex component:

1. The React client starts sign-in with Google or a configured Discord or Twitch
   application.
2. Convex HTTP routes exchange the provider code and create a shared When session
   with a short-lived Convex JWT.
3. The app's Convex auth config validates deployment-issued JWTs and legacy
   Google JWTs.
4. App profiles store the component's opaque `identityId`. The component keeps
   provider credentials, anonymous claim hashes, and login sessions.

Google login uses `openid profile email`. A separate Calendar consent flow
uses `calendar.readonly` and stores its Google refresh token with the profile's
calendar source. The profile's sign-in provider can differ from the Google
account selected for Calendar.

When pins a packed prerelease of the companion `convex-googly-auth` checkout
under `vendor/` so the two changes can be built together in an independent
checkout before npm publishes the component. Once the compatible release is
published, update the package pin and lockfile and remove the tarball and the
Dockerfile's vendor copy step.

Anonymous users hold a 256-bit cookie claim. Only its hash is stored by the
component. Signing in retires the claim and upgrades or merges the profile.

## Schedule Model

- One-off schedules store specific dates and absolute time references.
- Recurring schedules store weekly wall-clock slots with user timezone context.
- `schedules.creatorTimezone` is the immutable coordinate anchor for date
  ranges, allow/disallow limits, and locked slots. A creator changing their
  profile timezone changes their view, not the meaning of existing schedule
  cells.
- Each participant selection retains the timezone in which that cell was
  created. Existing cells keep that address after a settings change; new cells
  use the participant or linked saved-availability timezone.
- Calendar sync converts external events into busy slots for selected
  schedules.
- Creators can disallow cells, nominate cells, and lock final times.

## Timezone And DST Behavior

One-off schedules should display the same absolute moment for everyone.

Recurring schedules should preserve the creator or participant's wall-clock
intent. Around daylight-saving transitions, the visible time may shift for
people in other timezones.

A daily Convex cron checks upcoming DST transitions. Notification delivery is
currently placeholder logic.

## Discord Notes

Discord integration supports:

- `/when` schedule selection.
- Schedule summary embeds.
- Schedule-to-channel links with debounced updates.

Discord user identity linking is partially modeled, but the public user-link UI
is not complete. Until then, `/when` falls back to listed schedules when it
cannot identify a user's When? profile.

Discord Activities are not implemented. They would require a separate embedded
app entrypoint, Discord Embedded App SDK setup, URL mappings, and an iframe-safe
schedule view.
