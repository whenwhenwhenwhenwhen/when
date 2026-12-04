import { ConvexError, v } from "convex/values";
import { DateTime } from "luxon";
import {
  internalMutation,
  mutation,
  query,
  MutationCtx,
  QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { cellKey, convertCellToTimezone } from "./timezone";
import { requireSignedInProfile } from "./lib/auth";

const SELECTION_DELETE_BATCH_SIZE = 500;
const EFFECTIVE_SELECTION_LIMIT = 2000;
const AVAILABILITY_LINK_BATCH_SIZE = 10;
const ONE_OFF_SELECTION_LIMIT = 5000;

type SavedAvailabilitySlot = {
  dayKey: string;
  timeSlot: string;
  state: "can-do" | "cant-do" | "maybe";
};

async function requireAuthenticatedProfile(
  ctx: QueryCtx | MutationCtx,
): Promise<Doc<"userProfiles">> {
  return await requireSignedInProfile(ctx);
}

async function requireOwnedSavedAvailability(
  ctx: QueryCtx | MutationCtx,
  savedAvailabilityId: Id<"savedAvailabilities">,
  profileId: Id<"userProfiles">
): Promise<Doc<"savedAvailabilities">> {
  const savedAvail = await ctx.db.get(savedAvailabilityId);
  if (!savedAvail) throw new Error("Saved availability not found");
  if (savedAvail.profileId !== profileId) throw new Error("Not authorized");
  return savedAvail;
}

function sameProfile(
  left: Id<"userProfiles">,
  right: Id<"userProfiles">
): boolean {
  return left === right;
}

// Same participation gate as selections.ts. Every mutation in this file acts on
// the authenticated profile itself, so the actor is the creator exactly when the
// target profile is, and the creator is never denied their own schedule.
async function isParticipationDenied(
  ctx: MutationCtx,
  schedule: Doc<"schedules">,
  profileId: Id<"userProfiles">
): Promise<boolean> {
  if (sameProfile(schedule.creatorProfileId, profileId)) return false;

  if (schedule.acceptParticipation === false) return true;

  const blocked = await ctx.db
    .query("blockedProfiles")
    .withIndex("by_schedule_profile", (q) =>
      q.eq("scheduleId", schedule._id).eq("profileId", profileId)
    )
    .unique();
  return blocked !== null;
}

// Disallowed slots and one-off date ranges are expressed in the schedule's
// immutable creatorTimezone, so saved slots must be converted into those
// coordinates before they can be compared.
function scheduleSlotFilter(schedule: Doc<"schedules">) {
  const referenceDate = DateTime.now().setZone(schedule.creatorTimezone);
  const disallowed = new Set(schedule.disallowedSlots?.map(cellKey));

  return (slot: SavedAvailabilitySlot, slotsTimezone: string) => {
    if (schedule.disallowCantDo && slot.state === "cant-do") return false;

    const scheduleCell = convertCellToTimezone(
      schedule.type,
      slot,
      slotsTimezone,
      schedule.creatorTimezone,
      referenceDate
    );

    if (disallowed.has(cellKey(scheduleCell))) return false;

    if (
      schedule.type === "one-off" &&
      (!scheduleCell.dayKey ||
        (schedule.dateRangeStart && scheduleCell.dayKey < schedule.dateRangeStart) ||
        (schedule.dateRangeEnd && scheduleCell.dayKey > schedule.dateRangeEnd))
    ) {
      return false;
    }

    return true;
  };
}

function allowedSlotsForSchedule(
  schedule: Doc<"schedules">,
  slots: SavedAvailabilitySlot[],
  slotsTimezone: string
): SavedAvailabilitySlot[] {
  const isAllowed = scheduleSlotFilter(schedule);
  return slots.filter((slot) => isAllowed(slot, slotsTimezone));
}

function oneOffSlots(
  schedule: Doc<"schedules">,
  savedAvailability: Doc<"savedAvailabilities">
): SavedAvailabilitySlot[] {
  const { dateRangeStart, dateRangeEnd, creatorTimezone } = schedule;
  if (!dateRangeStart || !dateRangeEnd) {
    throw new ConvexError("Set a date range before applying saved availability.");
  }

  const { timezone } = savedAvailability;
  const start = DateTime.fromISO(dateRangeStart, { zone: creatorTimezone });
  const end = DateTime.fromISO(dateRangeEnd, { zone: creatorTimezone });
  if (!start.isValid || !end.isValid || start > end) {
    throw new ConvexError("Set a valid date range before applying saved availability.");
  }

  const slotsByWeekday = new Map<string, SavedAvailabilitySlot[]>();
  const slots = new Map<string, SavedAvailabilitySlot>();
  for (const slot of savedAvailability.slots) {
    if (schedule.disallowCantDo && slot.state === "cant-do") continue;
    if (!/^[0-6]$/.test(slot.dayKey)) {
      // Older one-off links could write dated nominations to the saved template.
      slots.set(cellKey(slot), slot);
      continue;
    }
    const weekdaySlots = slotsByWeekday.get(slot.dayKey) ?? [];
    weekdaySlots.push(slot);
    slotsByWeekday.set(slot.dayKey, weekdaySlots);
  }

  const firstDay = start.startOf("day").setZone(timezone).startOf("day");
  const lastDay = end.endOf("day").setZone(timezone).startOf("day");
  for (let day = firstDay; slotsByWeekday.size > 0 && day <= lastDay; day = day.plus({ days: 1 })) {
    for (const slot of slotsByWeekday.get(String(day.weekday % 7)) ?? []) {
      const datedSlot = { ...slot, dayKey: day.toISODate()! };
      const key = cellKey(datedSlot);
      if (!slots.has(key)) slots.set(key, datedSlot);
    }
    if (slots.size > ONE_OFF_SELECTION_LIMIT) {
      throw new ConvexError("This availability has too many nominations for the schedule's date range.");
    }
  }

  return allowedSlotsForSchedule(schedule, [...slots.values()], timezone);
}

async function applyToOneOffSchedule(
  ctx: MutationCtx,
  schedule: Doc<"schedules">,
  savedAvailability: Doc<"savedAvailabilities">
) {
  const scheduleId = schedule._id;
  const { profileId, timezone } = savedAvailability;
  const slots = oneOffSlots(schedule, savedAvailability);
  const existing = await ctx.db
    .query("selections")
    .withIndex("by_schedule_profile", (q) =>
      q.eq("scheduleId", scheduleId).eq("profileId", profileId)
    )
    .take(ONE_OFF_SELECTION_LIMIT + 1);
  if (existing.length > ONE_OFF_SELECTION_LIMIT || slots.length > ONE_OFF_SELECTION_LIMIT) {
    throw new ConvexError("This schedule has too many nominations to replace in one apply.");
  }

  const referenceDate = DateTime.now();
  const instantKey = (slot: SavedAvailabilitySlot, slotTimezone: string) =>
    cellKey(convertCellToTimezone("one-off", slot, slotTimezone, "UTC", referenceDate));
  const calendarCells = new Set(existing
    .filter((selection) => selection.source === "calendar")
    .map((selection) => instantKey(selection, selection.timezone)));
  const nominations = new Map<string, SavedAvailabilitySlot>();
  for (const slot of slots) {
    const key = instantKey(slot, timezone);
    if (!calendarCells.has(key)) nominations.set(key, slot);
  }
  if (nominations.size === 0) {
    throw new ConvexError("This saved availability has no slots to apply on these dates.");
  }

  for (const selection of existing) {
    if (selection.source !== "calendar") await ctx.db.delete(selection._id);
  }
  for (const slot of nominations.values()) {
    await ctx.db.insert("selections", { scheduleId, profileId, timezone, ...slot });
  }
}

// Copy a saved availability's slots back into the schedule's selections,
// dropping anything the schedule does not accept from this profile.
async function copySlotsToSelections(
  ctx: MutationCtx,
  scheduleId: Id<"schedules">,
  profileId: Id<"userProfiles">,
  savedAvail: Doc<"savedAvailabilities">
) {
  const schedule = await ctx.db.get(scheduleId);
  if (!schedule) return;
  if (await isParticipationDenied(ctx, schedule, profileId)) return;

  const slots = allowedSlotsForSchedule(
    schedule,
    savedAvail.slots,
    savedAvail.timezone
  );

  for (const slot of slots) {
    await ctx.db.insert("selections", {
      scheduleId,
      profileId,
      dayKey: slot.dayKey,
      timeSlot: slot.timeSlot,
      timezone: savedAvail.timezone,
      state: slot.state,
    });
  }
}

// Delete the profile's recurring selections one page at a time; exceptions are
// kept because they are not served by the saved availability.
async function deleteRecurringSelectionsBatch(
  ctx: MutationCtx,
  scheduleId: Id<"schedules">,
  profileId: Id<"userProfiles">,
  cursor: string | null
) {
  const page = await ctx.db
    .query("selections")
    .withIndex("by_schedule_profile", (q) =>
      q.eq("scheduleId", scheduleId).eq("profileId", profileId)
    )
    .paginate({ numItems: SELECTION_DELETE_BATCH_SIZE, cursor });

  for (const sel of page.page) {
    if (!sel.isException) {
      await ctx.db.delete(sel._id);
    }
  }

  if (!page.isDone) {
    await ctx.scheduler.runAfter(
      0,
      internal.savedAvailabilities.continueDeleteRecurringSelections,
      { scheduleId, profileId, cursor: page.continueCursor }
    );
  }
}

export const continueDeleteRecurringSelections = internalMutation({
  args: {
    scheduleId: v.id("schedules"),
    profileId: v.id("userProfiles"),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    await deleteRecurringSelectionsBatch(
      ctx,
      args.scheduleId,
      args.profileId,
      args.cursor
    );
  },
});

// List saved availabilities for the authenticated profile
export const listForProfile = query({
  args: {},
  handler: async (ctx) => {
    const profile = await requireAuthenticatedProfile(ctx);

    return await ctx.db
      .query("savedAvailabilities")
      .withIndex("by_profileId", (q) => q.eq("profileId", profile._id))
      .collect();
  },
});

// Helper: get effective current recurring slots for a profile on a schedule
async function getEffectiveSlots(
  ctx: { db: MutationCtx["db"] },
  schedule: Doc<"schedules">,
  profileId: Id<"userProfiles">,
  targetTimezone: string
): Promise<SavedAvailabilitySlot[]> {
  const referenceDate = DateTime.now().setZone(targetTimezone);
  const normalizeSlots = (
    entries: { slot: SavedAvailabilitySlot; timezone: string }[]
  ) => {
    const normalized = new Map<string, SavedAvailabilitySlot>();
    for (const { slot, timezone } of entries) {
      if (schedule.disallowCantDo && slot.state === "cant-do") continue;

      const converted = convertCellToTimezone(
        "recurring",
        slot,
        timezone,
        targetTimezone,
        referenceDate
      );
      normalized.set(cellKey(converted), {
        dayKey: converted.dayKey,
        timeSlot: converted.timeSlot,
        state: slot.state,
      });
    }
    return [...normalized.values()];
  };

  // Check if linked to a saved availability
  const existingLink = await ctx.db
    .query("availabilityLinks")
    .withIndex("by_schedule_profile", (q) =>
      q.eq("scheduleId", schedule._id).eq("profileId", profileId)
    )
    .unique();

  if (existingLink) {
    const linkedAvail = await ctx.db.get(existingLink.savedAvailabilityId);
    if (linkedAvail && sameProfile(linkedAvail.profileId, profileId)) {
      return normalizeSlots(
        linkedAvail.slots.map((slot) => ({
          slot,
          timezone: linkedAvail.timezone,
        }))
      );
    }
    return [];
  }

  // Not linked - get from selections
  const selections = await ctx.db
    .query("selections")
    .withIndex("by_schedule_profile", (q) =>
      q.eq("scheduleId", schedule._id).eq("profileId", profileId)
    )
    .take(EFFECTIVE_SELECTION_LIMIT);

  const recurringSelections = selections.filter((s) => !s.isException);
  return normalizeSlots(
    recurringSelections.map((selection) => ({
      slot: {
        dayKey: selection.dayKey,
        timeSlot: selection.timeSlot,
        state: selection.state,
      },
      timezone: selection.timezone,
    }))
  );
}

// Save one dated week as an independent weekly template.
export const saveFromOneOffWeek = mutation({
  args: {
    scheduleId: v.id("schedules"),
    name: v.string(),
    timezone: v.string(),
    weekStartDate: v.string(),
  },
  returns: v.id("savedAvailabilities"),
  handler: async (ctx, args) => {
    const profile = await requireAuthenticatedProfile(ctx);
    const { scheduleId, timezone, weekStartDate } = args;
    const name = args.name.trim();
    if (!name) throw new ConvexError("Enter a name for this availability.");

    const schedule = await ctx.db.get(scheduleId);
    if (!schedule || schedule.type !== "one-off") {
      throw new ConvexError("Choose a one-off schedule to save a week.");
    }
    if (await isParticipationDenied(ctx, schedule, profile._id)) {
      throw new ConvexError("Participation is closed for your profile.");
    }

    const weekStart = DateTime.fromISO(weekStartDate, { zone: timezone });
    if (weekStart.toISODate() !== weekStartDate) {
      throw new ConvexError("Choose a valid week to save.");
    }
    const weekEndDate = weekStart.plus({ days: 7 }).toISODate()!;
    // A stored timezone can differ from the viewer's by more than 24 hours.
    const earliestDate = weekStart.minus({ days: 2 }).toISODate()!;
    const latestDate = weekStart.plus({ days: 8 }).toISODate()!;
    const selections = await ctx.db.query("selections")
      .withIndex("by_profile_schedule_day_time_isException_exceptionDate", (q) =>
        q.eq("profileId", profile._id).eq("scheduleId", scheduleId)
          .gte("dayKey", earliestDate).lte("dayKey", latestDate)
      )
      .take(ONE_OFF_SELECTION_LIMIT + 1);
    if (selections.length > ONE_OFF_SELECTION_LIMIT) {
      throw new ConvexError("This week has too many nominations to save at once.");
    }

    const link = await ctx.db.query("availabilityLinks")
      .withIndex("by_schedule_profile", (q) => q.eq("scheduleId", scheduleId).eq("profileId", profile._id))
      .unique();
    const linked = link ? await ctx.db.get(link.savedAvailabilityId) : null;
    const isAllowed = scheduleSlotFilter(schedule);
    const slots = new Map<string, SavedAvailabilitySlot>();
    const saveSlot = (slot: SavedAvailabilitySlot, sourceTimezone: string) => {
      if (!isAllowed(slot, sourceTimezone)) return;
      const viewerCell = convertCellToTimezone("one-off", slot, sourceTimezone, timezone, weekStart);
      if (!viewerCell.dayKey || viewerCell.dayKey < weekStartDate || viewerCell.dayKey >= weekEndDate) return;

      const day = DateTime.fromISO(viewerCell.dayKey, { zone: timezone });
      const weeklySlot = { dayKey: String(day.weekday % 7), timeSlot: viewerCell.timeSlot, state: slot.state };
      slots.set(cellKey(weeklySlot), weeklySlot);
    };

    for (const selection of selections) {
      if (selection.source !== "calendar" && (!link || selection.isException)) {
        saveSlot(selection, selection.timezone);
      }
    }
    // Legacy one-off links could store dated nominations in the linked template.
    if (linked?.profileId === profile._id) {
      for (const slot of linked.slots) saveSlot(slot, linked.timezone);
    }
    if (slots.size === 0) {
      throw new ConvexError("Add nominations to this week before saving availability.");
    }

    return await ctx.db.insert("savedAvailabilities", {
      profileId: profile._id,
      name,
      timezone,
      slots: [...slots.values()],
    });
  },
});

// Save current schedule selections as a new saved availability and link it
export const saveNewAndLink = mutation({
  args: {
    scheduleId: v.id("schedules"),
    name: v.string(),
    timezone: v.string(),
  },
  handler: async (ctx, args) => {
    const profile = await requireAuthenticatedProfile(ctx);

    const schedule = await ctx.db.get(args.scheduleId);
    if (!schedule) throw new Error("Schedule not found");

    // Guard: reject if participation denied (closed or blocked)
    if (await isParticipationDenied(ctx, schedule, profile._id)) {
      return null;
    }

    // Get effective current slots
    const slots = await getEffectiveSlots(
      ctx,
      schedule,
      profile._id,
      args.timezone
    );

    // Remove existing link if any (without copying back)
    const existingLink = await ctx.db
      .query("availabilityLinks")
      .withIndex("by_schedule_profile", (q) =>
        q.eq("scheduleId", args.scheduleId).eq("profileId", profile._id)
      )
      .unique();
    if (existingLink) {
      await ctx.db.delete(existingLink._id);
    }

    // Delete non-exception selections (they'll be served by the saved availability)
    await deleteRecurringSelectionsBatch(
      ctx,
      args.scheduleId,
      profile._id,
      null
    );

    // Create saved availability
    const savedAvailId = await ctx.db.insert("savedAvailabilities", {
      profileId: profile._id,
      name: args.name,
      timezone: args.timezone,
      slots,
    });

    // Create link
    await ctx.db.insert("availabilityLinks", {
      savedAvailabilityId: savedAvailId,
      scheduleId: args.scheduleId,
      profileId: profile._id,
    });

    return savedAvailId;
  },
});

// Save/overwrite the default availability from current schedule and link it
export const saveOverwriteDefaultAndLink = mutation({
  args: {
    scheduleId: v.id("schedules"),
    timezone: v.string(),
  },
  handler: async (ctx, args) => {
    const profile = await requireAuthenticatedProfile(ctx);

    const schedule = await ctx.db.get(args.scheduleId);
    if (!schedule) throw new Error("Schedule not found");

    // Guard: reject if participation denied (closed or blocked)
    if (await isParticipationDenied(ctx, schedule, profile._id)) {
      return null;
    }

    // Get effective current slots
    const slots = await getEffectiveSlots(
      ctx,
      schedule,
      profile._id,
      args.timezone
    );

    // Remove existing link if any (without copying back)
    const existingLink = await ctx.db
      .query("availabilityLinks")
      .withIndex("by_schedule_profile", (q) =>
        q.eq("scheduleId", args.scheduleId).eq("profileId", profile._id)
      )
      .unique();
    if (existingLink) {
      await ctx.db.delete(existingLink._id);
    }

    // Delete non-exception selections
    await deleteRecurringSelectionsBatch(
      ctx,
      args.scheduleId,
      profile._id,
      null
    );

    // Find or create default availability
    const allSaved = await ctx.db
      .query("savedAvailabilities")
      .withIndex("by_profileId", (q) => q.eq("profileId", profile._id))
      .collect();
    const existingDefault = allSaved.find((s) => s.isDefault === true);

    let savedAvailId: Id<"savedAvailabilities">;
    if (existingDefault) {
      await ctx.db.patch(existingDefault._id, {
        slots,
        timezone: args.timezone,
      });
      savedAvailId = existingDefault._id;
    } else {
      savedAvailId = await ctx.db.insert("savedAvailabilities", {
        profileId: profile._id,
        name: "Default",
        isDefault: true,
        timezone: args.timezone,
        slots,
      });
    }

    // Create link
    await ctx.db.insert("availabilityLinks", {
      savedAvailabilityId: savedAvailId,
      scheduleId: args.scheduleId,
      profileId: profile._id,
    });

    return savedAvailId;
  },
});

// Apply (link) an existing saved availability to a schedule
export const applyToSchedule = mutation({
  args: {
    savedAvailabilityId: v.id("savedAvailabilities"),
    scheduleId: v.id("schedules"),
  },
  handler: async (ctx, args) => {
    const profile = await requireAuthenticatedProfile(ctx);
    const savedAvailability = await requireOwnedSavedAvailability(
      ctx,
      args.savedAvailabilityId,
      profile._id
    );

    const schedule = await ctx.db.get(args.scheduleId);
    if (!schedule) throw new Error("Schedule not found");

    // Guard: reject if participation denied (closed or blocked)
    if (await isParticipationDenied(ctx, schedule, profile._id)) {
      return;
    }

    // Remove existing link if any
    const existingLink = await ctx.db
      .query("availabilityLinks")
      .withIndex("by_schedule_profile", (q) =>
        q.eq("scheduleId", args.scheduleId).eq("profileId", profile._id)
      )
      .unique();
    if (existingLink) {
      await ctx.db.delete(existingLink._id);
    }

    if (schedule.type === "one-off") {
      await applyToOneOffSchedule(ctx, schedule, savedAvailability);
      return;
    }

    // Delete non-exception selections (replaced by saved availability)
    await deleteRecurringSelectionsBatch(
      ctx,
      args.scheduleId,
      profile._id,
      null
    );

    // Create link
    await ctx.db.insert("availabilityLinks", {
      savedAvailabilityId: args.savedAvailabilityId,
      scheduleId: args.scheduleId,
      profileId: profile._id,
    });
  },
});

// Unlink a saved availability from a schedule (copies slots back to selections)
export const unlinkFromSchedule = mutation({
  args: {
    scheduleId: v.id("schedules"),
  },
  handler: async (ctx, args) => {
    const profile = await requireAuthenticatedProfile(ctx);

    const link = await ctx.db
      .query("availabilityLinks")
      .withIndex("by_schedule_profile", (q) =>
        q.eq("scheduleId", args.scheduleId).eq("profileId", profile._id)
      )
      .unique();

    if (!link) return;

    // Get the saved availability to copy slots back
    const savedAvail = await requireOwnedSavedAvailability(
      ctx,
      link.savedAvailabilityId,
      profile._id
    );

    await copySlotsToSelections(ctx, args.scheduleId, profile._id, savedAvail);

    // Delete the link
    await ctx.db.delete(link._id);
  },
});

// Unlink from all schedules a page at a time, copying slots back. The saved
// availability is only removed once every link has been processed, so the
// continuation can still read its slots.
async function processDeleteSavedBatch(
  ctx: MutationCtx,
  savedAvailabilityId: Id<"savedAvailabilities">,
  profileId: Id<"userProfiles">,
  cursor: string | null
) {
  const savedAvail = await ctx.db.get(savedAvailabilityId);
  if (!savedAvail || !sameProfile(savedAvail.profileId, profileId)) return;

  const page = await ctx.db
    .query("availabilityLinks")
    .withIndex("by_savedAvailability", (q) =>
      q.eq("savedAvailabilityId", savedAvailabilityId)
    )
    .paginate({ numItems: AVAILABILITY_LINK_BATCH_SIZE, cursor });

  for (const link of page.page) {
    if (sameProfile(link.profileId, profileId)) {
      await copySlotsToSelections(ctx, link.scheduleId, profileId, savedAvail);
    }
    await ctx.db.delete(link._id);
  }

  if (!page.isDone) {
    await ctx.scheduler.runAfter(
      0,
      internal.savedAvailabilities.continueDeleteSaved,
      { savedAvailabilityId, profileId, cursor: page.continueCursor }
    );
    return;
  }

  await ctx.db.delete(savedAvailabilityId);
}

export const continueDeleteSaved = internalMutation({
  args: {
    savedAvailabilityId: v.id("savedAvailabilities"),
    profileId: v.id("userProfiles"),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    await processDeleteSavedBatch(
      ctx,
      args.savedAvailabilityId,
      args.profileId,
      args.cursor
    );
  },
});

// Delete a saved availability (unlinks from all schedules, copying slots back)
export const deleteSaved = mutation({
  args: {
    savedAvailabilityId: v.id("savedAvailabilities"),
  },
  handler: async (ctx, args) => {
    const profile = await requireAuthenticatedProfile(ctx);
    await requireOwnedSavedAvailability(
      ctx,
      args.savedAvailabilityId,
      profile._id
    );

    await processDeleteSavedBatch(
      ctx,
      args.savedAvailabilityId,
      profile._id,
      null
    );
  },
});

// Rename a saved availability
export const renameSaved = mutation({
  args: {
    savedAvailabilityId: v.id("savedAvailabilities"),
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const profile = await requireAuthenticatedProfile(ctx);
    await requireOwnedSavedAvailability(
      ctx,
      args.savedAvailabilityId,
      profile._id
    );

    await ctx.db.patch(args.savedAvailabilityId, { name: args.name });
  },
});
