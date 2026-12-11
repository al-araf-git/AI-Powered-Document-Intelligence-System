"use client";

import { useEffect, useRef } from "react";

/** calls fn every `ms` while `active` is true and the tab is visible */
export function usePolling(fn: () => unknown, ms: number, active: boolean) {
  const ref = useRef(fn);
  useEffect(() => {
    ref.current = fn;
  }, [fn]);

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") ref.current();
    }, ms);
    return () => clearInterval(id);
  }, [ms, active]);
}
