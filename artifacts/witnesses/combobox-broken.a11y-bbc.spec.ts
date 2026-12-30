/**
 * Auto-generated A11y-BBC Replay-Verified Regression Witness.
 * Fixture: combobox-broken
 * Verified Violations: WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT, WCAG_2_4_11_FOCUS_OBSCURED
 *
 * This test asserts generic WAI-ARIA / WCAG invariants along the minimal counterexample
 * keystroke trace. It FAILS while the defect is present and PASSES once fixed.
 */

import { expect, test, type CDPSession, type Page } from '@playwright/test';

const VERIFIED_URL = "http://127.0.0.1:60474/combobox-broken.html";
const IS_LOCALHOST_URL = true;
const VERIFIED_PATHNAME = "/combobox-broken.html";
const COMPOSITOR_FREEZE_CSS = "\n*, *::before, *::after {\n  transition: none !important;\n  transition-duration: 0s !important;\n  animation: none !important;\n  animation-duration: 0s !important;\n  scroll-behavior: auto !important;\n  caret-color: transparent !important;\n}\n";

function resolveTargetUrl(baseURL?: string): string {
  if (process.env.A11Y_BBC_TARGET_URL) {
    return process.env.A11Y_BBC_TARGET_URL;
  }
  if (!IS_LOCALHOST_URL) {
    return VERIFIED_URL;
  }
  const baseUrl = process.env.A11Y_BBC_BASE_URL ?? baseURL ?? 'http://127.0.0.1:4173';
  return `${baseUrl.replace(/\/$/, '')}${VERIFIED_PATHNAME}`;
}

async function preparePage(page: Page, targetUrl: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 720 });
  if (!IS_LOCALHOST_URL) {
    await page.route('**/*', async (route) => {
      const m = route.request().method().toUpperCase();
      if (m !== 'GET' && m !== 'HEAD') {
        await route.abort('blockedbyclient');
        return;
      }
      await route.continue();
    });
  }
  await page.addInitScript(`(() => {
    const inject = () => {
      if (document.getElementById('__a11y_bbc_compositor_freeze__')) return;
      const style = document.createElement('style');
      style.id = '__a11y_bbc_compositor_freeze__';
      style.textContent = ${JSON.stringify(COMPOSITOR_FREEZE_CSS)};
      (document.head || document.documentElement).appendChild(style);
    };
    if (document.documentElement) inject();
    else document.addEventListener('DOMContentLoaded', inject, { once: true });
  })()`);
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForLoadState('load', { timeout: IS_LOCALHOST_URL ? 1500 : 6000 }).catch(() => {});
  if (!IS_LOCALHOST_URL) {
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  }
  await settleTwoFrames(page);
}

async function settleTwoFrames(page: Page): Promise<void> {
  await page.evaluate(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))',
  );
}

async function pressTraceKey(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
  await settleTwoFrames(page);
}

interface GenericModalAndFocusSnapshot {
  isBody: boolean;
  activeDomPath: string;
  activeSelector: string;
  widgetContainerDomPath: string | null;
  pageHasFocusableOutsideWidget: boolean;
  modalOpen: boolean;
  modalSelector: string | null;
  focusInsideModal: boolean;
  ariaActiveDescendant: string;
  activeDescendantDomValid: boolean;
  activeDescendantDomReason: string | null;
  hasFocusedInteractive: boolean;
  targetRect: { x: number; y: number; width: number; height: number };
  targetInViewport: boolean;
  scroll: { x: number; y: number };
  viewport: { width: number; height: number };
}

