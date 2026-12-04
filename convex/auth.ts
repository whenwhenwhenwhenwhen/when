import { oauthProfile, oauthSessionClaims } from "@clammet/convex-googly-auth";
import { v } from "convex/values";
import { internalAction, internalMutation } from "./_generated/server";
import { googlyAuth } from "./lib/auth";

export const cleanupExpiredSessions = internalMutation({
  args: {},
  handler: async (ctx) => {
    return await googlyAuth.cleanupExpiredSessions(ctx);
  },
});

export const mintAccessToken = internalMutation({
  args: { profile: oauthProfile },
  returns: v.string(),
  handler: async (ctx, { profile }) => {
    return await ctx.auth.signJwt({
      claims: oauthSessionClaims(profile),
      expiresInSeconds: 900,
    });
  },
});

export const seedGoogleEmails = internalAction({
  args: { cursor: v.optional(v.string()) },
  returns: v.object({
    seeded: v.number(),
    unverified: v.number(),
    unavailable: v.number(),
    cursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, { cursor }) => {
    return await googlyAuth.seedGoogleEmails(ctx, cursor ?? null);
  },
});
