import {
  useRef,
  useEffect,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";

/**
 * Six-box verification code input.
 *
 * One real value, six visual boxes. Managing it as a single string — rather
 * than six separate inputs — keeps pasting, backspace and mobile autofill
 * simple, which is where hand-rolled multi-input widgets usually break.
 *
 * Input types: a single hidden text input would be simpler but loses the
 * per-box feel on iOS. Instead the boxes are real inputs, each holding one
 * character, with the parent owning the concatenated value.
 */

interface Props {
  /** The current code, digits only, length <= length. */
  value: string;
  onChange: (value: string) => void;
  /** Called once each time the boxes become full — lets the parent auto-submit. */
  onComplete?: (value: string) => void;
  length?: number;
  disabled?: boolean;
  /** Shows the error style on every box. */
  invalid?: boolean;
  /** Accessible label for the group. */
  label?: string;
  autoFocus?: boolean;
}

export default function CodeInput({
  value,
  onChange,
  onComplete,
  length = 6,
  disabled = false,
  invalid = false,
  label = "Verification code",
  autoFocus = false,
}: Props) {
  const inputsRef = useRef<Array<HTMLInputElement | null>>([]);

  /*
   * Local mirror of the authoritative `value` prop.
   *
   * Why this exists: `value` only updates after the parent re-renders, so two
   * edits dispatched in the same tick (a paste followed by a change, a fast
   * typist, browser autofill) would both read the *old* string and each build
   * a different "next" value from it. Keeping the committed string in a ref
   * makes every edit compose on top of the latest write instead of on a stale
   * render, and it keeps the onComplete guard honest across rapid edits.
   */
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  // The value onComplete was last called with. A re-render with the same full
  // code must not fire a second submit; clearing a box and retyping must.
  const completedForRef = useRef<string | null>(null);
  // Programmatic focus from `commit` can land on a box whose visible value has
  // not been committed to the DOM yet, so the caret is placed after paint.
  const [pendingFocus, setPendingFocus] = useState<number | null>(null);

  // Focus the first box when the component appears — the visitor has just
  // asked for a code, so this is where they expect to be.
  useEffect(() => {
    if (autoFocus) {
      inputsRef.current[0]?.focus();
    }
  }, [autoFocus]);

  useEffect(() => {
    if (pendingFocus === null) return;
    const target = inputsRef.current[pendingFocus];
    target?.focus();
    target?.select();
    setPendingFocus(null);
  }, [pendingFocus]);

  const digits = value.padEnd(length, " ").slice(0, length).split("");

  const focusBox = (index: number) => {
    const clamped = Math.max(0, Math.min(length - 1, index));
    // Apply immediately when possible, otherwise defer one frame.
    const target = inputsRef.current[clamped];
    if (target) {
      target.focus();
      target.select();
    } else {
      setPendingFocus(clamped);
    }
  };

  /**
   * Writes `next` and moves focus to the first empty box.
   *
   * `onComplete` fires once per fill: the value guard means a re-render or a
   * repeated same-value paste cannot submit twice, and dropping below full
   * length re-arms it so a corrected digit submits again.
   */
  const commit = (next: string) => {
    const clamped = next.replace(/\D/g, "").slice(0, length);

    valueRef.current = clamped;
    onChange(clamped);

    if (clamped.length === length) {
      if (clamped !== completedForRef.current) {
        completedForRef.current = clamped;
        onComplete?.(clamped);
      }
      // Keep focus on the last box; the parent decides whether to advance.
      focusBox(length - 1);
      return;
    }

    // Falling below full length re-arms the single-fire guard, so the visitor
    // can correct a digit and submit again.
    completedForRef.current = null;
    focusBox(clamped.length);
  };

  const handleChange = (index: number, raw: string) => {
    // A box can receive more than one character when the browser autofills.
    const digitsOnly = raw.replace(/\D/g, "");
    if (!digitsOnly) {
      // Deletion is handled in onKeyDown; ignore the empty change.
      return;
    }

    // Compose on top of the latest committed string, never on the prop, so a
    // paste and a change landing in the same tick cannot overwrite each other.
    const current = valueRef.current.split("");
    // Spread the typed digits across the boxes starting at this one.
    for (let i = 0; i < digitsOnly.length && index + i < length; i += 1) {
      current[index + i] = digitsOnly[i];
    }
    commit(current.join(""));
  };

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace") {
      e.preventDefault();
      const current = valueRef.current.split("");
      if (current[index]) {
        // Clear this box and stay.
        current[index] = "";
        commit(current.join("").trimEnd());
      } else if (index > 0) {
        // Empty box: clear the previous one and move there.
        current[index - 1] = "";
        commit(current.join("").trimEnd());
        focusBox(index - 1);
      }
      return;
    }

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      focusBox(index - 1);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      focusBox(index + 1);
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      focusBox(0);
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      focusBox(length - 1);
    }
  };

  const handlePaste = (index: number, e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/\D/g, "");
    if (!pasted) return;

    // A full-length paste replaces everything in one commit — exactly one
    // `onComplete`, which is what makes "paste 883543" a single verify call.
    if (pasted.length >= length) {
      commit(pasted.slice(0, length));
      return;
    }

    const current = valueRef.current.split("");
    for (let i = 0; i < pasted.length && index + i < length; i += 1) {
      current[index + i] = pasted[i];
    }
    commit(current.join(""));
  };

  const boxClass = (index: number) => {
    const filled = digits[index]?.trim();
    const base =
      "h-12 w-10 rounded-lg border text-center text-lg font-semibold tabular-nums transition-colors focus:outline-none focus:ring-2 sm:h-14 sm:w-12 sm:text-xl";
    if (disabled) {
      return `${base} cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400`;
    }
    if (invalid) {
      return `${base} border-red-300 bg-red-50 text-slate-900 focus:border-red-400 focus:ring-red-500/20`;
    }
    if (filled) {
      return `${base} border-brand-400 bg-brand-50/40 text-slate-900 focus:border-brand-500 focus:ring-brand-500/20`;
    }
    return `${base} border-slate-300 bg-white text-slate-900 focus:border-brand-400 focus:ring-brand-500/20`;
  };

  return (
    <div role="group" aria-label={label} className="flex items-center gap-2 sm:gap-2.5">
      {digits.map((digit, index) => (
        <input
          key={index}
          ref={(el) => {
            inputsRef.current[index] = el;
          }}
          type="text"
          inputMode="numeric"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          pattern="[0-9]*"
          maxLength={1}
          value={digit.trim()}
          disabled={disabled}
          aria-label={`${label}, digit ${index + 1}`}
          aria-invalid={invalid}
          onChange={(e) => handleChange(index, e.target.value)}
          onKeyDown={(e) => handleKeyDown(index, e)}
          onPaste={(e) => handlePaste(index, e)}
          onFocus={(e) => e.target.select()}
          className={boxClass(index)}
        />
      ))}
    </div>
  );
}
