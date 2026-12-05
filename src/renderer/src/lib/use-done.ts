import { useCallback, useEffect, useRef, useState } from "react";

/** How long a button shows that its action worked (a copy's check) before going back. */
export const DONE_MS = 1500;

/** A short-lived "it worked" flag: `flash` sets it, and it clears itself after DONE_MS. */
export const useDone = () => {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const flash = useCallback(() => {
    clear();
    setDone(true);
    timer.current = setTimeout(() => setDone(false), DONE_MS);
  }, [clear]);
  const reset = useCallback(() => {
    clear();
    setDone(false);
  }, [clear]);
  useEffect(() => clear, [clear]);
  return { done, flash, reset };
};
