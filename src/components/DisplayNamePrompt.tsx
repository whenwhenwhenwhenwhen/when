import { useState } from "react";
import { SignInButtons } from "./SignInButtons";
import styles from "../styles/app.module.css";

interface Props {
  currentName: string;
  onSubmit: (name: string) => void;
}

export function DisplayNamePrompt({ currentName, onSubmit }: Props) {
  const [name, setName] = useState(currentName);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim()) {
      onSubmit(name.trim());
    }
  };

  return (
    <div className={styles.displayNamePrompt}>
      <form onSubmit={handleSubmit} className={styles.displayNameForm}>
        <label className={styles.displayNameLabel}>
          Display Name:
        </label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Enter your name to participate"
          className={styles.displayNameInput}
          autoFocus
        />
        <button
          type="submit"
          disabled={!name.trim()}
          className={styles.buttonWarning}
        >
          Guest
        </button>
      </form>
      <SignInButtons />
    </div>
  );
}
