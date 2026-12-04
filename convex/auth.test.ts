/// <reference types="vite/client" />

import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import googlyAuthComponent from "@clammet/convex-googly-auth/test";
import type { NominationHoverStyle } from "../shared/nominationHover";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.*s");
const CLAIM_A = "a".repeat(64);
const CLAIM_B = "b".repeat(64);
const GOOGLE_ISSUER = "https://accounts.google.com";

function setup() {
  const t = convexTest(schema, modules);
  googlyAuthComponent.register(t);
  return t;
}

function asGoogleUser(t: ReturnType<typeof setup>, subject: string) {
  return t.withIdentity({
    tokenIdentifier: `${GOOGLE_ISSUER}|${subject}`,
    name: subject,
    email: `${subject}@example.com`,
  });
}

async function ensureAnonymous(
  t: ReturnType<typeof setup>,
  claim: string,
  displayName: string,
) {
  return await t.mutation(api.users.ensureProfile, {
    anonymousClaim: claim,
    displayName,
    timezone: "UTC",
  });
}

describe("googly auth profile integration", () => {
  it("creates and resolves an anonymous profile without exposing identity data", async () => {
    const t = setup();
    const profileId = await ensureAnonymous(t, CLAIM_A, "Alice");

    const current = await t.query(api.users.currentUserProfile, {
      anonymousClaim: CLAIM_A,
    });
    expect(current?._id).toBe(profileId);
    expect(current?.authType).toBe("anonymous");
    expect(current?.weekStartDay).toBe(1);
    expect(current).not.toHaveProperty("identityId");
    expect(JSON.stringify(current)).not.toContain(CLAIM_A);

    const stored = await t.run(async (ctx) => ctx.db.get(profileId));
    expect(stored?.identityId).toBeTruthy();
    expect(stored).not.toHaveProperty("anonymousClaim");
  });

  it("shows day copy and paste by default and saves the profile's choice", async () => {
    const t = setup();
    await ensureAnonymous(t, CLAIM_A, "Alice");
    const viewer = { anonymousClaim: CLAIM_A };

    expect((await t.query(api.users.currentUserProfile, viewer))?.showDayCopyPaste).toBe(true);
    await t.mutation(api.users.updateProfile, { ...viewer, showDayCopyPaste: false });
    expect((await t.query(api.users.currentUserProfile, viewer))?.showDayCopyPaste).toBe(false);
  });

  it("opens legacy Sunday profiles on Monday and honors a later Sunday choice", async () => {
    const t = setup();
    const id = await ensureAnonymous(t, CLAIM_A, "Alice");
    const viewer = { anonymousClaim: CLAIM_A };
    await t.run((ctx) => ctx.db.patch(id, { weekStartDay: 0 }));

    expect((await t.query(api.users.currentUserProfile, viewer))?.weekStartDay).toBe(1);
    await t.mutation(api.users.updateProfile, { ...viewer, weekStartDay: 0 });
    await t.mutation(api.users.updateProfile, { ...viewer, displayName: "Ali" });
    expect((await t.query(api.users.currentUserProfile, viewer))?.weekStartDay).toBe(0);
  });

  it("keeps other legacy week starts", async () => {
    const t = setup();
    const id = await ensureAnonymous(t, CLAIM_A, "Alice");
    await t.run((ctx) => ctx.db.patch(id, { weekStartDay: 6 }));
    expect((await t.query(api.users.currentUserProfile, { anonymousClaim: CLAIM_A }))?.weekStartDay).toBe(6);
  });

  it("defaults, saves, and validates nomination hover preferences on the caller's profile", async () => {
    const t = setup();
    const profileId = await ensureAnonymous(t, CLAIM_A, "Alice");
    const bob = asGoogleUser(t, "bob");
    await bob.mutation(api.users.ensureProfile, { timezone: "UTC" });

    expect(await t.query(api.users.currentUserProfile, { anonymousClaim: CLAIM_A }))
      .toMatchObject({ nominationHoverEnabled: true, nominationHoverDelayMs: 0, nominationHoverDistancePx: 50, nominationHoverStyle: "board" });

    await t.run(async (ctx) => ctx.db.patch(profileId, { nominationHoverStyle: "cards" }));
    expect(await t.query(api.users.currentUserProfile, { anonymousClaim: CLAIM_A }))
      .toMatchObject({ nominationHoverStyle: "board" });

    await t.mutation(api.users.updateProfile, {
      anonymousClaim: CLAIM_A,
      nominationHoverEnabled: false,
      nominationHoverDelayMs: 450,
      nominationHoverDistancePx: 120,
      nominationHoverStyle: "inspector",
    });
    await bob.mutation(api.users.updateProfile, { nominationHoverDelayMs: 200 });

    for (const nominationHoverDelayMs of [-1, 0.5, 2_147_483_648]) {
      await expect(t.mutation(api.users.updateProfile, {
        anonymousClaim: CLAIM_A,
        nominationHoverEnabled: true,
        nominationHoverDelayMs,
      })).rejects.toThrow("Nomination hover delay");
    }

    for (const nominationHoverDistancePx of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(t.mutation(api.users.updateProfile, {
        anonymousClaim: CLAIM_A,
        nominationHoverDistancePx,
      })).rejects.toThrow("Nomination hover distance");
    }

    for (const style of ["unsupported", "cards"]) {
      await expect(t.mutation(api.users.updateProfile, {
        anonymousClaim: CLAIM_A,
        nominationHoverStyle: style as NominationHoverStyle,
      })).rejects.toThrow();
    }

    expect(await t.query(api.users.currentUserProfile, { anonymousClaim: CLAIM_A }))
      .toMatchObject({ nominationHoverEnabled: false, nominationHoverDelayMs: 450, nominationHoverDistancePx: 120, nominationHoverStyle: "board" });
    expect(await bob.query(api.users.currentUserProfile, {}))
      .toMatchObject({ nominationHoverEnabled: true, nominationHoverDelayMs: 200, nominationHoverDistancePx: 50, nominationHoverStyle: "board" });
  });

  it("rejects malformed anonymous claims", async () => {
    const t = setup();
    await expect(
      t.mutation(api.users.ensureProfile, {
        anonymousClaim: "not-a-claim",
        displayName: "Alice",
        timezone: "UTC",
      }),
    ).rejects.toThrow("A valid anonymous claim is required");
  });

  it("upgrades in place and permanently retires the anonymous claim", async () => {
    const t = setup();
    const anonymousProfileId = await ensureAnonymous(t, CLAIM_A, "Alice");
    const alice = asGoogleUser(t, "alice");

    const upgradedProfileId = await alice.mutation(api.users.ensureProfile, {
      anonymousClaim: CLAIM_A,
      timezone: "UTC",
    });

    expect(upgradedProfileId).toBe(anonymousProfileId);
    expect(
      await t.query(api.users.currentUserProfile, {
        anonymousClaim: CLAIM_A,
      }),
    ).toBeNull();
    expect((await alice.query(api.users.currentUserProfile, {}))?.authType).toBe(
      "sso",
    );
  });

  it("moves app data when an existing Google identity absorbs an anonymous one", async () => {
    const t = setup();
    const bob = asGoogleUser(t, "bob");
    const googleProfileId = await bob.mutation(api.users.ensureProfile, {
      timezone: "UTC",
    });
    const anonymousProfileId = await ensureAnonymous(t, CLAIM_B, "Guest Bob");
    const scheduleId = await t.mutation(api.schedules.create, {
      title: "Game night",
      type: "recurring",
      creatorProfileId: anonymousProfileId,
      anonymousClaim: CLAIM_B,
      creatorTimezone: "UTC",
    });

    expect(
      await bob.mutation(api.users.ensureProfile, {
        anonymousClaim: CLAIM_B,
        timezone: "UTC",
      }),
    ).toBe(googleProfileId);

    const schedule = await t.run(async (ctx) => ctx.db.get(scheduleId));
    expect(schedule?.creatorProfileId).toBe(googleProfileId);
    expect(
      await t.run(async (ctx) => ctx.db.get(anonymousProfileId)),
    ).toBeNull();
    expect(
      await t.query(api.users.currentUserProfile, {
        anonymousClaim: CLAIM_B,
      }),
    ).toBeNull();
  });

  it("does not authorize one anonymous identity as another", async () => {
    const t = setup();
    const ownerId = await ensureAnonymous(t, CLAIM_A, "Owner");
    await ensureAnonymous(t, CLAIM_B, "Attacker");
    const scheduleId = await t.mutation(api.schedules.create, {
      title: "Private controls",
      type: "recurring",
      creatorProfileId: ownerId,
      anonymousClaim: CLAIM_A,
      creatorTimezone: "UTC",
    });

    await expect(
      t.mutation(api.schedules.remove, {
        scheduleId,
        anonymousClaim: CLAIM_B,
      }),
    ).rejects.toThrow("Unauthorized");
  });
});
