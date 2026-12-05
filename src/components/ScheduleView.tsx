import { DEFAULT_WEEK_START_DAY } from "../../shared/weekStart";
import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import { useParams } from "react-router";
import { useQuery, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useWhenAuth } from "../lib/authClient";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import { Header } from "./Header";
import { WeeklyGrid, type SelectMode } from "./WeeklyGrid";
import { DisplayNamePrompt } from "./DisplayNamePrompt";
import { ClearConfirmModal } from "./ClearConfirmModal";
import { AvailabilitiesMenu } from "./AvailabilitiesMenu";
import { ApplyAvailabilityModal } from "./ApplyAvailabilityModal";
import { SaveAvailabilityModal } from "./SaveAvailabilityModal";
import { ManageSavedAvailabilitiesModal } from "./ManageSavedAvailabilitiesModal";
import { EditScheduleModal } from "./EditScheduleModal";
import { ParticipantsMenu } from "./ParticipantsMenu";
import { DiscordLinkButton } from "./DiscordLinkButton";
import { ScheduleOptionsMenu } from "./ScheduleOptionsMenu";
import { ScheduleSummaryModal } from "./ScheduleSummaryModal";
import { useAnonymousUser } from "../hooks/useAnonymousUser";
import { useTimezone } from "../hooks/useTimezone";
import { useToast } from "../hooks/useToast";
import { getLockedScheduleDays } from "../lib/scheduleSummary";
import {
  convertCellToTimezone,
  detectTimezone,
  getWeekDates,
  generateTimeSlots,
} from "../lib/timezone";
import { DateTime } from "luxon";
import { cx } from "../lib/classes";
import styles from "../styles/app.module.css";

type AllowMode = "auto" | "allow" | "dont-allow";
type CreatorMode = "limit" | "nominate" | "lock" | null;
const SELECT_MODE_STORAGE_KEY = "when_select_mode";
const mobileScheduleQuery = globalThis.matchMedia?.("(max-width: 760px)");

function subscribeToMobileSchedule(onChange: () => void) {
  mobileScheduleQuery?.addEventListener("change", onChange);
  return () => mobileScheduleQuery?.removeEventListener("change", onChange);
}

function getMobileScheduleSnapshot() {
  return mobileScheduleQuery?.matches ?? false;
}

function readViewedWeeks(storageKey: string): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(stored) ? stored.filter((week) => typeof week === "string") : [];
  } catch {
    return [];
  }
}

function formatLockedWindow({ start, end }: { start: DateTime; end: DateTime }) {
  const format = start.offset !== end.offset ||
    start.getPossibleOffsets().length > 1 || end.getPossibleOffsets().length > 1
    ? DateTime.TIME_WITH_SHORT_OFFSET
    : DateTime.TIME_SIMPLE;
  return `${start.toLocaleString(format)}–${end.toLocaleString(format)}`;
}

export function ScheduleView() {
  const { id } = useParams<{ id: string }>();
  return <SchedulePage key={id} id={id} />;
}

