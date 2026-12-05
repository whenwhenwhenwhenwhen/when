import { useState, useRef, useEffect } from "react";
import { ChevronDown } from "lucide-react";
import { Id } from "../../convex/_generated/dataModel";
import { cx } from "../lib/classes";
import styles from "../styles/app.module.css";

interface SavedAvailability {
  _id: Id<"savedAvailabilities">;
  name: string;
  isDefault?: boolean;
}

interface AvailabilityLink {
  profileId: string;
  savedAvailabilityId: string;
  savedAvailabilityName: string;
}

interface Props {
  triggerLabel?: string;
  scheduleType: "one-off" | "recurring";
  weekOffset: number;
  isSsoUser: boolean;
  profileId: Id<"userProfiles"> | null;
  savedAvailabilities: SavedAvailability[];
  currentLink: AvailabilityLink | null;
  onApply: (savedAvailabilityId: Id<"savedAvailabilities"> | null) => void;
  onSaveOverwriteDefault: () => void;
  onSaveNew: () => void;
  onUnlink: () => void;
  onManage: () => void;
}

export function AvailabilitiesMenu({
  triggerLabel,
  scheduleType,
  weekOffset,
  isSsoUser,
  profileId,
  savedAvailabilities,
  currentLink,
  onApply,
  onSaveOverwriteDefault,
  onSaveNew,
  onUnlink,
  onManage,
}: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on click outside
  useEffect(() => {
    if (!isOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [isOpen]);

  if (!isSsoUser || !profileId) return null;

  const isLinked = !!currentLink;
  const isOneOff = scheduleType === "one-off";
  const isNonCurrentWeek = scheduleType === "recurring" && weekOffset !== 0;
  const hasNoSavedAvailabilities = savedAvailabilities.length === 0;

  let buttonLabel = "Availabilities";
  let buttonTitle = "Manage saved availabilities";
  let buttonStateClass = "";

  if (isNonCurrentWeek) {
    buttonStateClass = styles.menuButtonDisabled;
    buttonTitle =
      "Making one-off nominations to a reoccurring schedule are not saved to your saved availability.";
    buttonLabel = isLinked ? currentLink.savedAvailabilityName : "Availabilities";
  } else if (isLinked) {
    buttonStateClass = styles.menuButtonActive;
    buttonLabel = currentLink.savedAvailabilityName;
    buttonTitle = `Current availability is linked to ${currentLink.savedAvailabilityName}. Any changes made will be automatically applied to your saved availability.`;
  }

  // Determine disabled states and hover text for each option
  const applyDisabled = hasNoSavedAvailabilities;
  const applyTitle = hasNoSavedAvailabilities
    ? "No saved availabilities."
    : "Apply a saved availability to this schedule";

  const unlinkDisabled = !isLinked;
  const unlinkTitle = !isLinked
    ? "No saved availability applied. Nothing to unlink."
    : "Unlinking means any changes you make in this schedule will not be saved to the saved availability anymore.";

  const handleApplyClick = () => {
    if (applyDisabled) return;
    onApply(!isOneOff && savedAvailabilities.length === 1 ? savedAvailabilities[0]._id : null);
    setIsOpen(false);
  };

  return (
    <div className={styles.menuWrapper} ref={menuRef}>
      <button
        type="button"
        aria-expanded={isOpen && !isNonCurrentWeek}
        onClick={() => !isNonCurrentWeek && setIsOpen(!isOpen)}
        className={cx(styles.menuButton, buttonStateClass)}
        title={buttonTitle}
      >
        {triggerLabel ?? buttonLabel}
        {!isNonCurrentWeek && (
          <ChevronDown
            className={styles.iconXs}
            aria-hidden="true"
          />
        )}
      </button>

      {isOpen && !isNonCurrentWeek && (
        <div className={styles.menuDropdown}>
          {/* Apply */}
          <button
            onClick={handleApplyClick}
            disabled={applyDisabled}
            className={applyDisabled ? styles.menuItemDisabled : styles.menuItem}
            title={applyTitle}
          >
            Apply saved availability...
          </button>

          <div className={styles.menuDivider} />
          {!isOneOff && (
            <button
              onClick={() => {
                onSaveOverwriteDefault();
                setIsOpen(false);
              }}
              className={styles.menuItem}
              title="Save current nominations as your default availability"
            >
              Save/overwrite and link default availability
            </button>
          )}
          <button
            onClick={() => {
              onSaveNew();
              setIsOpen(false);
            }}
            className={styles.menuItem}
          >
            {isOneOff ? "Save this week as availability..." : "Save and link new availability..."}
          </button>

          {(!isOneOff || isLinked) && (
            <>
              <div className={styles.menuDivider} />
              <button
                onClick={() => {
                  onUnlink();
                  setIsOpen(false);
                }}
                disabled={unlinkDisabled}
                className={unlinkDisabled ? styles.menuItemDisabled : styles.menuItem}
                title={unlinkTitle}
              >
                Unlink from saved
              </button>
            </>
          )}

          {/* Manage link */}
          {(isOneOff || savedAvailabilities.length > 0) && (
            <>
              <div className={styles.menuDivider} />
              <button
                onClick={() => {
                  onManage();
                  setIsOpen(false);
                }}
                className={cx(styles.menuItem, styles.accentText)}
              >
                Manage saved availabilities
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
