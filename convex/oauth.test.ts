/// <reference types="vite/client" />

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { GooglyAuth } from "@clammet/convex-googly-auth";
import googlyAuthComponent from "@clammet/convex-googly-auth/test";
import { api, components } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.*s");
const ISSUER = "https://when-test.convex.cloud";
const SITE = "https://when.example";
const GOOGLE = "https://accounts.google.com";
const GUEST_CLAIM = "c".repeat(64);

beforeAll(() => {
  vi.stubEnv("CONVEX_CLOUD_URL", ISSUER);
  vi.stubEnv("CONVEX_SITE_URL", "https://when-test.convex.site");
  vi.stubEnv("SITE_URL", SITE);
  vi.stubEnv("AUTH_VERIFIED_EMAIL_MATCHING", "enabled");
  vi.stubEnv("AUTH_GOOGLE_ID", "google-test-client");
  vi.stubEnv("AUTH_GOOGLE_SECRET", "google-test-secret");
  vi.stubEnv("AUTH_DISCORD_ID", "discord-test-client");
  vi.stubEnv("AUTH_DISCORD_SECRET", "discord-test-secret");
  vi.stubEnv("AUTH_TWITCH_ID", "twitch-test-client");
  vi.stubEnv("AUTH_TWITCH_SECRET", "twitch-test-secret");
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => vi.unstubAllEnvs());

function setup() {
  const t = convexTest(schema, modules);
  googlyAuthComponent.register(t);
  return t;
}

function location(response: Response) {
  expect(response.status).toBe(302);
  return new URL(response.headers.get("Location")!);
}

function tokenPayload(token: string): {
  iss: string;
  sub: string;
  aud: string;
  email?: string;
  email_verified?: boolean;
  provider_email_checked_at: number;
} {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
}

function asOAuthUser(t: ReturnType<typeof setup>, token: string) {
  const claims = tokenPayload(token);
  expect(claims.iss).toBe(ISSUER);
  expect(claims.aud).toBe("googly-auth");
  return t.withIdentity({
    issuer: claims.iss,
    subject: claims.sub,
    email: claims.email,
    emailVerified: claims.email_verified,
    provider_email_checked_at: claims.provider_email_checked_at,
  });
}

async function signIn(
  t: ReturnType<typeof setup>,
  provider: "google" | "discord" | "twitch",
  fetchProvider: (url: string, nonce: string) => Response,
) {
  const nonce = crypto.randomUUID();
  const params = new URLSearchParams({ nonce, origin: SITE, redirect: "/schedule/example" });
  const authorization = location(await t.fetch(`/auth/${provider}/start?${params}`));
  const state = authorization.searchParams.get("state")!;
  const fetchMock = vi.fn(async (url: string) => fetchProvider(url, nonce));
  vi.stubGlobal("fetch", fetchMock);
  const callback = location(await t.fetch(`/auth/${provider}/callback?${new URLSearchParams({
    state,
    code: "fake-provider-code",
  })}`));
  expect(callback.origin + callback.pathname).toBe(SITE + "/auth/callback");
  const fragment = new URLSearchParams(callback.hash.slice(1));
  expect(fragment.get("state")).toBe(state);
  expect(fragment.get("error")).toBeNull();
  const token = fragment.get("token")!;
  const session = fragment.get("session")!;
  return { token, session, fetchMock };
}

function providerIdToken(iss: string, aud: string, sub: string, nonce: string, verified: boolean) {
  const payload = Buffer.from(JSON.stringify({
    iss, aud, sub, nonce,
    exp: Math.floor(Date.now() / 1000) + 3600,
    email: "player@example.com",
    email_verified: verified,
  })).toString("base64url");
  return Response.json({ id_token: `header.${payload}.signature` });
}

describe("When sign-in and Calendar consent", () => {
  it("finishes Google and Discord sign-in on the same existing profile and rotates the common session", async () => {
    const t = setup();
    const legacy = t.withIdentity({ tokenIdentifier: `${GOOGLE}|player` });
    const profileId = await legacy.mutation(api.users.ensureProfile, { timezone: "UTC" });
    const google = await signIn(t, "google", (url, nonce) => {
      expect(url).toBe("https://oauth2.googleapis.com/token");
      return providerIdToken(GOOGLE, "google-test-client", "player", nonce, true);
    });
    expect(await asOAuthUser(t, google.token).mutation(api.users.ensureProfile, {
      timezone: "UTC",
    })).toBe(profileId);

    const discord = await signIn(t, "discord", (url) => {
      if (url === "https://discord.com/api/v10/oauth2/token") {
        return Response.json({ access_token: "provider-token" });
      }
      expect(url).toBe("https://discord.com/api/v10/users/@me");
      return Response.json({ id: "42", email: "Player@Example.com", verified: true });
    });
    expect(await asOAuthUser(t, discord.token).mutation(api.users.ensureProfile, {
      timezone: "UTC",
    })).toBe(profileId);

    const post = (path: string, sessionToken: string) => t.fetch(path, {
      method: "POST",
      headers: { Origin: SITE, "Content-Type": "application/json" },
      body: JSON.stringify({ sessionToken }),
    });
    const refreshed = await post("/auth/refresh", discord.session);
    expect(refreshed.status).toBe(200);
    const rotated = await refreshed.json() as { idToken: string; sessionToken: string };
    expect(tokenPayload(rotated.idToken).sub).toBe("discord|42");
    expect(rotated.sessionToken).not.toBe(discord.session);
    expect(discord.fetchMock).toHaveBeenCalledTimes(2);
    expect((await post("/auth/sign-out", rotated.sessionToken)).status).toBe(204);
    expect((await post("/auth/refresh", rotated.sessionToken)).status).toBe(401);
  });

  it("uses a separate Twitch credential for an unverified claim and upgrades the guest in place", async () => {
    const t = setup();
    const google = await signIn(t, "google", (_url, nonce) =>
      providerIdToken(GOOGLE, "google-test-client", "player", nonce, true),
    );
    const googleProfile = await asOAuthUser(t, google.token).mutation(api.users.ensureProfile, {
      timezone: "UTC",
    });
    const guestProfile = await t.mutation(api.users.ensureProfile, {
      timezone: "UTC", anonymousClaim: GUEST_CLAIM,
    });

    const twitch = await signIn(t, "twitch", (url, nonce) => {
      expect(url).toBe("https://id.twitch.tv/oauth2/token");
      return providerIdToken("https://id.twitch.tv/oauth2", "twitch-test-client", "40", nonce, false);
    });
    expect(tokenPayload(twitch.token).email).toBeUndefined();
    expect(guestProfile).not.toBe(googleProfile);
    expect(await asOAuthUser(t, twitch.token).mutation(api.users.ensureProfile, {
      timezone: "UTC", anonymousClaim: GUEST_CLAIM,
    })).toBe(guestProfile);
    expect(await t.query(api.users.currentUserProfile, { anonymousClaim: GUEST_CLAIM })).toBeNull();
  });

  it("seeds an existing Google profile from a live legacy session and reports missing sessions", async () => {
    const t = setup();
    const legacy = t.withIdentity({ tokenIdentifier: `${GOOGLE}|player` });
    const profileId = await legacy.mutation(api.users.ensureProfile, { timezone: "UTC" });
    await t.withIdentity({ tokenIdentifier: `${GOOGLE}|unavailable` })
      .mutation(api.users.ensureProfile, { timezone: "UTC" });

    await t.run(async (ctx) => {
      await ctx.runMutation(components.googlyAuth.lib.createSession, {
        googleSubject: "player",
        sessionToken: "legacy-session",
        refreshToken: "legacy-refresh",
        now: Date.now(),
      });
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://oauth2.googleapis.com/token");
      expect((init.body as URLSearchParams).get("refresh_token")).toBe("legacy-refresh");
      return providerIdToken(GOOGLE, "google-test-client", "player", "", true);
    }));
    const seedAuth = new GooglyAuth(components.googlyAuth, { verifiedEmailMatching: "seed" });
    expect(await t.action((ctx) => seedAuth.seedGoogleEmails(ctx, null))).toEqual({
      seeded: 1, unavailable: 1, unverified: 0, cursor: null,
    });

    const discord = t.withIdentity({
      issuer: ISSUER,
      subject: "discord|42",
      email: "player@example.com",
      emailVerified: true,
      provider_email_checked_at: Date.now(),
    });
    expect(await discord.mutation(api.users.ensureProfile, { timezone: "UTC" })).toBe(profileId);
  });

  it("binds a separate Calendar grant to the signed-in profile and consumes its state once", async () => {
    const t = setup();
    const discord = t.withIdentity({ issuer: ISSUER, subject: "discord|42" });
    const other = t.withIdentity({ tokenIdentifier: `${GOOGLE}|separate` });
    const profileId = await discord.mutation(api.users.ensureProfile, { timezone: "UTC" });
    const otherProfileId = await other.mutation(api.users.ensureProfile, { timezone: "UTC" });

    await expect(t.mutation(api.calendarSources.startGoogleAuthorization)).rejects.toThrow("Not authenticated");
    const pending = await discord.mutation(api.calendarSources.startGoogleAuthorization);
    const url = new URL(pending.url);
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/calendar.readonly");

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "https://oauth2.googleapis.com/token") {
        const body = init?.body as URLSearchParams;
        expect(body.get("code_verifier")).toBeTruthy();
        return Response.json({ access_token: "calendar-access", refresh_token: "calendar-refresh" });
      }
      expect(url).toBe("https://www.googleapis.com/calendar/v3/users/me/calendarList");
      return Response.json({ items: [{ id: "work", summary: "Work" }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const callback = `/auth/google/calendar-callback?code=calendar-code&state=${pending.state}`;
    expect(location(await t.fetch(callback)).hash).toContain("success=true");
    expect(location(await t.fetch(callback)).hash).toContain("error=invalid_state");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    expect(await discord.query(api.calendarSources.getForProfile, { profileId }))
      .toMatchObject([{ type: "google", availableCalendars: [{ id: "work", summary: "Work" }] }]);
    expect(await other.query(api.calendarSources.getForProfile, { profileId: otherProfileId })).toEqual([]);
    await expect(other.query(api.calendarSources.getForProfile, { profileId })).rejects.toThrow("Not authorized");
  });
});
