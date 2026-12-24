"use client";

import { useEffect, type RefObject } from "react";

const EDGE_WIDTH = 24;
const SWIPE_DISTANCE = 64;

export function useNotificationBackSwipe(shellRef: RefObject<HTMLElement | null>, enabled: boolean, closeConversation: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const shell = shellRef.current;
    const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
      || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (!shell || !iOS) return;

    const mobile = window.matchMedia("(max-width: 800px)");
    let start: Touch | undefined;
    const onStart = (event: TouchEvent) => {
      start = undefined;
      if (!mobile.matches || !event.cancelable || event.touches.length !== 1 || (window.visualViewport?.scale ?? 1) > 1.05) return;
      const touch = event.touches[0];
      if (touch.clientX > EDGE_WIDTH) return;
      if (event.target instanceof Element && event.target.closest("button, a, input, textarea, select, [contenteditable], [role=button], [role=dialog], dialog")) return;

      // WebKit can skip the list entry when the push opened the chat without
      // activation in this window. Claim this edge gesture within the app.
      event.preventDefault();
      start = touch;
    };
    const onEnd = (event: TouchEvent) => {
      const origin = start;
      start = undefined;
      if (!origin || event.touches.length !== 0) return;
      const end = Array.from(event.changedTouches).find((touch) => touch.identifier === origin.identifier);
      if (!end) return;
      const distance = end.clientX - origin.clientX;
      if (distance >= SWIPE_DISTANCE && distance > Math.abs(end.clientY - origin.clientY) * 1.5) closeConversation();
    };
    const onCancel = () => { start = undefined; };

    shell.addEventListener("touchstart", onStart, { passive: false });
    shell.addEventListener("touchend", onEnd);
    shell.addEventListener("touchcancel", onCancel);
    return () => {
      shell.removeEventListener("touchstart", onStart);
      shell.removeEventListener("touchend", onEnd);
      shell.removeEventListener("touchcancel", onCancel);
    };
  }, [shellRef, enabled, closeConversation]);
}