async function inspectGenericState(page: Page): Promise<GenericModalAndFocusSnapshot> {
  return page.evaluate(`(() => {
    const WIDGET_ROLES = new Set([
      'toolbar', 'tablist', 'menu', 'menubar', 'listbox', 'tree',
      'grid', 'treegrid', 'radiogroup', 'combobox', 'dialog', 'alertdialog',
    ]);
    const getDomPath = (el) => {
      if (!el) return 'null';
      if (el === document.body) return 'body';
      if (el === document.documentElement) return 'html';
      const parts = [];
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const tag = cur.tagName.toLowerCase();
        const parent = cur.parentElement;
        if (parent) {
          let idx = 1;
          let sib = cur.previousElementSibling;
          while (sib) {
            if (sib.tagName === cur.tagName) idx += 1;
            sib = sib.previousElementSibling;
          }
          parts.unshift(tag + ':nth-of-type(' + idx + ')');
        } else {
          parts.unshift(tag);
        }
        cur = parent;
      }
      return parts.join(' > ');
    };
    const isHidden = (el) => {
      let cur = el;
      while (cur) {
        if (cur.hasAttribute('hidden') || cur.hasAttribute('inert')) return true;
        const st = getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden') return true;
        cur = cur.parentElement;
      }
      return false;
    };
    const hasAriaHidden = (el) => {
      let cur = el;
      while (cur) {
        if (cur.getAttribute('aria-hidden') === 'true') return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const active = document.activeElement ?? document.body;
    const isBody = !active || active === document.body || active === document.documentElement;
    const activeSelector =
      !isBody && active.id && document.querySelectorAll('#' + CSS.escape(active.id)).length === 1
        ? '#' + active.id
        : getDomPath(active);

    let widgetContainer = null;
    if (!isBody) {
      let cur = active;
      while (cur && cur !== document.body) {
        const role = (cur.getAttribute('role') || '').trim().toLowerCase().split(/\\s+/)[0];
        if (WIDGET_ROLES.has(role) || cur.tagName === 'DIALOG') {
          widgetContainer = cur;
          break;
        }
        cur = cur.parentElement;
      }
    }

    const tabbable = Array.from(
      document.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => {
      if (isHidden(el) || el.getAttribute('aria-disabled') === 'true') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const scope = widgetContainer ?? (isBody ? null : active);
    const pageHasFocusableOutsideWidget =
      scope === null ? tabbable.length > 0 : tabbable.some((el) => !scope.contains(el));

    const modals = Array.from(
      document.querySelectorAll(
        '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], dialog',
      ),
    ).filter((el) => {
      if (el.tagName === 'DIALOG') {
        let isModal = false;
        try { isModal = el.matches('dialog:modal'); } catch { isModal = false; }
        if (!isModal && !(el.getAttribute('aria-modal') === 'true' && el.hasAttribute('open'))) {
          return false;
        }
      }
      if (isHidden(el) || hasAriaHidden(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const openModal = modals.length > 0 ? modals[modals.length - 1] : null;

    const adId = (!isBody ? active.getAttribute('aria-activedescendant') : null)?.trim() ?? '';
    let adEl = null;
    let activeDescendantDomValid = true;
    let activeDescendantDomReason = null;
    if (adId.length > 0) {
      adEl = document.getElementById(adId);
      if (!adEl) {
        activeDescendantDomValid = false;
        activeDescendantDomReason = 'DANGLING_ID';
      } else if (!adEl.isConnected) {
        activeDescendantDomValid = false;
        activeDescendantDomReason = 'DISCONNECTED';
      } else if (hasAriaHidden(adEl)) {
        activeDescendantDomValid = false;
        activeDescendantDomReason = 'ARIA_HIDDEN';
      } else if (isHidden(adEl)) {
        activeDescendantDomValid = false;
        activeDescendantDomReason = 'DISPLAY_NONE_OR_HIDDEN';
      }
    }

    const target = adId.length > 0 && activeDescendantDomValid && adEl ? adEl : active;
    let r = target.getBoundingClientRect();
    if (target.getClientRects) {
      const rects = Array.from(target.getClientRects()).filter((cr) => cr.width > 2 && cr.height > 2);
      if (rects.length > 1) {
        rects.sort((a, b) => b.width * b.height - a.width * a.height);
        r = rects[0];
      }
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let visLeft = Math.max(0, r.left);
    let visRight = Math.min(vw, r.right);
    let visTop = Math.max(0, r.top);
    let visBottom = Math.min(vh, r.bottom);
    let visuallyHiddenOrClipped = r.width <= 2 || r.height <= 2;
    let effectiveOpacity = 1;
    let cCur = target;
    while (cCur && cCur !== document.documentElement) {
      const st = getComputedStyle(cCur);
      if (st.display === 'none' || st.visibility === 'hidden') { visuallyHiddenOrClipped = true; break; }
      const op = parseFloat(st.opacity);
      if (!Number.isNaN(op)) effectiveOpacity *= op;
      if (cCur === target && st.pointerEvents === 'none') visuallyHiddenOrClipped = true;
      if (st.clip && st.clip !== 'auto') {
        const cm = st.clip.match(/rect\\(([^)]+)\\)/i);
        if (cm) {
          const vals = cm[1].split(/[,\\s]+/).map((v) => parseFloat(v));
          if (vals.length === 4 && vals.every((n) => !Number.isNaN(n)) && (vals[1] - vals[3] <= 2 || vals[2] - vals[0] <= 2)) {
            visuallyHiddenOrClipped = true;
          }
        }
      }
      if (st.clipPath && st.clipPath !== 'none' && /inset\\(\\s*(50|100)%|circle\\(\\s*0(?:px|%|\\s|\\))/i.test(st.clipPath)) {
        visuallyHiddenOrClipped = true;
      }
      if (cCur !== target && cCur !== document.body) {
        const cx = st.overflowX === 'hidden' || st.overflowX === 'clip' || st.overflowX === 'scroll' || st.overflowX === 'auto';
        const cy = st.overflowY === 'hidden' || st.overflowY === 'clip' || st.overflowY === 'scroll' || st.overflowY === 'auto';
        if (cx || cy) {
          const cr = cCur.getBoundingClientRect();
          if (cx) { visLeft = Math.max(visLeft, cr.left); visRight = Math.min(visRight, cr.right); }
          if (cy) { visTop = Math.max(visTop, cr.top); visBottom = Math.min(visBottom, cr.bottom); }
        }
      }
      cCur = cCur.parentElement;
    }
    if (effectiveOpacity <= 0.05 || visRight - visLeft <= 2 || visBottom - visTop <= 2) {
      visuallyHiddenOrClipped = true;
    }
    const targetInViewport = !visuallyHiddenOrClipped && r.width > 2 && r.height > 2 && visRight - visLeft > 2 && visBottom - visTop > 2;

    return {
      isBody,
      activeDomPath: getDomPath(active),
      activeSelector,
      widgetContainerDomPath: widgetContainer ? getDomPath(widgetContainer) : null,
      pageHasFocusableOutsideWidget,
      modalOpen: openModal !== null,
      modalSelector: openModal ? getDomPath(openModal) : null,
      focusInsideModal: openModal !== null && !isBody && openModal.contains(active),
      ariaActiveDescendant: adId,
      activeDescendantDomValid,
      activeDescendantDomReason,
      hasFocusedInteractive: !isBody && !visuallyHiddenOrClipped && r.width > 2 && r.height > 2,
      targetRect: { x: r.left, y: r.top, width: r.width, height: r.height },
      targetInViewport,
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      viewport: { width: vw, height: vh },
    };
  })()`) as Promise<GenericModalAndFocusSnapshot>;
}

