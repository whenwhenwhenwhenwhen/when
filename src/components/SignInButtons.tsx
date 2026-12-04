import { useLocation } from "react-router";
import discordClyde from "../assets/discord-clyde-white.svg?no-inline";
import twitchGlitch from "../assets/twitch-glitch-white.svg?no-inline";
import { getConfig } from "../config";
import { useWhenAuth } from "../lib/authClient";
import { GoogleIcon } from "./GoogleIcon";
import styles from "../styles/app.module.css";

export function SignInButtons() {
  const { signInWith } = useWhenAuth();
  const { pathname, search, hash } = useLocation();
  const returnTo = pathname + search + hash;
  const config = getConfig();

  return (
    <div className={styles.signInButtons}>
      <button
        type="button"
        className={styles.buttonPrimarySmall}
        onClick={() => signInWith("google", returnTo)}
      >
        <GoogleIcon />
        Sign in with Google
      </button>
      {config.AUTH_DISCORD_ENABLED === true && (
        <button
          type="button"
          className={styles.buttonPrimarySmall}
          onClick={() => signInWith("discord", returnTo)}
        >
          <img src={discordClyde} alt="" className={styles.signInIcon} />
          Sign in with Discord
        </button>
      )}
      {config.AUTH_TWITCH_ENABLED === true && (
        <button
          type="button"
          className={styles.buttonPrimarySmall}
          onClick={() => signInWith("twitch", returnTo)}
        >
          <img src={twitchGlitch} alt="" className={styles.signInIcon} />
          Sign in with Twitch
        </button>
      )}
    </div>
  );
}
