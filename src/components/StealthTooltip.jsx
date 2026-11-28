import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Strips native HTML `title` attributes into `data-tip` + `aria-label` so Chromium/macOS
 * NEVER spawns unprotected OS-level NSToolTipPanel / NSWindow popups that leak to
 * screen shares (Teams, Meet, Zoom) or screen captures.
 */
function sanitizeElementTitle(el) {
  if (!(el instanceof Element)) return;
  // Preserve SVG <title> semantics; only strip HTMLElement tooltips that trigger OS popups
  if (el instanceof HTMLElement && el.hasAttribute('title')) {
    const rawTitle = el.getAttribute('title');
    if (rawTitle && !el.hasAttribute('data-tip')) {
      el.setAttribute('data-tip', rawTitle);
    }
    if (rawTitle && !el.hasAttribute('aria-label')) {
      el.setAttribute('aria-label', rawTitle);
    }
    el.removeAttribute('title');
  }
}

function sanitizeSubtreeTitles(root) {
  if (!root || !(root instanceof Element || root instanceof Document)) return;
  if (root instanceof HTMLElement && root.hasAttribute('title')) {
    sanitizeElementTitle(root);
  }
  const nodes = root.querySelectorAll?.('[title]');
  if (nodes) {
    for (const node of nodes) {
      sanitizeElementTitle(node);
    }
  }
}

export default function StealthTooltip() {
  const [tip, setTip] = useState(null); // { text, rect }
  const [pos, setPos] = useState({ left: -9999, top: -9999, placement: 'top', visible: false });
  const tipRef = useRef(null);
  const timerRef = useRef(null);
  const activeTargetRef = useRef(null);

  const hideTooltip = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    activeTargetRef.current = null;
    setTip(null);
    setPos((prev) => (prev.visible ? { ...prev, visible: false } : prev));
  };

  useEffect(() => {
    // 1. Strip any existing native `title` attributes immediately and on any future DOM mutations
    sanitizeSubtreeTitles(document.body);

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'attributes' && m.attributeName === 'title') {
          sanitizeElementTitle(m.target);
        } else if (m.type === 'childList') {
          for (const added of m.addedNodes) {
            if (added instanceof Element) {
              sanitizeSubtreeTitles(added);
            }
          }
        }
      }
    });

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['title'],
    });

    // 2. Track [data-tip] hover purely inside the content-protected BrowserWindow
    const handleMouseOver = (e) => {
      const target = e.target instanceof Element ? e.target.closest('[data-tip], [title]') : null;
      if (!target) {
        hideTooltip();
        return;
      }
      sanitizeElementTitle(target);

      const text = target.getAttribute('data-tip');
      if (!text || !text.trim()) {
        hideTooltip();
        return;
      }

      if (activeTargetRef.current === target) return;
      activeTargetRef.current = target;
      if (timerRef.current) clearTimeout(timerRef.current);

      timerRef.current = setTimeout(() => {
        if (!target.isConnected) return;
        const rect = target.getBoundingClientRect();
        setTip({ text: text.trim(), rect });
      }, 320);
    };

    const handleMouseOut = (e) => {
      const current = activeTargetRef.current;
      if (!current) return;
      const related = e.relatedTarget;
      if (related instanceof Node && current.contains(related)) {
        return;
      }
      hideTooltip();
    };

    // Hide immediately on press/click/scroll/blur so tooltips never linger when clicking 📸 etc.
    const handleImmediateDismiss = () => hideTooltip();

    document.addEventListener('mouseover', handleMouseOver, true);
    document.addEventListener('mouseout', handleMouseOut, true);
    document.addEventListener('pointerdown', handleImmediateDismiss, true);
    document.addEventListener('mousedown', handleImmediateDismiss, true);
    document.addEventListener('scroll', handleImmediateDismiss, true);
    window.addEventListener('blur', handleImmediateDismiss);

    return () => {
      observer.disconnect();
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener('mouseover', handleMouseOver, true);
      document.removeEventListener('mouseout', handleMouseOut, true);
      document.removeEventListener('pointerdown', handleImmediateDismiss, true);
      document.removeEventListener('mousedown', handleImmediateDismiss, true);
      document.removeEventListener('scroll', handleImmediateDismiss, true);
      window.removeEventListener('blur', handleImmediateDismiss);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !tipRef.current) return;
    const tipEl = tipRef.current;
    const tipW = tipEl.offsetWidth || 160;
    const tipH = tipEl.offsetHeight || 24;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const gap = 6;
    const r = tip.rect;

    // Prefer above target, flip below if too close to top bar
    let placement = 'top';
    let top = r.top - tipH - gap;
    if (top < margin) {
      placement = 'bottom';
      top = Math.min(vh - tipH - margin, r.bottom + gap);
    }

    // Center horizontally over target and clamp inside HUD viewport
    let left = r.left + r.width / 2 - tipW / 2;
    left = Math.max(margin, Math.min(vw - tipW - margin, left));

    setPos({
      left: Math.round(left),
      top: Math.round(top),
      placement,
      visible: true,
    });
  }, [tip]);

  if (!tip) return null;

  return (
    <div
      ref={tipRef}
      role="tooltip"
      className={`stealth-tooltip stealth-tooltip-${pos.placement} ${pos.visible ? 'stealth-tooltip-visible' : ''}`}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
    >
      {tip.text}
    </div>
  );
}