function SchedulePage({ id }: { id: string | undefined }) {
  const isMobile = useSyncExternalStore(subscribeToMobileSchedule, getMobileScheduleSnapshot);
  const mobileMenuRef = useRef<HTMLElement>(null);
  const scheduleScrollRef = useRef<HTMLDivElement>(null);
  const { isAuthenticated } = useWhenAuth();
  const { showToast } = useToast();
  const { anonymousClaim, displayName, setDisplayName, hasInteracted } =
    useAnonymousUser();

  const profile = useQuery(api.users.currentUserProfile, {
    anonymousClaim: isAuthenticated ? undefined : anonymousClaim || undefined,
  });
  const callerAnonymousClaim = isAuthenticated ? undefined : anonymousClaim || undefined;
  const currentDate = DateTime.local().toISODate() ?? "";

  const schedule = useQuery(api.schedules.get, {
    scheduleId: id as Id<"schedules">,
  });
  const viewerScheduleState = useQuery(api.schedules.getViewerScheduleState, {
    scheduleId: id as Id<"schedules">,
    anonymousClaim: callerAnonymousClaim,
    currentDate,
  });

  const { timezone } = useTimezone(profile?.timezone);

  const getOrCreateProfile = useMutation(api.users.ensureProfile);
  const setSelectionMut = useMutation(api.selections.set);
  const removeSelectionMut = useMutation(api.selections.remove);
  const batchSetMut = useMutation(api.selections.batchSet);
  const setDisallowedSlots = useMutation(api.schedules.setDisallowedSlots);
  const setLockedSlots = useMutation(api.schedules.setLockedSlots);
  const clearDisallowedSlots = useMutation(api.schedules.clearDisallowedSlots);
  const clearLockedSlots = useMutation(api.schedules.clearLockedSlots);
  const clearSelections = useMutation(api.selections.clearForProfile);
  const setAcceptParticipation = useMutation(api.schedules.setAcceptParticipation);
  const setDisallowCantDo = useMutation(api.schedules.setDisallowCantDo);
  const setAnyoneCanLock = useMutation(api.schedules.setAnyoneCanLock);
  const addLockEditor = useMutation(api.schedules.addLockEditor);
  const removeLockEditor = useMutation(api.schedules.removeLockEditor);
  const removeParticipant = useMutation(api.schedules.removeParticipant);
  const blockParticipant = useMutation(api.schedules.blockParticipant);
  const setArchived = useMutation(api.schedules.setArchived);

  const [selectMode, setSelectMode] = useState<SelectMode>(() => {
    try {
      return localStorage.getItem(SELECT_MODE_STORAGE_KEY) === "true" ? "select" : "auto";
    } catch {
      return "auto";
    }
  });
  useEffect(() => {
    try {
      if (selectMode === "select") {
        localStorage.setItem(SELECT_MODE_STORAGE_KEY, "true");
      } else {
        localStorage.removeItem(SELECT_MODE_STORAGE_KEY);
      }
    } catch {
      // The mode still works for this visit if browser storage is unavailable.
    }
  }, [selectMode]);
  const activeSelectMode =
    schedule?.disallowCantDo && selectMode === "cant-do" ? "auto" : selectMode;
  const [allowMode, setAllowMode] = useState<AllowMode>("auto");
  const [creatorMode, setCreatorMode] = useState<CreatorMode>(null);
  const [selectedWeekOffset, setWeekOffset] = useState<number | null>(null);
  const viewedWeeksKey = `when_viewed_schedule_weeks:${id}`;
  const [viewedWeeks, setViewedWeeks] = useState(() => new Set(readViewedWeeks(viewedWeeksKey)));
  const [hasName, setHasName] = useState(false);
  const [showClearModal, setShowClearModal] = useState(false);
  const [showApplyModal, setShowApplyModal] = useState(false);
  const [showSaveNewModal, setShowSaveNewModal] = useState(false);
  const [showManageModal, setShowManageModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showSummaryModal, setShowSummaryModal] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [editingProfileId, setEditingProfileId] = useState<Id<"userProfiles"> | null>(null);

  // Saved availabilities (only for SSO users)
  const isSsoUser = profile?.authType === "sso";
  const savedAvailabilities = useQuery(
    api.savedAvailabilities.listForProfile,
    isSsoUser && profile?._id ? {} : "skip"
  );

  // Availability link mutations
  const applyToScheduleMut = useMutation(api.savedAvailabilities.applyToSchedule);
  const saveFromOneOffWeekMut = useMutation(api.savedAvailabilities.saveFromOneOffWeek);
  const saveNewAndLinkMut = useMutation(api.savedAvailabilities.saveNewAndLink);
  const saveOverwriteDefaultMut = useMutation(api.savedAvailabilities.saveOverwriteDefaultAndLink);
  const unlinkFromScheduleMut = useMutation(api.savedAvailabilities.unlinkFromSchedule);

  // Derive current link from schedule data
  const profileIdStr = profile?._id ? String(profile._id) : null;
  const currentLink = schedule?.availabilityLinks?.find(
    (l: any) => String(l.profileId) === profileIdStr
  ) ?? null;

  // Check if current user is the creator
  const isCreator = profile && schedule
    ? schedule.creatorProfileId === profile._id
    : false;

  // Check if user can lock (creator, promoted lock editor, or anyone if toggle is on)
  const canLock = profile && schedule
    ? isCreator
      || !!schedule.anyoneCanLock
      || !!(schedule.lockEditors as string[] | undefined)?.includes(profile._id as string)
    : false;

  // Default to "nominate" mode for creators
  useEffect(() => {
    if (isCreator && creatorMode === null) {
      setCreatorMode("nominate");
    }
  }, [isCreator, creatorMode]);

  // Check if user is blocked from this schedule
  const isBlocked = !isCreator && profile && schedule?.blockedProfileIds?.includes(profile._id as string);

  // Check if participation is closed for non-creators
  const isParticipationClosed = !isCreator && schedule?.acceptParticipation === false;

  // Determine if user can interact with the grid
  const canInteract =
    ((isAuthenticated && !!profile) || (hasInteracted && !!profile) || hasName)
    && !isBlocked
    && !isParticipationClosed;

  const now = DateTime.now().setZone(timezone);
  const weekStartDay = profile?.weekStartDay ?? DEFAULT_WEEK_START_DAY;
  const startDate = schedule?.type === "one-off" ? schedule.dateRangeStart : schedule?.recurringStartDate;
  const minDate = startDate
    ? DateTime.fromISO(startDate, { zone: schedule?.creatorTimezone }).startOf("day").setZone(timezone)
    : null;
  const openingWeekOffset = schedule?.type === "one-off" && minDate && minDate > now
    ? Math.floor(minDate.diff(getWeekDates(now, weekStartDay)[0].startOf("day"), "weeks").weeks)
    : 0;
  const weekOffset = selectedWeekOffset ?? openingWeekOffset;
  const referenceDate = now.plus({ weeks: weekOffset });
  const weekDates = getWeekDates(referenceDate, weekStartDay);
  const viewedWeek = weekDates[0].toISODate();

  useEffect(() => {
    if (schedule?.type !== "one-off" || !viewedWeek || viewedWeeks.has(viewedWeek)) return;

    const updatedWeeks = new Set([...viewedWeeks, ...readViewedWeeks(viewedWeeksKey), viewedWeek]);
    setViewedWeeks(updatedWeeks);
    try {
      localStorage.setItem(viewedWeeksKey, JSON.stringify([...updatedWeeks]));
    } catch {
      // Visits are still remembered while this schedule is open.
    }
  }, [schedule?.type, viewedWeek, viewedWeeks, viewedWeeksKey]);

  useEffect(() => {
    if (hasInteracted || isAuthenticated) {
      setHasName(true);
    } else {
      // Reset when user logs out (isAuthenticated becomes false and
      // anonymous identity was already cleared during the auth flow)
      setHasName(false);
    }
  }, [hasInteracted, isAuthenticated]);

  const reportFailure = useCallback(
    (message: string, err: unknown) => {
      console.error(message, err);
      showToast(message, "error");
    },
    [showToast]
  );

  // The grid only becomes interactive once the profile exists: selections are
  // stored against it, so claiming the name first would silently drop clicks.
  const handleDisplayNameSubmit = useCallback(
    async (name: string) => {
      try {
        if (!profile) {
          await getOrCreateProfile({
            anonymousClaim,
            displayName: name,
            timezone: timezone || detectTimezone(),
          });
        }
        setDisplayName(name);
        setHasName(true);
      } catch (err) {
        reportFailure("Couldn't save your name. Please try again.", err);
      }
    },
    [
      anonymousClaim,
      getOrCreateProfile,
      profile,
      reportFailure,
      setDisplayName,
      timezone,
    ]
  );

  // The effective profile for selections: either the user being edited or the current user
  const effectiveProfileId = editingProfileId ?? profile?._id ?? null;
  const selectionTimezone = editingProfileId
    ? schedule?.profiles?.find((participant: { _id: string }) =>
        participant._id === editingProfileId
      )?.timezone ?? timezone
    : currentLink?.savedAvailabilityTimezone ?? timezone;

  // The three grid handlers below let rejections propagate: WeeklyGrid awaits
  // them and reports the failure with the interaction that caused it.
  const handleCellChange = useCallback(
    async (
      dayKey: string,
      timeSlot: string,
      state: "can-do" | "cant-do" | "maybe" | "blank",
      isException?: boolean,
      exceptionDate?: string,
      storageTimezone?: string,
      scheduleDayKey?: string,
      scheduleTimeSlot?: string
    ) => {
      if (!effectiveProfileId) return;
      const cellTimezone = storageTimezone ?? selectionTimezone;

      if (state === "blank") {
        await removeSelectionMut({
          scheduleId: id as Id<"schedules">,
          profileId: effectiveProfileId,
          dayKey,
          timeSlot,
          isException,
          exceptionDate,
          timezone: cellTimezone,
          scheduleDayKey,
          scheduleTimeSlot,
          anonymousClaim: callerAnonymousClaim,
        });
      } else {
        await setSelectionMut({
          scheduleId: id as Id<"schedules">,
          profileId: effectiveProfileId,
          dayKey,
          timeSlot,
          timezone: cellTimezone,
          state,
          isException,
          exceptionDate,
          scheduleDayKey,
          scheduleTimeSlot,
          anonymousClaim: callerAnonymousClaim,
        });
      }
    },
    [
      id,
      effectiveProfileId,
      callerAnonymousClaim,
      selectionTimezone,
      setSelectionMut,
      removeSelectionMut,
    ]
  );

  const handleBatchChange = useCallback(
    async (
      cells: {
        dayKey: string;
        timeSlot: string;
        state: "can-do" | "cant-do" | "maybe" | "blank";
        isException?: boolean;
        exceptionDate?: string;
        timezone?: string;
        scheduleDayKey?: string;
        scheduleTimeSlot?: string;
      }[]
    ) => {
      if (!effectiveProfileId) return;

      await batchSetMut({
        scheduleId: id as Id<"schedules">,
        profileId: effectiveProfileId,
        timezone: selectionTimezone,
        selections: cells,
        anonymousClaim: callerAnonymousClaim,
      });
    },
    [
      id,
      effectiveProfileId,
      callerAnonymousClaim,
      selectionTimezone,
      batchSetMut,
    ]
  );

  const handleCreatorSlotChange = useCallback(
    async (slots: { dayKey: string; timeSlot: string }[]) => {
      if (!schedule) return;

      if (isCreator && creatorMode === "limit") {
        await setDisallowedSlots({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
          slots,
        });
      } else if (canLock && creatorMode === "lock") {
        await setLockedSlots({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
          slots,
        });
      }
    },
    [isCreator, canLock, schedule, callerAnonymousClaim, creatorMode, setDisallowedSlots, setLockedSlots]
  );

  // Availability handlers
  const handleApplyAvailability = useCallback(
    async (savedAvailabilityId: Id<"savedAvailabilities">) => {
      if (!profile || !schedule) return false;
      try {
        await applyToScheduleMut({
          savedAvailabilityId,
          scheduleId: schedule._id,
        });
        return true;
      } catch (err) {
        const message = err instanceof ConvexError && typeof err.data === "string"
          ? err.data
          : "Couldn't apply that availability.";
        reportFailure(message, err);
        return false;
      }
    },
    [profile, schedule, applyToScheduleMut, reportFailure]
  );

  const handleSaveOverwriteDefault = useCallback(async () => {
    if (!profile || !schedule) return;
    try {
      await saveOverwriteDefaultMut({
        scheduleId: schedule._id,
        timezone,
      });
    } catch (err) {
      reportFailure("Couldn't save your availability.", err);
    }
  }, [profile, schedule, timezone, saveOverwriteDefaultMut, reportFailure]);

  const handleSaveNew = useCallback(
    async (name: string) => {
      if (!profile || !schedule) return false;
      try {
        const args = { scheduleId: schedule._id, name, timezone };
        if (schedule.type === "one-off") {
          if (!viewedWeek) return false;
          await saveFromOneOffWeekMut({ ...args, weekStartDate: viewedWeek });
          showToast("Availability saved.", "success");
          return true;
        }
        return (await saveNewAndLinkMut(args)) !== null;
      } catch (err) {
        const message = err instanceof ConvexError && typeof err.data === "string"
          ? err.data
          : "Couldn't save your availability.";
        reportFailure(message, err);
        return false;
      }
    },
    [profile, schedule, timezone, viewedWeek, saveFromOneOffWeekMut, saveNewAndLinkMut, showToast, reportFailure]
  );

  const handleUnlink = useCallback(async () => {
    if (!profile || !schedule) return;
    try {
      await unlinkFromScheduleMut({
        scheduleId: schedule._id,
      });
    } catch (err) {
      reportFailure("Couldn't unlink that availability.", err);
    }
  }, [profile, schedule, unlinkFromScheduleMut, reportFailure]);

  // Participant management handlers (creator only)
  const handleToggleAcceptParticipation = useCallback(
    async (accept: boolean) => {
      if (!schedule) return;
      try {
        await setAcceptParticipation({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
          acceptParticipation: accept,
        });
      } catch (err) {
        reportFailure("Couldn't update participation settings.", err);
      }
    },
    [schedule, callerAnonymousClaim, setAcceptParticipation, reportFailure]
  );

  const handleToggleAnyoneCanLock = useCallback(
    async (enabled: boolean) => {
      if (!schedule) return;
      try {
        await setAnyoneCanLock({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
          anyoneCanLock: enabled,
        });
      } catch (err) {
        reportFailure("Couldn't update lock permissions.", err);
      }
    },
    [schedule, callerAnonymousClaim, setAnyoneCanLock, reportFailure]
  );

  const handleToggleAllowCantDo = useCallback(
    async (allow: boolean) => {
      if (!schedule) return;
      try {
        await setDisallowCantDo({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
          disallowCantDo: !allow,
        });
      } catch (err) {
        const message = err instanceof ConvexError && typeof err.data === "string"
          ? err.data
          : "Couldn't update Can't Do settings.";
        reportFailure(message, err);
      }
    },
    [schedule, callerAnonymousClaim, setDisallowCantDo, reportFailure]
  );

  const handlePromoteLockEditor = useCallback(
    async (profileId: Id<"userProfiles">) => {
      if (!schedule) return;
      try {
        await addLockEditor({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
          profileId,
        });
      } catch (err) {
        reportFailure("Couldn't update lock permissions.", err);
      }
    },
    [schedule, callerAnonymousClaim, addLockEditor, reportFailure]
  );

  const handleDemoteLockEditor = useCallback(
    async (profileId: Id<"userProfiles">) => {
      if (!schedule) return;
      try {
        await removeLockEditor({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
          profileId,
        });
      } catch (err) {
        reportFailure("Couldn't update lock permissions.", err);
      }
    },
    [schedule, callerAnonymousClaim, removeLockEditor, reportFailure]
  );

  const handleDeleteParticipant = useCallback(
    async (profileId: Id<"userProfiles">) => {
      if (!schedule) return;
      // If we're currently editing this user, stop
      if (editingProfileId === profileId) {
        setEditingProfileId(null);
      }
      try {
        await removeParticipant({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
          profileId,
        });
      } catch (err) {
        reportFailure("Couldn't remove that participant.", err);
      }
    },
    [
      schedule,
      callerAnonymousClaim,
      editingProfileId,
      removeParticipant,
      reportFailure,
    ]
  );

  const handleBlockParticipant = useCallback(
    async (profileId: Id<"userProfiles">) => {
      if (!schedule) return;
      // If we're currently editing this user, stop
      if (editingProfileId === profileId) {
        setEditingProfileId(null);
      }
      try {
        await blockParticipant({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
          profileId,
        });
      } catch (err) {
        reportFailure("Couldn't block that participant.", err);
      }
    },
    [
      schedule,
      callerAnonymousClaim,
      editingProfileId,
      blockParticipant,
      reportFailure,
    ]
  );

  const handleEditParticipant = useCallback(
    (profileId: Id<"userProfiles">) => {
      setEditingProfileId(profileId);
      // Switch to nominate mode so the creator can make selections
      setCreatorMode("nominate");
    },
    []
  );

  const handleStopEditingParticipant = useCallback(() => {
    setEditingProfileId(null);
  }, []);

  const handleToggleArchive = useCallback(async () => {
    if (
      !schedule ||
      !viewerScheduleState?.canArchive ||
      viewerScheduleState.isExpired
    ) {
      return;
    }

    setIsArchiving(true);
    try {
      await setArchived({
        scheduleId: schedule._id,
        anonymousClaim: callerAnonymousClaim,
        archived: !viewerScheduleState.isManuallyArchived,
      });
    } catch (err) {
      reportFailure("Couldn't update the archive state.", err);
    } finally {
      setIsArchiving(false);
    }
  }, [
    callerAnonymousClaim,
    reportFailure,
    schedule,
    setArchived,
    viewerScheduleState,
  ]);

  // Clear modal content based on role and creator mode
  const getClearModalContent = () => {
    if (canLock && creatorMode === "lock") {
      return {
        title: "Clear Locked Times",
        message:
          "Are you sure you want to clear all locked-in times? The schedule will be unlocked.",
      };
    }
    if (!isCreator) {
      return {
        title: "Clear Nominations",
        message:
          "Are you sure you want to clear all your nominations for this schedule? This cannot be undone.",
      };
    }
    switch (creatorMode) {
      case "limit":
        return {
          title: "Clear Allow/Disallow Settings",
          message:
            "Are you sure you want to clear all allow/disallow time settings? All time slots will become allowed again.",
        };
      case "nominate":
        return {
          title: "Clear Nominations",
          message:
            "Are you sure you want to clear all your nominations for this schedule? This cannot be undone.",
        };
      default:
        return {
          title: "Clear",
          message: "Are you sure you want to clear?",
        };
    }
  };

  const handleClear = useCallback(async () => {
    if (!profile || !schedule) return;

    try {
      if (canLock && creatorMode === "lock") {
        await clearLockedSlots({
          scheduleId: schedule._id,
          anonymousClaim: callerAnonymousClaim,
        });
      } else if (!isCreator) {
        await clearSelections({
          scheduleId: schedule._id,
          profileId: profile._id,
          anonymousClaim: callerAnonymousClaim,
        });
      } else {
        switch (creatorMode) {
          case "limit":
            await clearDisallowedSlots({
              scheduleId: schedule._id,
              anonymousClaim: callerAnonymousClaim,
            });
            break;
          case "nominate":
            await clearSelections({
              scheduleId: schedule._id,
              profileId: profile._id,
              anonymousClaim: callerAnonymousClaim,
            });
            break;
        }
      }
    } catch (err) {
      reportFailure("Couldn't clear this schedule.", err);
    }
  }, [
    profile,
    schedule,
    isCreator,
    canLock,
    creatorMode,
    clearSelections,
    clearDisallowedSlots,
    clearLockedSlots,
    callerAnonymousClaim,
    reportFailure,
  ]);

  const handleDisallowOutsideNominations = useCallback(async () => {
    if (!schedule || !profile) return;

    const timeSlots = generateTimeSlots();

    // Build set of creator's "can-do" and "maybe" nomination keys
    const nominatedSet = new Set<string>();
    for (const sel of schedule.selections) {
      if (sel.profileId !== (profile._id as string)) continue;
      if (sel.state !== "can-do" && sel.state !== "maybe") continue;
      if (schedule.type === "recurring" && sel.isException) continue;
      const converted = convertCellToTimezone(
        schedule.type,
        sel,
        sel.timezone,
        schedule.creatorTimezone,
        referenceDate,
        profile.weekStartDay
      );
      nominatedSet.add(`${converted.dayKey}|${converted.timeSlot}`);
    }

    const disallowedSlots: { dayKey: string; timeSlot: string }[] = [];

    if (schedule.type === "recurring") {
      for (let dow = 0; dow < 7; dow++) {
        for (const ts of timeSlots) {
          if (!nominatedSet.has(`${dow}|${ts}`)) {
            disallowedSlots.push({ dayKey: String(dow), timeSlot: ts });
          }
        }
      }
    } else if (schedule.dateRangeStart && schedule.dateRangeEnd) {
      let current = DateTime.fromISO(schedule.dateRangeStart);
      const end = DateTime.fromISO(schedule.dateRangeEnd);
      while (current <= end) {
        const dateStr = current.toISODate()!;
        for (const ts of timeSlots) {
          if (!nominatedSet.has(`${dateStr}|${ts}`)) {
            disallowedSlots.push({ dayKey: dateStr, timeSlot: ts });
          }
        }
        current = current.plus({ days: 1 });
      }
    }

    try {
      await setDisallowedSlots({
        scheduleId: schedule._id,
        anonymousClaim: callerAnonymousClaim,
        slots: disallowedSlots,
      });
    } catch (err) {
      reportFailure("Couldn't update the allowed times.", err);
    }
  }, [
    schedule,
    profile,
    callerAnonymousClaim,
    referenceDate,
    setDisallowedSlots,
    reportFailure,
  ]);

  if (!schedule) {
    return (
      <div className={cx(styles.appShell, styles.scheduleShell)}>
        <Header />
        <div className={styles.emptyState}>
          {schedule === null ? "Schedule not found." : "Loading..."}
        </div>
      </div>
    );
  }

  const maxDate = schedule.type === "one-off" && schedule.dateRangeEnd
    ? DateTime.fromISO(schedule.dateRangeEnd, { zone: schedule.creatorTimezone }).endOf("day").setZone(timezone)
    : null;
  const nextWeekStart = getWeekDates(referenceDate.plus({ weeks: 1 }), weekStartDay)[0].toISODate()!;
  const canGoForward = !maxDate || nextWeekStart <= maxDate.toISODate()!;
  const highlightNextWeek =
    weekOffset >= 0 &&
    maxDate !== null &&
    canGoForward &&
    !viewedWeeks.has(nextWeekStart);

  // Check if we can navigate backward (prev week has any overlap with date range)
  const canGoBack = () => {
    if (!minDate) return true;
    const prevWeekDates = getWeekDates(referenceDate.minus({ weeks: 1 }), weekStartDay);
    const prevWeekEnd = prevWeekDates[6]; // Last day of previous week
    return prevWeekEnd.toISODate()! >= minDate.toISODate()!;
  };

  const handleWeekBack = () => {
    if (canGoBack()) {
      setWeekOffset(weekOffset - 1);
    }
  };

  const handleWeekForward = () => {
    if (canGoForward) {
      setWeekOffset(weekOffset + 1);
    }
  };

  const inLimitMode = isCreator && creatorMode === "limit";
  const applyOptions = inLimitMode
    ? [
        { value: "auto", label: "Auto", description: "Toggle whether the clicked or dragged region is allowed, based on the starting cell." },
        { value: "allow", label: "Allow", description: "Allow nominations in every cell you click or drag over." },
        { value: "dont-allow", label: "Don't Allow", description: "Disallow nominations in every cell you click or drag over." },
      ]
    : [
        { value: "auto", label: "Auto", description: "Apply the next availability in the starting cell's cycle to the entire clicked or dragged region." },
        { value: "can-do", label: "Can Do", description: "Set the clicked or dragged region to Can Do." },
        ...(!schedule.disallowCantDo
          ? [{ value: "cant-do", label: "Can't Do", description: "Set the clicked or dragged region to Can't Do." }]
          : []),
        { value: "maybe", label: "Maybe", description: "Set the clicked or dragged region to Maybe." },
        { value: "blank", label: "Clear", description: "Clear availability in the clicked or dragged region." },
        {
          value: "select",
          label: "Select mode",
          description: `Select cells without changing availability. Use the popup buttons or A = Can Do, ${schedule.disallowCantDo ? "" : "S = Can't Do, "}D = Maybe, F = Blank. The region stays selected after applying; repeat the last hotkey or press Esc to deselect.`,
        },
      ];
  const applyHelp = applyOptions.map(({ label, description }) => `${label}: ${description}`).join("\n\n");
  const lockedDays = getLockedScheduleDays(schedule, referenceDate, weekStartDay);
  const showDisplayNamePrompt = !canInteract && !isAuthenticated && !isBlocked && !isParticipationClosed;

  const scheduleMeta = (
    <div className={styles.scheduleMeta}>
      <span className={cx(
        styles.badge,
        schedule.type === "one-off" ? styles.badgeOneOff : styles.badgeRecurring,
      )}>
        {schedule.type === "one-off" ? "One-off" : "Recurring"}
      </span>
      <span className={styles.faintText}>by {schedule.creatorName}</span>
    </div>
  );
  const scheduleDescription = schedule.description && (
    <p className={styles.subtleText}>{schedule.description}</p>
  );

  const closeMobileMenu = () => mobileMenuRef.current?.hidePopover();
  const summaryAction = (
    <button
      type="button"
      onClick={() => {
        closeMobileMenu();
        setShowSummaryModal(true);
      }}
      className={styles.buttonSecondarySmall}
      aria-haspopup="dialog"
    >
      Summary
    </button>
  );
  const scheduleOptions = isCreator && (
    <ScheduleOptionsMenu
      acceptParticipation={schedule.acceptParticipation !== false}
      allowCantDo={!schedule.disallowCantDo}
      anyoneCanLock={!!schedule.anyoneCanLock}
      onDisallowOutsideNominations={handleDisallowOutsideNominations}
      onToggleAcceptParticipation={handleToggleAcceptParticipation}
      onToggleAllowCantDo={handleToggleAllowCantDo}
      onToggleAnyoneCanLock={handleToggleAnyoneCanLock}
      onEditSchedule={() => {
        closeMobileMenu();
        setShowEditModal(true);
      }}
      discordLinkAction={
        <DiscordLinkButton
          scheduleId={schedule._id}
          scheduleType={schedule.type}
          profileId={profile?._id ?? null}
          anonymousClaim={callerAnonymousClaim}
          isCreator
          linkButtonClassName={cx(styles.menuItem, styles.menuItemWithIcon)}
        />
      }
    />
  );
  const participantProfiles = (schedule.profiles ?? []).filter(
    (participant) => participant._id !== schedule.creatorProfileId,
  );
  const participantsMenu = isCreator && participantProfiles.length > 0 && (
    <ParticipantsMenu
      triggerLabel={isMobile ? "Users" : undefined}
      participants={participantProfiles}
      availabilityLinks={schedule.availabilityLinks ?? []}
      lockEditors={schedule.lockEditors ?? []}
      editingProfileId={editingProfileId}
      onEditUser={(profileId) => {
        closeMobileMenu();
        handleEditParticipant(profileId);
      }}
      onStopEditing={() => {
        closeMobileMenu();
        handleStopEditingParticipant();
      }}
      onDeleteUser={handleDeleteParticipant}
      onBlockUser={handleBlockParticipant}
      onPromoteLockEditor={handlePromoteLockEditor}
      onDemoteLockEditor={handleDemoteLockEditor}
    />
  );
  const availabilitiesMenu = isSsoUser && profile && canInteract && (
    <AvailabilitiesMenu
      triggerLabel={isMobile ? "Availabilities" : undefined}
      scheduleType={schedule.type}
      weekOffset={weekOffset}
      isSsoUser={isSsoUser}
      profileId={profile._id}
      savedAvailabilities={savedAvailabilities ?? []}
      currentLink={currentLink}
      onApply={(savedAvailabilityId) => {
        closeMobileMenu();
        if (savedAvailabilityId) {
          void handleApplyAvailability(savedAvailabilityId);
        } else {
          setShowApplyModal(true);
        }
      }}
      onSaveOverwriteDefault={handleSaveOverwriteDefault}
      onSaveNew={() => {
        closeMobileMenu();
        setShowSaveNewModal(true);
      }}
      onUnlink={handleUnlink}
      onManage={() => {
        closeMobileMenu();
        setShowManageModal(true);
      }}
    />
  );
  const archiveAction = !isCreator && viewerScheduleState?.canArchive && (
    <button
      type="button"
      onClick={handleToggleArchive}
      disabled={isArchiving || viewerScheduleState.isExpired}
      className={styles.buttonSecondarySmall}
      title={
        viewerScheduleState.isExpired
          ? "This one-off schedule is archived because its date window has ended."
          : undefined
      }
    >
      {isArchiving
        ? "Updating..."
        : viewerScheduleState.isExpired
          ? "Archived (ended)"
          : viewerScheduleState.isManuallyArchived
            ? "Unarchive"
            : "Archive"}
    </button>
  );

  const scheduleControls = (
    <div className={styles.scheduleControls}>
      {/* Schedule Header */}
      <div className={styles.scheduleHeader}>
        <div className={cx(
          styles.scheduleHeaderRow,
          lockedDays.length > 0 && styles.scheduleHeaderWithLocks,
        )}>
          {!isMobile && (
            <div>
              <div className={styles.scheduleTitleRow}>
                <h1 className={styles.scheduleTitle}>{schedule.title}</h1>
                {scheduleMeta}
              </div>
              {scheduleDescription}
            </div>
          )}
          {lockedDays.length > 0 && (
            <section className={styles.lockedTimes} aria-label="Locked-in times">
              <ul className={styles.lockedTimesList}>
                {lockedDays.map(({ date, windows }) => (
                  <li key={date.toISODate()}>
                    <strong>
                      {schedule.type === "one-off"
                        ? date.toLocaleString(DateTime.DATE_MED_WITH_WEEKDAY)
                        : date.weekdayLong}
                    </strong>
                    {" · "}{windows.map(formatLockedWindow).join(", ")}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className={styles.creatorActions}>
            <span className={styles.faintText}>
              My timezone: {timezone}
            </span>
            {!isMobile && (
              <div className={styles.creatorActionRow}>
                {summaryAction}
                {scheduleOptions}
                {archiveAction}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Editing another user banner */}
      {editingProfileId && (() => {
        const editingUser = (schedule.profiles || []).find(
          (p: any) => p._id === editingProfileId
        );
        return editingUser ? (
          <div className={cx(styles.panel, styles.panelWarning, styles.spaceBottomMedium)}>
            <p className={styles.warningText}>
              You are editing <strong>{editingUser.displayName}</strong>&apos;s availability.{" "}
              <button
                onClick={handleStopEditingParticipant}
                className={styles.warningTextButton}
              >
                Stop editing
              </button>
            </p>
          </div>
        ) : null;
      })()}

      {/* Participation closed banner (non-creators) */}
      {!isCreator && schedule.acceptParticipation === false && (
        <div className={cx(styles.panel, styles.panelDanger, styles.spaceBottomMedium)}>
          <p className={styles.errorText}>
            The creator has closed participation for this schedule. You cannot make changes to your availability.
          </p>
        </div>
      )}

      {/* Blocked user banner */}
      {!isCreator && profile && schedule.blockedProfileIds?.includes(profile._id as string) && (
        <div className={cx(styles.panel, styles.panelDanger, styles.spaceBottomMedium)}>
          <p className={styles.errorText}>
            You have been blocked from participating in this schedule.
          </p>
        </div>
      )}

      {/* Non-current week banner for recurring schedules */}
      {schedule.type === "recurring" && weekOffset !== 0 && (
        <div className={cx(styles.panel, styles.panelWarning, styles.spaceBottomMedium)}>
          <p className={styles.warningText}>
            Nomination changes made on non-current weeks are one-off exceptions.{" "}
            <button
              onClick={() => setWeekOffset(0)}
              className={styles.warningTextButton}
            >
              Click 'Today'
            </button>{" "}
            to update nominations for recurring weeks.
          </p>
        </div>
      )}

      {/* Anonymous user prompt */}
      {showDisplayNamePrompt && (
        <DisplayNamePrompt
          currentName={displayName}
          onSubmit={handleDisplayNameSubmit}
          autoFocus={!isMobile}
        />
      )}

      {/* Controls bar */}
      <div className={styles.toolbar}>
        {/* Apply mode / Select mode */}
        <div className={styles.inlineClusterTight}>
          <label htmlFor="apply-mode" className={styles.calendarLabel} title={applyHelp}>Apply:</label>
          <select
            id="apply-mode"
            value={inLimitMode ? allowMode : activeSelectMode}
            onChange={(e) => inLimitMode
              ? setAllowMode(e.target.value as AllowMode)
              : setSelectMode(e.target.value as SelectMode)}
            className={styles.selectControl}
            title={applyHelp}
          >
            {applyOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>

        {/* Legend */}
        <div className={styles.legend}>
          <span className={styles.legendItem}>
            <span className={cx(styles.legendSwatch, styles.canDoSwatch)}></span>
            Can Do
          </span>
          {!schedule.disallowCantDo && (
            <span className={styles.legendItem}>
              <span className={cx(styles.legendSwatch, styles.cantDoSwatch)}></span>
              Can&apos;t Do
            </span>
          )}
          <span className={styles.legendItem}>
            <span className={cx(styles.legendSwatch, styles.maybeSwatch)}></span>
            Maybe
          </span>
        </div>

        {/* Creator mode buttons (radio-style) */}
        {isCreator && (
          <div className={cx(styles.inlineClusterTight, styles.toolbarSpacer)}>
            <button
              onClick={() => setCreatorMode("limit")}
              className={cx(
                styles.modeButton,
                creatorMode === "limit"
                  ? cx(styles.modeButtonActive, styles.modeLimitActive)
                  : undefined,
              )}
            >
              Allow/Disallow
            </button>
            <button
              onClick={() => setCreatorMode("nominate")}
              className={cx(
                styles.modeButton,
                creatorMode === "nominate"
                  ? cx(styles.modeButtonActive, styles.modeNominateActive)
                  : undefined,
              )}
            >
              Nominate
            </button>
            <button
              onClick={() => setCreatorMode("lock")}
              className={cx(
                styles.modeButton,
                creatorMode === "lock"
                  ? cx(styles.modeButtonActive, styles.modeLockActive)
                  : undefined,
              )}
            >
              Lock In
            </button>
          </div>
        )}

        {/* Lock In Time toggle for non-creator lock editors */}
        {!isCreator && canLock && (
          <button
            onClick={() => setCreatorMode(creatorMode === "lock" ? null : "lock")}
            className={cx(
              styles.modeButton,
              styles.toolbarSpacer,
              creatorMode === "lock"
                ? cx(styles.modeButtonActive, styles.modeLockActive)
                : undefined,
            )}
          >
            Lock In Time
          </button>
        )}

        {!isMobile && participantsMenu}
        {!isMobile && availabilitiesMenu}

        {/* Clear button */}
        {canInteract && (
          <button
            onClick={() => setShowClearModal(true)}
            className={styles.modeButtonDanger}
          >
            Clear
          </button>
        )}

        {/* Week navigation */}
        <div className={cx(styles.inlineClusterTight, styles.weekNavigation)}>
          {openingWeekOffset === 0 && weekOffset !== 0 && (
            <button
              type="button"
              onClick={() => setWeekOffset(0)}
              className={styles.buttonSecondarySmall}
            >
              Today
            </button>
          )}
          <button
            onClick={handleWeekBack}
            disabled={!canGoBack()}
            className={styles.navButton}
            title="Previous week"
            aria-label="Previous week"
          >
            <ArrowLeft className={styles.iconSm} aria-hidden="true" />
          </button>
          <span className={styles.weekRange}>
            {`${weekDates[0].toFormat("MMM d")} – ${weekDates[6].toFormat("MMM d, yyyy")}`}
          </span>
          <button
            onClick={handleWeekForward}
            disabled={!canGoForward}
            className={cx(styles.navButton, highlightNextWeek && styles.navButtonFutureWeek)}
            title="Next week"
            aria-label="Next week"
          >
            <ArrowRight className={styles.iconSm} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className={cx(styles.appShell, styles.scheduleShell)}>
      <Header
        mobileSchedule={isMobile ? {
          title: schedule.title,
          details: <>{scheduleMeta}{scheduleDescription}</>,
          actions: <>{summaryAction}{scheduleOptions}{participantsMenu}{availabilitiesMenu}{archiveAction}</>,
          menuRef: mobileMenuRef,
        } : undefined}
      />
      <main className={styles.scheduleMain}>
        {!showDisplayNamePrompt && scheduleControls}
        <div
          ref={scheduleScrollRef}
          className={styles.scheduleScroll}
          role="region"
          aria-label="Schedule grid"
          tabIndex={0}
        >
          {showDisplayNamePrompt && scheduleControls}
          <WeeklyGrid
            scrollViewportRef={scheduleScrollRef}
            schedule={schedule}
            profileId={effectiveProfileId}
            userTimezone={timezone}
            selectionTimezone={selectionTimezone}
            weekStartDay={weekStartDay}
            showDayCopyPaste={profile?.showDayCopyPaste}
            nominationHoverEnabled={profile?.nominationHoverEnabled}
            nominationHoverDistancePx={profile?.nominationHoverDistancePx}
            selectMode={activeSelectMode}
            allowMode={allowMode}
            weekOffset={weekOffset}
            canInteract={canInteract || !!editingProfileId}
            isCreator={!!isCreator}
            canLock={!!canLock}
            creatorMode={editingProfileId ? "nominate" : creatorMode}
            onCellChange={handleCellChange}
            onBatchChange={handleBatchChange}
            onCreatorSlotChange={handleCreatorSlotChange}
          />
        </div>
      </main>

      {showSummaryModal && (
        <ScheduleSummaryModal
          schedule={schedule}
          referenceDate={referenceDate}
          weekStartDay={weekStartDay}
          onClose={() => setShowSummaryModal(false)}
        />
      )}

      {/* Clear confirmation modal */}
      {showClearModal && (() => {
        const { title, message } = getClearModalContent();
        return (
          <ClearConfirmModal
            title={title}
            message={message}
            onConfirm={handleClear}
            onClose={() => setShowClearModal(false)}
          />
        );
      })()}

      {/* Apply availability modal */}
      {showApplyModal && savedAvailabilities && (
        <ApplyAvailabilityModal
          savedAvailabilities={savedAvailabilities}
          scheduleType={schedule.type}
          onApply={handleApplyAvailability}
          onManage={() => {
            setShowApplyModal(false);
            setShowManageModal(true);
          }}
          onClose={() => setShowApplyModal(false)}
        />
      )}

      {/* Save new availability modal */}
      {showSaveNewModal && (
        <SaveAvailabilityModal
          weekLabel={schedule.type === "one-off"
            ? `${weekDates[0].toFormat("MMM d")}–${weekDates[6].toFormat("MMM d, yyyy")}`
            : undefined}
          onSave={handleSaveNew}
          onClose={() => setShowSaveNewModal(false)}
        />
      )}

      {/* Manage saved availabilities modal */}
      {showManageModal && savedAvailabilities && (
        <ManageSavedAvailabilitiesModal
          savedAvailabilities={savedAvailabilities}
          onClose={() => setShowManageModal(false)}
        />
      )}

      {/* Edit schedule modal (creator only) */}
      {showEditModal && schedule && (
        <EditScheduleModal
          schedule={schedule}
          anonymousClaim={callerAnonymousClaim}
          archiveState={viewerScheduleState}
          isArchiving={isArchiving}
          onToggleArchive={handleToggleArchive}
          onClose={() => setShowEditModal(false)}
        />
      )}
    </div>
  );
}
