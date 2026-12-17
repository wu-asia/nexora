import { useCallback, useEffect, useRef, useState } from "react";
import {
  sendVerificationCode,
  verifyEmailCode,
  type EmailApiFailure,
} from "../api/auth";

/**
 * Drives the "verify your email" step of the contact form.
 *
 * Kept as a hook so the page component stays readable and the state machine is
 * testable on its own. Four states, and the transitions between them are the
 * whole API:
 *
 *   idle ──send──▶ sending ──ok──▶ awaiting  (countdown running)
 *                    │                 │
 *                    └──fail──▶ idle   ├──verify ok──▶ verified
 *                                      └──verify fail──▶ awaiting (message set)
 *
 * Two realities this hook has to respect:
 *   - the cooldown is the server's, not ours: `resendAfterSeconds` comes from
 *     the response and the countdown is re-seeded from it on every send;
 *   - if the address changes after a code was sent, the old code and the old
 *     proof no longer apply, so the step resets.
 */

export type VerificationPhase = "idle" | "sending" | "awaiting" | "verifying" | "verified";

interface Options {
  /** Address currently typed in the form, lower-case and trimmed by the caller. */
  email: string;
}

export interface VerificationState {
  phase: VerificationPhase;
  code: string;
  /** Seconds until the resend button unlocks; 0 means it is available now. */
  cooldown: number;
  /** Letter of the last failure, shown under the code boxes. */
  error: string;
  /** True once the server accepted the code — unlocks the submit button. */
  isVerified: boolean;
  /** Server-signed proof to forward with the submission. */
  proofToken: string;
  /** Address the proof was issued for; must match the current field value. */
  verifiedEmail: string;
  /** How many more codes this address may request today. */
  quotaRemaining: number | null;
  requestCode: () => Promise<void>;
  setCode: (value: string) => void;
  submitCode: (value?: string) => Promise<void>;
  reset: () => void;
}

/** Interval for the visible countdown. One second, paused while a tab is hidden. */
const TICK_MS = 1000;

export function useEmailVerification({ email }: Options): VerificationState {
  const [phase, setPhase] = useState<VerificationPhase>("idle");
  const [code, setCodeState] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState("");
  const [proofToken, setProofToken] = useState("");
  const [verifiedEmail, setVerifiedEmail] = useState("");
  const [quotaRemaining, setQuotaRemaining] = useState<number | null>(null);

  // The address a code was actually sent to. If the visitor edits the field
  // afterwards, this no longer matches and the step must reset — otherwise a
  // proof issued for one address would look valid for another.
  const sentToRef = useRef<string>("");

  /*
   * In-flight guards.
   *
   * `phase` is state, so every closure created in the same tick captures the
   * same pre-update value. If the code boxes fire `onComplete` more than once
   * before React re-renders (paste + change, autofill, double click), each
   * call reads `phase === "awaiting"` and all of them would POST. A ref is
   * updated synchronously, so the second caller sees it already set.
   */
  const verifyingRef = useRef(false);
  const sendingRef = useRef(false);

  // --- countdown ---------------------------------------------------------
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  // --- reset when the address changes after a send ------------------------
  useEffect(() => {
    if (phase === "idle" || phase === "sending") return;
    if (sentToRef.current && email !== sentToRef.current) {
      setPhase("idle");
      setCodeState("");
      setError("");
      setProofToken("");
      setVerifiedEmail("");
      setCooldown(0);
      sentToRef.current = "";
    }
  }, [email, phase]);

  const applyFailure = useCallback((failure: EmailApiFailure) => {
    setError(failure.message);
    // A throttled send carries its own wait time; honour it so the button
    // does not invite a request the server will reject.
    if (failure.code === "rate_limited" && failure.retryAfterSeconds) {
      setCooldown(failure.retryAfterSeconds);
    }
  }, []);

  const requestCode = useCallback(async () => {
    if (sendingRef.current || cooldown > 0) return;
    sendingRef.current = true;

    setPhase("sending");
    setError("");
    setCodeState("");
    setProofToken("");
    setVerifiedEmail("");

    let result;
    try {
      result = await sendVerificationCode(email);
    } finally {
      sendingRef.current = false;
    }

    if (!result.ok) {
      applyFailure(result);
      setPhase("idle");
      return;
    }

    sentToRef.current = email;
    setCooldown(result.resendAfterSeconds);
    setQuotaRemaining(result.quotaRemaining);
    setPhase("awaiting");
  }, [email, cooldown, applyFailure]);

  const submitCode = useCallback(
    async (value?: string) => {
      const candidate = (value ?? code).trim();
      if (candidate.length !== 6) {
        setError("Enter the complete six-digit verification code.");
        return;
      }
      // Ref, not state: guards against several calls in the same tick.
      if (verifyingRef.current) return;
      verifyingRef.current = true;

      setPhase("verifying");
      setError("");

      let result;
      try {
        result = await verifyEmailCode(email, candidate);
      } finally {
        verifyingRef.current = false;
      }

      if (!result.ok) {
        applyFailure(result);
        setVerifiedEmail("");
        // A wrong code keeps the visitor on the same step so they can retype;
        // an expired or burned one sends them back to request a new code.
        if (
          result.code === "code_expired" ||
          result.code === "code_already_used" ||
          result.code === "code_invalidated"
        ) {
          setCooldown(0);
          setPhase("idle");
        } else {
          setPhase("awaiting");
        }
        return;
      }

      setProofToken(result.emailProofToken);
      setVerifiedEmail(result.email);
      setPhase("verified");
    },
    [code, email, applyFailure]
  );

  const reset = useCallback(() => {
    setPhase("idle");
    setCodeState("");
    setCooldown(0);
    setError("");
    setProofToken("");
    setVerifiedEmail("");
    sentToRef.current = "";
    verifyingRef.current = false;
    sendingRef.current = false;
  }, []);

  return {
    phase,
    code,
    cooldown,
    error,
    isVerified: phase === "verified",
    proofToken,
    verifiedEmail,
    quotaRemaining,
    requestCode,
    setCode: setCodeState,
    submitCode,
    reset,
  };
}