async function checkActiveDescendantInAxTree(cdp: CDPSession): Promise<{ valid: boolean; reason?: string }> {
  const objectGroup = 'witness-ad';
  try {
    const evalRes = (await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const active = document.activeElement;
        const id = (active?.getAttribute?.('aria-activedescendant') || '').trim();
        return id ? document.getElementById(id) : null;
      })()`,
      objectGroup,
      returnByValue: false,
    })) as { result?: { objectId?: string } };
    if (!evalRes.result?.objectId) return { valid: false, reason: 'DANGLING_ID' };
    const desc = (await cdp.send('DOM.describeNode', {
      objectId: evalRes.result.objectId,
      depth: 0,
    })) as { node?: { backendNodeId?: number } };
    const backendId = desc.node?.backendNodeId;
    if (typeof backendId !== 'number') return { valid: false, reason: 'NOT_IN_AXTREE' };
    const axTree = (await cdp.send('Accessibility.getFullAXTree')) as {
      nodes: Array<{ backendDOMNodeId?: number; ignored: boolean; role?: { value?: string } }>;
    };
    const match = axTree.nodes.find(
      (n) =>
        n.backendDOMNodeId === backendId &&
        n.role?.value !== 'StaticText' &&
        n.role?.value !== 'InlineTextBox',
    );
    if (!match) return { valid: false, reason: 'NOT_IN_AXTREE' };
    if (match.ignored || match.role?.value === 'Ignored' || match.role?.value === 'none') {
      return { valid: false, reason: 'AX_IGNORED' };
    }
    return { valid: true };
  } finally {
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  }
}

async function checkNinePointFullyObscured(
  cdp: CDPSession,
  rect: { x: number; y: number; width: number; height: number },
  scroll: { x: number; y: number },
  viewport: { width: number; height: number },
): Promise<{ fullyObscured: boolean; obscuredPoints: number }> {
  const objectGroup = 'witness-occ';
  try {
    const evalRes = (await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const active = document.activeElement;
        if (!active) return null;
        const id = (active.getAttribute('aria-activedescendant') || '').trim();
        if (id) {
          const t = document.getElementById(id);
          if (t && t.isConnected) return t;
        }
        return active;
      })()`,
      objectGroup,
      returnByValue: false,
    })) as { result?: { objectId?: string } };
    const targetObjId = evalRes.result?.objectId;
    if (!targetObjId) return { fullyObscured: false, obscuredPoints: 0 };

    const desc = (await cdp.send('DOM.describeNode', {
      objectId: targetObjId,
      depth: 0,
    })) as { node?: { backendNodeId?: number } };
    const targetBackendId = desc.node?.backendNodeId;
    if (typeof targetBackendId !== 'number') return { fullyObscured: false, obscuredPoints: 0 };

    let obscuredPoints = 0;
    const fractions = [0.15, 0.5, 0.85];
    for (const fy of fractions) {
      for (const fx of fractions) {
        const vx = Math.max(0, Math.min(viewport.width - 1, Math.round(rect.x + rect.width * fx)));
        const vy = Math.max(0, Math.min(viewport.height - 1, Math.round(rect.y + rect.height * fy)));
        const x = Math.round(vx + scroll.x);
        const y = Math.round(vy + scroll.y);
        const loc = (await cdp.send('DOM.getNodeForLocation', {
          x,
          y,
          includeUserAgentShadowDOM: true,
        })) as { backendNodeId?: number };
        if (!loc.backendNodeId || loc.backendNodeId === targetBackendId) continue;

        let hitObjId: string | null = null;
        try {
          const r = (await cdp.send('DOM.resolveNode', {
            backendNodeId: loc.backendNodeId,
            objectGroup,
          })) as { object?: { objectId?: string } };
          hitObjId = r.object?.objectId ?? null;
        } catch {
          const fallback = (await cdp.send('DOM.getNodeForLocation', {
            x,
            y,
            includeUserAgentShadowDOM: false,
          })) as { backendNodeId?: number };
          if (fallback.backendNodeId === targetBackendId) continue;
          if (fallback.backendNodeId) {
            const r2 = (await cdp.send('DOM.resolveNode', {
              backendNodeId: fallback.backendNodeId,
              objectGroup,
            })) as { object?: { objectId?: string } };
            hitObjId = r2.object?.objectId ?? null;
          }
        }
        if (!hitObjId) continue;

        const cls = (await cdp.send('Runtime.callFunctionOn', {
          objectId: hitObjId,
          arguments: [{ objectId: targetObjId }],
          returnByValue: true,
          functionDeclaration: `function(targetEl) {
            const hitNode = this;
            const up = (n) => (n ? (n.parentNode || n.host || null) : null);
            let c = hitNode;
            while (c) { if (c === targetEl) return false; c = up(c); }
            const hitEl = hitNode.nodeType === 1 ? hitNode : hitNode.parentElement;
            if (!hitEl) return false;
            const lbl = hitEl.closest ? hitEl.closest('label') : null;
            if (lbl && (lbl.control === targetEl || (targetEl.id && lbl.htmlFor === targetEl.id))) return false;
            const ancestors = new Set();
            let t = targetEl;
            while (t) { ancestors.add(t); t = up(t); }
            if (ancestors.has(hitEl)) return false;
            let op = 1;
            let o = hitEl;
            while (o && o.nodeType === 1) {
              const st = getComputedStyle(o);
              if (st.display === 'none' || st.visibility === 'hidden') return false;
              op *= parseFloat(st.opacity || '1');
              o = o.parentElement;
            }
            if (op <= 0.05) return false;
            let w = hitEl;
            while (w && w.nodeType === 1 && !ancestors.has(w) && w !== document.body && w !== document.documentElement) {
              const st = getComputedStyle(w);
              const bg = st.backgroundColor;
              const m = bg && bg !== 'transparent' ? bg.match(/rgba?\\(([^)]+)\\)/i) : null;
              const parts = m ? m[1].split(/[,\\/\\s]+/).filter(Boolean) : [];
              const alpha = !m ? 0 : parts.length < 4 ? 1 : parseFloat(parts[3]);
              if (alpha > 0.05 || (st.backgroundImage && st.backgroundImage !== 'none')) return true;
              w = w.parentElement;
            }
            return hitNode.nodeType === 3 && (hitNode.textContent || '').trim().length > 0;
          }`,
        })) as { result?: { value?: boolean } };

        if (cls.result?.value === true) {
          obscuredPoints += 1;
        }
      }
    }

    return { fullyObscured: obscuredPoints === 9, obscuredPoints };
  } finally {
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  }
}

