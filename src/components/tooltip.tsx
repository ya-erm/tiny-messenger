"use client";

import { useEffect, useRef } from "react";

// One overlay outside scroll containers, including the attachment list and editor.
export function Tooltip() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tip = ref.current!;
    let active: HTMLElement | null = null;
    const observer = new MutationObserver(() => {
      if (!active?.isConnected || active.getAttribute("aria-expanded") === "true") hide();
    });

    function hide() {
      observer.disconnect();
      active = null;
      if (!tip.hidden) {
        tip.hidePopover?.();
        tip.hidden = true;
      }
    }

    function show(target: EventTarget | null) {
      const anchor = target instanceof Element
        ? target.closest<HTMLElement>("[data-tooltip], button[aria-label]")
        : null;
      if (anchor === active) return;
      hide();
      if (!anchor || anchor.getAttribute("aria-expanded") === "true") return;
      if (anchor.hasAttribute("data-tooltip-overflow") && anchor.scrollWidth <= anchor.clientWidth) return;
      const text = anchor.dataset.tooltip ?? (anchor.firstElementChild?.matches("svg:only-child")
        ? anchor.getAttribute("aria-label") : null);
      if (!text) return;

      active = anchor;
      tip.textContent = text;
      tip.hidden = false;
      tip.showPopover?.();
      const rect = anchor.getBoundingClientRect();
      const { width, height } = tip.getBoundingClientRect();
      const margin = 8;
      const gap = anchor.classList.contains("contact-row-actions-button") ? 2 : 8;
      const center = rect.left + rect.width / 2;
      const align = anchor.dataset.tooltipAlign;
      const x = align === "right" ? rect.right - width : align === "left" ? rect.left : center - width / 2;
      const above = rect.top - gap - height;
      const below = rect.bottom + gap;
      const preferBelow = anchor.dataset.tooltipPosition === "bottom";
      const bottom = above < margin || (preferBelow && below + height <= innerHeight - margin);
      const left = Math.max(margin, Math.min(x, innerWidth - width - margin));
      tip.style.left = left + "px";
      tip.style.top = Math.max(margin, Math.min(bottom ? below : above, innerHeight - height - margin)) + "px";
      tip.style.setProperty("--arrow-x", Math.max(9, Math.min(center - left, width - 9)) + "px");
      tip.dataset.side = bottom ? "bottom" : "top";
      observer.observe(document.body, { childList: true, subtree: true });
      observer.observe(anchor, { attributes: true, attributeFilter: ["aria-expanded"] });
    }

    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    document.addEventListener("pointerover", event => {
      if (event.pointerType === "mouse") show(event.target);
    }, options);
    document.addEventListener("pointerout", event => {
      if (active && !active.contains(event.relatedTarget as Node | null)) hide();
    }, options);
    document.addEventListener("focusin", event => {
      if (event.target instanceof Element && event.target.matches(":focus-visible")) show(event.target);
    }, options);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") hide();
    }, options);
    for (const event of ["pointerdown", "focusout", "scroll"]) document.addEventListener(event, hide, options);
    window.addEventListener("resize", hide, options);
    window.addEventListener("blur", hide, options);
    return () => {
      events.abort();
      hide();
    };
  }, []);

  return <div ref={ref} className="app-tooltip" role="tooltip" popover="manual" hidden />;
}
