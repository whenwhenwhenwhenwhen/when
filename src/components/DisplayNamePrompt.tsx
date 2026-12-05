import { useId, useState } from "react";
import { SignInButtons } from "./SignInButtons";
import styles from "../styles/app.module.css";

interface Props {
  currentName: string;
  onSubmit: (name: string) => void;
  autoFocus: boolean;
}

export function DisplayNamePrompt({ currentName, onSubmit, autoFocus }: Props) {
  const [name, setName] = useState(currentName);
  const inputId = useId();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim()) {
      onSubmit(name.trim());
    }
  };

  return (
    <div className={styles.displayNamePrompt}>
      <form onSubmit={handleSubmit} className={styles.displayNameForm}>
        <label htmlFor={inputId} className={styles.displayNameLabel}>
          Display Name:
        </label>
        <input
          type="text"
          id={inputId}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Enter your name to participate"
          className={styles.displayNameInput}
          autoFocus={autoFocus}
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