test("WCAG 4.1.2 (WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT): Name, Role, Value (ActiveDescendant AXTree Integrity)", async ({ page, baseURL }) => {
  const targetUrl = resolveTargetUrl(baseURL);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('Accessibility.enable');
  try {
    await preparePage(page, targetUrl);
    const trace: string[] = ["Tab","Tab","Enter","ArrowDown"];

    for (let i = 0; i < trace.length; i += 1) {
      await pressTraceKey(page, trace[i]);
      const st = await inspectGenericState(page);
      if (st.ariaActiveDescendant.length > 0) {
        expect(
          st.activeDescendantDomValid,
          `WCAG 4.1.2 Broken aria-activedescendant at step ${i + 1} (${trace[i]}): id="${st.ariaActiveDescendant}" failed DOM check (${st.activeDescendantDomReason})`,
        ).toBe(true);
        const ax = await checkActiveDescendantInAxTree(cdp);
        expect(
          ax.valid,
          `WCAG 4.1.2 Broken aria-activedescendant at step ${i + 1} (${trace[i]}): id="${st.ariaActiveDescendant}" failed CDP AXTree check (${ax.reason})`,
        ).toBe(true);
      }
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
});

test("WCAG 2.4.11 (WCAG_2_4_11_FOCUS_OBSCURED): Focus Not Obscured (Minimum)", async ({ page, baseURL }) => {
  const targetUrl = resolveTargetUrl(baseURL);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  try {
    await preparePage(page, targetUrl);
    const trace: string[] = ["Shift+Tab"];

    for (let i = 0; i < trace.length; i += 1) {
      await pressTraceKey(page, trace[i]);
      const st = await inspectGenericState(page);
      if (st.hasFocusedInteractive && st.targetInViewport && !(st.modalOpen && !st.focusInsideModal)) {
        const occ = await checkNinePointFullyObscured(cdp, st.targetRect, st.scroll, st.viewport);
        if (occ.fullyObscured) {
          // Persistence check: confirm occlusion persists past transient JS fade-out animations.
          await page.waitForTimeout(500);
          await settleTwoFrames(page);
          const settled = await inspectGenericState(page);
          if (
            settled.hasFocusedInteractive &&
            settled.targetInViewport &&
            !(settled.modalOpen && !settled.focusInsideModal)
          ) {
            const settledOcc = await checkNinePointFullyObscured(
              cdp,
              settled.targetRect,
              settled.scroll,
              settled.viewport,
            );
            expect(
              settledOcc.fullyObscured,
              `WCAG 2.4.11 Focus Not Obscured at step ${i + 1} (${trace[i]}): focused element ${settled.activeSelector} remained 100% obscured (${settledOcc.obscuredPoints}/9 CDP hit-test points) after settle`,
            ).toBe(false);
          }
        }
      }
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
});
