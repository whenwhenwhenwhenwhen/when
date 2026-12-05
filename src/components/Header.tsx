import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useMutation, useQuery } from "convex/react";
import { Info, Menu, UserRound } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { api } from "../../convex/_generated/api";
import { useWhenAuth } from "../lib/authClient";
import { useAnonymousUser } from "../hooks/useAnonymousUser";
import { UserSettingsModal } from "./UserSettingsModal";
import { AnimatedTitle } from "./AnimatedTitle";
import { SignInButtons } from "./SignInButtons";
import { cx } from "../lib/classes";
import favicon from "../assets/favicon.svg";
import styles from "../styles/app.module.css";

const CALENDAR_REOPEN_SETTINGS_KEY =
  "whengames_reopen_settings_after_calendar_oauth";

interface MobileScheduleNavigation {
  title: string;
  details: ReactNode;
  actions: ReactNode;
  menuRef: RefObject<HTMLElement | null>;
}

function MobileScheduleHeader({
  schedule,
  brand,
  user,
  accountActions,
}: {
  schedule: MobileScheduleNavigation;
  brand: ReactNode;
  user: ReactNode;
  accountActions: ReactNode;
}) {
  const menuId = useId();
  const infoId = useId();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className={cx(styles.headerInner, styles.mobileScheduleHeaderInner)}>
      {brand}
      <button
        type="button"
        className={cx(styles.navButton, styles.mobileHeaderButton)}
        aria-label="Schedule menu"
        popoverTarget={menuId}
      >
        <Menu aria-hidden="true" />
      </button>
      <h1 className={cx(styles.scheduleTitle, styles.truncate)}>{schedule.title}</h1>
      <button
        type="button"
        className={cx(styles.navButton, styles.mobileHeaderButton)}
        aria-label="Schedule info"
        popoverTarget={infoId}
      >
        <Info aria-hidden="true" />
      </button>

      <nav
        id={menuId}
        ref={schedule.menuRef}
        popover="auto"
        aria-label="Schedule menu"
        className={cx(styles.mobileHeaderPopover, styles.mobileScheduleMenu)}
        onToggle={(event) => setMenuOpen(event.newState === "open")}
      >
        {menuOpen && (
          <>
            {user}
            <div className={styles.mobileScheduleActions}>{schedule.actions}</div>
            <div className={styles.headerActions}>{accountActions}</div>
          </>
        )}
      </nav>
      <section
        id={infoId}
        popover="auto"
        aria-label="Schedule info"
        className={cx(styles.mobileHeaderPopover, styles.mobileScheduleInfo)}
        tabIndex={0}
      >
        <h2 className={styles.sectionTitle}>{schedule.title}</h2>
        {schedule.details}
      </section>
    </div>
  );
}

export function Header({ mobileSchedule }: { mobileSchedule?: MobileScheduleNavigation }) {
  const { isAuthenticated, isLoading, signOut } = useWhenAuth();
  const {
    anonymousClaim,
    hasInteracted,
    clearAnonymousUser,
    startAnonymousUser,
  } = useAnonymousUser();
  const location = useLocation();
  const navigate = useNavigate();
  const [showSettings, setShowSettings] = useState(false);
  const settingsRequested =
    new URLSearchParams(location.search).get("settings") === "calendar";

  useEffect(() => {
    const reopenAfterCalendarOAuth =
      sessionStorage.getItem(CALENDAR_REOPEN_SETTINGS_KEY) === "true";
    if (reopenAfterCalendarOAuth) {
      sessionStorage.removeItem(CALENDAR_REOPEN_SETTINGS_KEY);
    }

    if (settingsRequested || reopenAfterCalendarOAuth) {
      setShowSettings(true);
    }
  }, [settingsRequested]);

  // Signed-in auth takes precedence server-side; anonymous callers resolve from
  // the component-owned claim.
  const profile = useQuery(api.users.currentUserProfile, {
    anonymousClaim: anonymousClaim || undefined,
  });

  // Refresh cached profile image on each app access (throttled to once/24h server-side)
  const refreshProfileImage = useMutation(
    api.users.refreshProfileImageIfNeeded
  );
  const hasRefreshed = useRef(false);
  useEffect(() => {
    if (isAuthenticated && !isLoading && !hasRefreshed.current) {
      hasRefreshed.current = true;
      refreshProfileImage().catch(() => {});
    }
  }, [isAuthenticated, isLoading, refreshProfileImage]);

  const handleLogout = () => {
    signOut();
    startAnonymousUser();
  };

  const closeMobileMenu = () => mobileSchedule?.menuRef.current?.hidePopover();

  const handleCloseSettings = () => {
    setShowSettings(false);
    if (!settingsRequested) return;

    const params = new URLSearchParams(location.search);
    params.delete("settings");
    const search = params.toString();
    navigate(
      `${location.pathname}${search ? `?${search}` : ""}${location.hash}`,
      { replace: true },
    );
  };

  const signedIn = isAuthenticated || profile?.isAuthenticated;
  const userName = profile?.displayName || profile?.ssoName || profile?.ssoEmail;
  const profileImage = profile?.ssoImage || profile?.profileImageUrl;
  const avatar = profileImage && (
    <img
      key={profileImage}
      src={profileImage}
      alt=""
      className={styles.avatarSm}
      onError={(event) => { event.currentTarget.style.display = "none"; }}
    />
  );
  const brand = (
    <a href="/" className={styles.brandLink} aria-label={mobileSchedule ? "When? home" : undefined}>
      <img src={favicon} alt="" aria-hidden="true" className={styles.brandIcon} />
      {!mobileSchedule && <AnimatedTitle />}
    </a>
  );
  const accountActions = isLoading ? (
    <span className={styles.faintText}>Loading...</span>
  ) : (
    <>
      {!signedIn && <SignInButtons />}
      {(signedIn || profile) && (
        <button
          type="button"
          onClick={() => {
            closeMobileMenu();
            setShowSettings(true);
          }}
          className={styles.navButton}
        >
          Settings
        </button>
      )}
      {(signedIn || (hasInteracted && profile)) && (
        <button
          type="button"
          onClick={() => {
            closeMobileMenu();
            if (signedIn) {
              handleLogout();
            } else {
              clearAnonymousUser();
              window.location.reload();
            }
          }}
          className={styles.navButton}
        >
          Logout
        </button>
      )}
    </>
  );

  return (
    <>
      <header className={styles.header}>
        {mobileSchedule ? (
          <MobileScheduleHeader
            schedule={mobileSchedule}
            brand={brand}
            user={(
              <div className={styles.userInfo}>
                <span className={styles.mobileProfileAvatar}>
                  <UserRound className={styles.iconMd} aria-hidden="true" />
                  {avatar}
                </span>
                <span className={styles.bodyText}>{userName || (signedIn ? "User" : "Guest")}</span>
              </div>
            )}
            accountActions={accountActions}
          />
        ) : (
          <div className={styles.headerInner}>
            {brand}
            <div className={styles.headerActions}>
              {!isLoading && (signedIn ? (
                <div className={styles.userInfo}>
                  {avatar}
                  <span className={styles.bodyText}>{userName || "User"}</span>
                </div>
              ) : hasInteracted && profile && (
                <span className={styles.subtleText}>{profile.displayName}</span>
              ))}
              {accountActions}
            </div>
          </div>
        )}
      </header>

      {showSettings && profile && (
        <UserSettingsModal
          profile={profile}
          anonymousClaim={anonymousClaim || undefined}
          onClose={handleCloseSettings}
        />
      )}
    </>
  );
}
