/**
 * CDP + DOM Snapshotter for A11y-BBC.
 *
 * Implements:
 * 1. CSS compositor freeze + 2-rAF deterministic frame settling.
 * 2. Effective Focus (f_eff) resolution across document.activeElement and
 *    aria-activedescendant, cross-checked against both DOM visibility/aria-hidden
 *    and CDP Accessibility.getFullAXTree.
 * 3. 4-Class Data-Symmetry Collection Quotienting for homogeneous collection item
 *    roles (option, menuitem, tab, gridcell, treeitem, row).
 * 4. 9-Point CDP DOM.getNodeForLocation occlusion analysis (WCAG 2.4.11 Level AA).
 * 5. Generic WAI-ARIA / native <dialog> modal detection and page tabbable census.
 *
 * Zero hardcoded URLs, element IDs, CSS classes, or widget names.
 */

import { createHash } from 'node:crypto';
import type { CDPSession, Page } from 'playwright';
import type {
  ActiveDescendantCheck,
  ActiveDescendantFailureReason,
  CanonicalState,
  CollectionQuotientInfo,
  EffectiveFocusState,
  ElementSummary,
  ModalState,
  OcclusionResult,
  OcclusionSample,
  QuotientPos,
  Rect,
  StatePredicates,
} from './types.js';

export const COMPOSITOR_FREEZE_CSS = `
*, *::before, *::after {
  transition: none !important;
  transition-duration: 0s !important;
  animation: none !important;
  animation-duration: 0s !important;
  scroll-behavior: auto !important;
  caret-color: transparent !important;
}
`;

const COMPOSITOR_FREEZE_INIT_SCRIPT = `(() => {
  const inject = () => {
    if (document.getElementById('__a11y_bbc_compositor_freeze__')) return;
    const style = document.createElement('style');
    style.id = '__a11y_bbc_compositor_freeze__';
    style.setAttribute('data-a11y-bbc-freeze', 'true');
    style.textContent = ${JSON.stringify(COMPOSITOR_FREEZE_CSS)};
    (document.head || document.documentElement).appendChild(style);
  };
  if (document.documentElement) {
    inject();
  } else {
    document.addEventListener('DOMContentLoaded', inject, { once: true });
  }
})();`;

interface RawAxProperty {
  type?: string;
  value?: unknown;
}

interface RawAxNode {
  nodeId: string;
  ignored: boolean;
  role?: RawAxProperty;
  name?: RawAxProperty;
  backendDOMNodeId?: number;
}

interface RawDomSnapshot {
  activeElement: ElementSummary;
  hasActiveDescendant: boolean;
  activeDescendantRawId: string;
  activeDescendantDomIssue: ActiveDescendantFailureReason | null;
  activeDescendantResolved: boolean;
  effectiveTarget: {
    selector: string;
    domPath: string;
    role: string;
    name: string;
    rect: Rect;
    inViewport: boolean;
    visuallyHiddenOrClipped: boolean;
    disabled: boolean;
    selected: boolean;
  };
  collection: CollectionQuotientInfo;
  modal: ModalState;
  expandedControlsSignature: string;
  inCompositeContext: boolean;
  pageHasFocusableOutsideWidget: boolean;
  pageTabbableDomPaths: string[];
  scrollX: number;
  scrollY: number;
  viewport: { width: number; height: number };
}

interface HitClassification {
  kind: 'self_or_descendant' | 'transparent_ancestor' | 'transparent_wrapper' | 'opaque_covering';
  coveringSelector?: string;
  coveringTag?: string;
  coveringRole?: string;
  coveringOpacity?: number;
}

export interface CdpSnapshotHandle {
  cdp: CDPSession;
  ensureCompositorFreeze(): Promise<void>;
  settleFrames(count?: number): Promise<void>;
  captureSnapshot(invokerContext?: {
    invokerDomPath: string | null;
    invokerSelector: string | null;
  }): Promise<CanonicalState>;
  detach(): Promise<void>;
}

/**
 * Installs the CSS compositor freeze init script on a Playwright page
 * (must be called before page.goto for initial loads) and attaches a CDP session
 * with DOM and Accessibility domains enabled.
 */
export async function attachCdpSnapshotter(page: Page): Promise<CdpSnapshotHandle> {
  await page.addInitScript(COMPOSITOR_FREEZE_INIT_SCRIPT);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('Accessibility.enable');

  const ensureCompositorFreeze = async (): Promise<void> => {
    await page.evaluate(
      `(() => {
        if (document.getElementById('__a11y_bbc_compositor_freeze__')) return;
        const style = document.createElement('style');
        style.id = '__a11y_bbc_compositor_freeze__';
        style.setAttribute('data-a11y-bbc-freeze', 'true');
        style.textContent = ${JSON.stringify(COMPOSITOR_FREEZE_CSS)};
        (document.head || document.documentElement).appendChild(style);
      })()`,
    );
  };

  const settleFrames = async (count = 2): Promise<void> => {
    const frames = Math.max(1, Math.floor(count));
    await page.evaluate(
      `new Promise((resolve) => {
        let remaining = ${frames};
        function step() {
          remaining -= 1;
          if (remaining <= 0) resolve();
          else requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      })`,
    );
  };

  const captureSnapshot = async (invokerContext?: {
    invokerDomPath: string | null;
    invokerSelector: string | null;
  }): Promise<CanonicalState> => {
    await ensureCompositorFreeze();
    return captureCanonicalState(page, cdp, invokerContext);
  };

  const detach = async (): Promise<void> => {
    try {
      await cdp.detach();
    } catch {
      // Page/context may already be closed.
    }
  };

  return {
    cdp,
    ensureCompositorFreeze,
    settleFrames,
    captureSnapshot,
    detach,
  };
}

/**
 * Evaluates DOM focus, aria-activedescendant, modal state, collection quotienting,
 * CDP Accessibility.getFullAXTree, and 9-point CDP DOM.getNodeForLocation occlusion.
 */
async function captureCanonicalState(
  page: Page,
  cdp: CDPSession,
  invokerContext?: { invokerDomPath: string | null; invokerSelector: string | null },
): Promise<CanonicalState> {
  const raw = await evaluateDomSnapshot(page);

  const objectGroup = 'a11y-bbc-snap';
  try {
    // 1. Resolve backendDOMNodeIds for activeElement and (if present) activeDescendant target
    const activeObj = await evalElementRemoteObject(
      cdp,
      'document.activeElement',
      objectGroup,
    );
    const activeBackendNodeId = activeObj
      ? await describeBackendNodeId(cdp, activeObj.objectId)
      : null;

    let adObj: { objectId: string } | null = null;
    let adBackendNodeId: number | null = null;
    if (raw.hasActiveDescendant && raw.activeDescendantResolved) {
      adObj = await evalElementRemoteObject(
        cdp,
        `(() => {
          const active = document.activeElement;
          if (!active) return null;
          const id = (active.getAttribute('aria-activedescendant') || '').trim();
          if (!id) return null;
          const root = active.getRootNode();
          if (root && typeof root.getElementById === 'function') {
            return root.getElementById(id) || document.getElementById(id);
          }
          return document.getElementById(id);
        })()`,
        objectGroup,
      );
      if (adObj) {
        adBackendNodeId = await describeBackendNodeId(cdp, adObj.objectId);
      }
    }

    // 2. Fetch CDP Accessibility.getFullAXTree and index by backendDOMNodeId
    let axNodes: RawAxNode[] = [];
    try {
      const axTreeResp = (await cdp.send('Accessibility.getFullAXTree')) as {
        nodes?: RawAxNode[];
      };
      axNodes = axTreeResp.nodes ?? [];
    } catch {
      axNodes = [];
    }
    const axByBackendId = indexAxTreeByBackendNodeId(axNodes);

    const activeAxNode =
      activeBackendNodeId !== null ? axByBackendId.get(activeBackendNodeId) : undefined;
    const adAxNode = adBackendNodeId !== null ? axByBackendId.get(adBackendNodeId) : undefined;

    // 3. Cross-check aria-activedescendant in both DOM and CDP AXTree
    let activeDescendantCheck: ActiveDescendantCheck | undefined;
    if (raw.hasActiveDescendant) {
      if (raw.activeDescendantDomIssue) {
        activeDescendantCheck = {
          rawId: raw.activeDescendantRawId,
          resolved: false,
          reason: raw.activeDescendantDomIssue,
          targetSelector: raw.activeDescendantResolved ? raw.effectiveTarget.selector : undefined,
          targetDomPath: raw.activeDescendantResolved ? raw.effectiveTarget.domPath : undefined,
        };
      } else if (!adAxNode) {
        activeDescendantCheck = {
          rawId: raw.activeDescendantRawId,
          resolved: false,
          reason: 'NOT_IN_AXTREE',
          targetSelector: raw.effectiveTarget.selector,
          targetDomPath: raw.effectiveTarget.domPath,
        };
      } else {
        const axRole = stringProp(adAxNode.role);
        const axName = stringProp(adAxNode.name);
        const isIgnoredRole =
          adAxNode.ignored ||
          axRole === 'Ignored' ||
          axRole === 'none' ||
          axRole === 'presentation';
        if (isIgnoredRole) {
          activeDescendantCheck = {
            rawId: raw.activeDescendantRawId,
            resolved: false,
            reason: 'AX_IGNORED',
            targetSelector: raw.effectiveTarget.selector,
            targetDomPath: raw.effectiveTarget.domPath,
            axRole,
            axName,
            axIgnored: adAxNode.ignored,
          };
        } else {
          activeDescendantCheck = {
            rawId: raw.activeDescendantRawId,
            resolved: true,
            targetSelector: raw.effectiveTarget.selector,
            targetDomPath: raw.effectiveTarget.domPath,
            axRole,
            axName,
            axIgnored: false,
          };
        }
      }
    }

    const activeDescendantValid =
      !raw.hasActiveDescendant || Boolean(activeDescendantCheck?.resolved);

    // 4. Determine effective focus target for AX metadata & 9-point occlusion check
    const useActiveDescendantAsTarget =
      raw.hasActiveDescendant && Boolean(activeDescendantCheck?.resolved) && adObj !== null;

    const effObj = useActiveDescendantAsTarget ? adObj : activeObj;
    const effBackendNodeId = useActiveDescendantAsTarget ? adBackendNodeId : activeBackendNodeId;
    const effAxNode = useActiveDescendantAsTarget ? adAxNode : activeAxNode;

    const effTargetRect = useActiveDescendantAsTarget
      ? raw.effectiveTarget.rect
      : raw.activeElement.rect;
    const effTargetInViewport = useActiveDescendantAsTarget
      ? raw.effectiveTarget.inViewport
      : raw.activeElement.inViewport;
    const effTargetVisuallyHiddenOrClipped = useActiveDescendantAsTarget
      ? raw.effectiveTarget.visuallyHiddenOrClipped
      : raw.activeElement.visuallyHiddenOrClipped;
    const effTargetSelector = useActiveDescendantAsTarget
      ? raw.effectiveTarget.selector
      : raw.activeElement.selector;
    const effTargetDomPath = useActiveDescendantAsTarget
      ? raw.effectiveTarget.domPath
      : raw.activeElement.domPath;

    // 5. 9-Point CDP DOM.getNodeForLocation occlusion check (WCAG 2.4.11 Level AA)
    // Skip sr-only / visually-hidden / overflow-clipped / pointer-events:none controls.
    const shouldCheckOcclusion =
      !raw.activeElement.isBody &&
      effObj !== null &&
      effBackendNodeId !== null &&
      effTargetRect.width > 2 &&
      effTargetRect.height > 2 &&
      effTargetInViewport &&
      !effTargetVisuallyHiddenOrClipped;

    const occlusion = shouldCheckOcclusion
      ? await runNinePointOcclusionCheck(
          cdp,
          effObj.objectId,
          effBackendNodeId,
          effTargetSelector,
          effTargetDomPath,
          effTargetRect,
          raw.viewport,
          { x: raw.scrollX, y: raw.scrollY },
          objectGroup,
        )
      : emptyOcclusionResult(effTargetSelector, effTargetDomPath, effTargetRect);

    // 6. Assemble EffectiveFocusState with 4-class collection quotienting
    const effAxRole = stringProp(effAxNode?.role) || raw.effectiveTarget.role || raw.activeElement.role || '';
    const effAxName = stringProp(effAxNode?.name) || raw.effectiveTarget.name || raw.activeElement.name || '';
    const effAxIgnored = Boolean(effAxNode?.ignored);

    const effectiveFocus: EffectiveFocusState = {
      activeElement: raw.activeElement,
      hasActiveDescendant: raw.hasActiveDescendant,
      activeDescendantCheck,
      effectiveSelector: useActiveDescendantAsTarget
        ? raw.effectiveTarget.selector
        : raw.activeElement.selector,
      effectiveDomPath: useActiveDescendantAsTarget
        ? raw.effectiveTarget.domPath
        : raw.activeElement.domPath,
      effectiveRole: effAxRole,
      effectiveName: effAxName,
      collection: raw.collection,
      quotientPos: raw.collection.quotientPos,
      quotientDisabled: raw.collection.disabled,
      quotientSelected: raw.collection.selected,
      concreteNodeKey: `${raw.activeElement.domPath}::${
        raw.hasActiveDescendant
          ? raw.activeDescendantResolved
            ? raw.effectiveTarget.domPath
            : `BROKEN(${raw.activeDescendantRawId})`
          : raw.activeElement.domPath
      }`,
      axRole: effAxRole,
      axName: effAxName,
      axIgnored: effAxIgnored,
    };

    // 7. Invoker context & atomic predicates for Safety-LTL_f
    const invokerDomPath = raw.modal.modalOpen ? (invokerContext?.invokerDomPath ?? null) : null;
    const invokerSelector = raw.modal.modalOpen ? (invokerContext?.invokerSelector ?? null) : null;

    // Note: focusOnInvoker is evaluated against the trace's invoker when closing a modal.
    // The BFS/monitor supplies the previous state's invoker when checking the transition.
    const focusOnInvoker =
      Boolean(invokerContext?.invokerDomPath) &&
      !raw.activeElement.isBody &&
      raw.activeElement.domPath === invokerContext?.invokerDomPath;

    const hasFocusedInteractiveElement =
      !raw.activeElement.isBody &&
      (raw.activeElement.isInteractive || useActiveDescendantAsTarget) &&
      effTargetRect.width > 2 &&
      effTargetRect.height > 2 &&
      !effTargetVisuallyHiddenOrClipped;

    const predicates: StatePredicates = {
      modalOpen: raw.modal.modalOpen,
      focusInsideModal: raw.modal.focusInsideModal,
      focusOnInvoker,
      hasActiveDescendant: raw.hasActiveDescendant,
      activeDescendantValidInAXTree: activeDescendantValid,
      hasFocusedInteractiveElement,
      focusFullyObscured: occlusion.fullyObscured,
    };

    // 8. Canonical State Abstraction Key (4-class Data-Symmetry Collection Quotienting)
    // If activeElement itself is a collection item (e.g. roving tabindex role="tab"/"menuitem"),
    // abstract its concrete domPath to its collection container + quotient tuple.
    // If activeElement is a container (e.g. role="combobox") with aria-activedescendant pointing
    // to a collection item (role="option"), activeElement.domPath is already invariant across all
    // N options, and the option is abstracted purely by (collectionContainer, collectionRole, pos, disabled, selected).
    const activeItselfIsCollectionItem =
      !raw.hasActiveDescendant && raw.collection.isCollectionItem;

    const canonicalPayload = {
      activeIdentity: activeItselfIsCollectionItem
        ? `COLLECTION(${raw.collection.collectionContainerDomPath ?? 'root'}::${raw.collection.collectionRole ?? 'item'})`
        : raw.activeElement.domPath,
      collectionContainer: raw.collection.isCollectionItem
        ? raw.collection.collectionContainerDomPath
        : null,
      collectionRole: raw.collection.isCollectionItem ? raw.collection.collectionRole : null,
      quotientPos: raw.collection.quotientPos,
      quotientDisabled: raw.collection.disabled,
      quotientSelected: raw.collection.selected,
      modalOpen: raw.modal.modalOpen,
      modalDomPath: raw.modal.modalDomPath,
      focusInsideModal: raw.modal.focusInsideModal,
      expandedControlsSignature: raw.expandedControlsSignature,
      hasActiveDescendant: raw.hasActiveDescendant,
      activeDescendantValid,
      activeDescendantFailureReason: activeDescendantCheck?.reason ?? null,
      focusFullyObscured: occlusion.fullyObscured,
      invokerDomPath,
    };

    const canonicalKey = JSON.stringify(canonicalPayload);
    const id = `S_${createHash('sha1').update(canonicalKey).digest('hex').slice(0, 10)}`;

    return {
      id,
      canonicalKey,
      focus: effectiveFocus,
      modal: raw.modal,
      occlusion,
      expandedControlsSignature: raw.expandedControlsSignature,
      inCompositeContext: raw.inCompositeContext,
      pageHasFocusableOutsideWidget: raw.pageHasFocusableOutsideWidget,
      pageTabbableDomPaths: raw.pageTabbableDomPaths,
      scrollY: raw.scrollY,
      invokerDomPath,
      invokerSelector,
      predicates,
    };
  } finally {
    try {
      await cdp.send('Runtime.releaseObjectGroup', { objectGroup });
    } catch {
      // Ignore cleanup errors if target closed.
    }
  }
}

async function evalElementRemoteObject(
  cdp: CDPSession,
  expression: string,
  objectGroup: string,
): Promise<{ objectId: string } | null> {
  try {
    const res = (await cdp.send('Runtime.evaluate', {
      expression,
      objectGroup,
      returnByValue: false,
    })) as {
      result?: { type?: string; subtype?: string; objectId?: string };
    };
    if (
      res.result &&
      res.result.type === 'object' &&
      res.result.subtype !== 'null' &&
      res.result.objectId
    ) {
      return { objectId: res.result.objectId };
    }
    return null;
  } catch {
    return null;
  }
}

async function describeBackendNodeId(
  cdp: CDPSession,
  objectId: string,
): Promise<number | null> {
  try {
    const desc = (await cdp.send('DOM.describeNode', {
      objectId,
      depth: 0,
    })) as { node?: { backendNodeId?: number } };
    return desc.node?.backendNodeId ?? null;
  } catch {
    return null;
  }
}

function indexAxTreeByBackendNodeId(nodes: RawAxNode[]): Map<number, RawAxNode> {
  const map = new Map<number, RawAxNode>();
  for (const node of nodes) {
    if (typeof node.backendDOMNodeId !== 'number') continue;
    const role = stringProp(node.role);
    if (role === 'InlineTextBox' || role === 'StaticText') continue;
    const existing = map.get(node.backendDOMNodeId);
    if (!existing) {
      map.set(node.backendDOMNodeId, node);
    } else if (existing.ignored && !node.ignored) {
      map.set(node.backendDOMNodeId, node);
    }
  }
  return map;
}

function stringProp(prop?: RawAxProperty): string {
  if (!prop || prop.value === undefined || prop.value === null) return '';
  return String(prop.value);
}

function emptyOcclusionResult(
  targetSelector: string,
  targetDomPath: string,
  targetRect: Rect,
): OcclusionResult {
  return {
    checked: false,
    targetSelector,
    targetDomPath,
    targetRect,
    totalPoints: 0,
    obscuredPoints: 0,
    obscuredFraction: 0,
    fullyObscured: false,
    partiallyObscured: false,
    samples: [],
  };
}

/**
 * 9-Point CDP DOM.getNodeForLocation Occlusion Check (WCAG 2.4.11 Level AA).
 * Samples a 3x3 inset grid at (15%, 50%, 85%) x (15%, 50%, 85%) of the focused
 * element's bounding box (clamped inside the viewport).
 */
async function runNinePointOcclusionCheck(
  cdp: CDPSession,
  targetObjectId: string,
  targetBackendNodeId: number,
  targetSelector: string,
  targetDomPath: string,
  targetRect: Rect,
  viewport: { width: number; height: number },
  scroll: { x: number; y: number },
  objectGroup: string,
): Promise<OcclusionResult> {
  const fractions = [0.15, 0.5, 0.85];
  const samples: OcclusionSample[] = [];
  let obscuredPoints = 0;
  let primaryCoveringSelector: string | undefined;
  let primaryCoveringSummary: string | undefined;

  for (const fy of fractions) {
    for (const fx of fractions) {
      const rawX = targetRect.x + targetRect.width * fx;
      const rawY = targetRect.y + targetRect.height * fy;
      const vx = Math.max(0, Math.min(Math.max(0, viewport.width - 1), Math.round(rawX)));
      const vy = Math.max(0, Math.min(Math.max(0, viewport.height - 1), Math.round(rawY)));
      // CDP DOM.getNodeForLocation expects document (page) coordinates, not viewport coordinates.
      const docX = Math.round(vx + scroll.x);
      const docY = Math.round(vy + scroll.y);

      const sample = await probePointOcclusion(
        cdp,
        docX,
        docY,
        targetObjectId,
        targetBackendNodeId,
        objectGroup,
      );
      samples.push(sample);
      if (sample.hitOpaqueCovering) {
        obscuredPoints += 1;
        if (!primaryCoveringSelector && sample.coveringSelector) {
          primaryCoveringSelector = sample.coveringSelector;
          const rolePart = sample.coveringRole ? ` [role="${sample.coveringRole}"]` : '';
          primaryCoveringSummary = `${sample.coveringSelector} (<${sample.coveringTag ?? 'element'}>${rolePart})`;
        }
      }
    }
  }

  const totalPoints = samples.length;
  const obscuredFraction = totalPoints > 0 ? obscuredPoints / totalPoints : 0;
  const fullyObscured = totalPoints > 0 && obscuredPoints === totalPoints;
  const partiallyObscured = obscuredPoints > 0 && obscuredPoints < totalPoints;

  return {
    checked: true,
    targetSelector,
    targetDomPath,
    targetRect,
    totalPoints,
    obscuredPoints,
    obscuredFraction,
    fullyObscured,
    partiallyObscured,
    coveringSelector: primaryCoveringSelector,
    coveringSummary: primaryCoveringSummary,
    samples,
  };
}

async function probePointOcclusion(
  cdp: CDPSession,
  x: number,
  y: number,
  targetObjectId: string,
  targetBackendNodeId: number,
  objectGroup: string,
): Promise<OcclusionSample> {
  try {
    const loc = (await cdp.send('DOM.getNodeForLocation', {
      x,
      y,
      includeUserAgentShadowDOM: true,
    })) as { backendNodeId?: number };

    const hitBackendNodeId = loc.backendNodeId;
    if (hitBackendNodeId === undefined) {
      return {
        x,
        y,
        hitSelfOrDescendant: false,
        hitTransparentAncestor: true,
        hitOpaqueCovering: false,
      };
    }

    if (hitBackendNodeId === targetBackendNodeId) {
      return {
        x,
        y,
        hitSelfOrDescendant: true,
        hitTransparentAncestor: false,
        hitOpaqueCovering: false,
        hitBackendNodeId,
      };
    }

    let hitObjectId = await resolveBackendNodeToObjectId(cdp, hitBackendNodeId, objectGroup);

    // Chromium refuses DOM.resolveNode on internal User-Agent Shadow DOM nodes (e.g., <input>
    // editing div). When that happens, resolve the light-DOM host at the exact same pixel.
    if (!hitObjectId) {
      const hostLoc = (await cdp.send('DOM.getNodeForLocation', {
        x,
        y,
        includeUserAgentShadowDOM: false,
      })) as { backendNodeId?: number };
      if (hostLoc.backendNodeId === targetBackendNodeId) {
        return {
          x,
          y,
          hitSelfOrDescendant: true,
          hitTransparentAncestor: false,
          hitOpaqueCovering: false,
          hitBackendNodeId,
        };
      }
      if (hostLoc.backendNodeId !== undefined) {
        hitObjectId = await resolveBackendNodeToObjectId(cdp, hostLoc.backendNodeId, objectGroup);
      }
    }

    if (!hitObjectId) {
      return {
        x,
        y,
        hitSelfOrDescendant: false,
        hitTransparentAncestor: true,
        hitOpaqueCovering: false,
        hitBackendNodeId,
      };
    }

    const classification = await classifyHitNodeAgainstTarget(cdp, hitObjectId, targetObjectId);
    if (classification.kind === 'self_or_descendant') {
      return {
        x,
        y,
        hitSelfOrDescendant: true,
        hitTransparentAncestor: false,
        hitOpaqueCovering: false,
        hitBackendNodeId,
      };
    }
    if (classification.kind === 'opaque_covering') {
      return {
        x,
        y,
        hitSelfOrDescendant: false,
        hitTransparentAncestor: false,
        hitOpaqueCovering: true,
        hitBackendNodeId,
        coveringSelector: classification.coveringSelector,
        coveringTag: classification.coveringTag,
        coveringRole: classification.coveringRole,
        coveringOpacity: classification.coveringOpacity,
      };
    }
    return {
      x,
      y,
      hitSelfOrDescendant: false,
      hitTransparentAncestor: true,
      hitOpaqueCovering: false,
      hitBackendNodeId,
    };
  } catch {
    return {
      x,
      y,
      hitSelfOrDescendant: false,
      hitTransparentAncestor: true,
      hitOpaqueCovering: false,
    };
  }
}

async function resolveBackendNodeToObjectId(
  cdp: CDPSession,
  backendNodeId: number,
  objectGroup: string,
): Promise<string | null> {
  try {
    const resolved = (await cdp.send('DOM.resolveNode', {
      backendNodeId,
      objectGroup,
    })) as { object?: { objectId?: string } };
    return resolved.object?.objectId ?? null;
  } catch {
    return null;
  }
}

async function classifyHitNodeAgainstTarget(
  cdp: CDPSession,
  hitObjectId: string,
  targetObjectId: string,
): Promise<HitClassification> {
  const res = (await cdp.send('Runtime.callFunctionOn', {
    objectId: hitObjectId,
    arguments: [{ objectId: targetObjectId }],
    returnByValue: true,
    functionDeclaration: `function(targetEl) {
      const hitNode = this;
      if (!hitNode || !targetEl) return { kind: 'transparent_wrapper' };

      const getParentOrHost = (n) => {
        if (!n) return null;
        if (n.parentNode) return n.parentNode;
        if (n.host) return n.host;
        return null;
      };

      // 1. Check if hitNode is targetEl or a descendant (piercing shadow roots)
      let cur = hitNode;
      while (cur) {
        if (cur === targetEl) return { kind: 'self_or_descendant' };
        cur = getParentOrHost(cur);
      }

      const hitEl = hitNode.nodeType === 1 ? hitNode : hitNode.parentElement;
      if (!hitEl) return { kind: 'transparent_wrapper' };

      // 1b. A <label> associated with a focused form control is part of the same UI control
      const hitLabel = hitEl.closest ? hitEl.closest('label') : null;
      if (hitLabel && (hitLabel.control === targetEl || (targetEl.id && hitLabel.htmlFor === targetEl.id))) {
        return { kind: 'self_or_descendant' };
      }

      // 2. Check if hitEl is an ancestor of targetEl
      const targetAncestors = new Set();
      let tCur = targetEl;
      while (tCur) {
        targetAncestors.add(tCur);
        tCur = getParentOrHost(tCur);
      }
      if (targetAncestors.has(hitEl)) {
        const tz = parseInt(getComputedStyle(targetEl).zIndex, 10);
        if (Number.isNaN(tz) || tz >= 0) {
          return { kind: 'transparent_ancestor' };
        }
      }

      // 3. Verify covering branch is not visually invisible (opacity: 0 / hidden)
      let effectiveOpacity = 1;
      let opCur = hitEl;
      while (opCur && opCur.nodeType === 1) {
        const st = getComputedStyle(opCur);
        if (st.display === 'none' || st.visibility === 'hidden') {
          return { kind: 'transparent_wrapper' };
        }
        const op = parseFloat(st.opacity);
        if (!Number.isNaN(op)) effectiveOpacity *= op;
        opCur = opCur.parentElement;
      }
      if (effectiveOpacity <= 0.05) {
        return { kind: 'transparent_wrapper' };
      }

      const parseBgAlpha = (colorStr) => {
        if (!colorStr || colorStr === 'transparent') return 0;
        const m = colorStr.match(/rgba?\\(([^)]+)\\)/i);
        if (!m) return 1;
        const parts = m[1].split(/[,\\/\\s]+/).filter(Boolean);
        if (parts.length < 4) return 1;
        const alpha = parseFloat(parts[3]);
        return Number.isNaN(alpha) ? 1 : alpha;
      };

      const buildSelector = (el) => {
        if (el.id) {
          const escaped = CSS.escape(el.id);
          if (document.querySelectorAll('#' + escaped).length === 1) {
            return '#' + escaped;
          }
        }
        const parts = [];
        let node = el;
        while (node && node.nodeType === 1 && node !== document.documentElement) {
          const tag = node.tagName.toLowerCase();
          if (node.parentElement) {
            const siblings = Array.from(node.parentElement.children).filter(
              (c) => c.tagName === node.tagName
            );
            if (siblings.length > 1) {
              parts.unshift(tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')');
            } else {
              parts.unshift(tag);
            }
          } else {
            parts.unshift(tag);
          }
          node = node.parentElement;
        }
        return parts.join(' > ') || el.tagName.toLowerCase();
      };

      // 4. Walk from hitEl up to lowest common ancestor with targetEl to check for opaque paint
      const replacedTags = new Set(['IMG', 'SVG', 'CANVAS', 'VIDEO', 'IFRAME']);
      let hasOpaquePaint = hitNode.nodeType === 3 && (hitNode.textContent || '').trim().length > 0;
      let representative = hitEl;

      let walk = hitEl;
      while (
        walk &&
        walk.nodeType === 1 &&
        !targetAncestors.has(walk) &&
        walk !== document.body &&
        walk !== document.documentElement
      ) {
        const st = getComputedStyle(walk);
        const bgAlpha = parseBgAlpha(st.backgroundColor);
        const hasBgImage = st.backgroundImage && st.backgroundImage !== 'none';
        const hasBackdrop =
          (st.backdropFilter && st.backdropFilter !== 'none') ||
          (st.webkitBackdropFilter && st.webkitBackdropFilter !== 'none');
        const isPositioned = st.position === 'fixed' || st.position === 'sticky' || st.position === 'absolute';

        if (bgAlpha > 0.05 || hasBgImage || hasBackdrop || replacedTags.has(walk.tagName)) {
          hasOpaquePaint = true;
          representative = walk;
        } else if (isPositioned && hasOpaquePaint) {
          representative = walk;
        }
        walk = walk.parentElement;
      }

      if (!hasOpaquePaint) {
        return { kind: 'transparent_wrapper' };
      }

      return {
        kind: 'opaque_covering',
        coveringSelector: buildSelector(representative),
        coveringTag: representative.tagName.toLowerCase(),
        coveringRole: representative.getAttribute('role') || undefined,
        coveringOpacity: Number(effectiveOpacity.toFixed(3)),
      };
    }`,
  })) as { result?: { value?: HitClassification } };

  return res.result?.value ?? { kind: 'transparent_wrapper' };
}

/**
 * Collects DOM-side focus, aria-activedescendant, 4-class collection quotienting,
 * modal state, expanded-controls signature, and page tabbable census in one round-trip.
 * Evaluated as a raw JS string so bundlers (tsx/esbuild keepNames) cannot inject
 * Node-only helpers like `__name` into the browser execution context.
 */
async function evaluateDomSnapshot(page: Page): Promise<RawDomSnapshot> {
  return page.evaluate(DOM_SNAPSHOT_EXPRESSION) as Promise<RawDomSnapshot>;
}

const DOM_SNAPSHOT_EXPRESSION = `(() => {
  const COLLECTION_ITEM_ROLES = new Set([
    'option',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'tab',
    'gridcell',
    'treeitem',
    'row',
  ]);

  const COLLECTION_CONTAINER_ROLES = new Set([
    'listbox',
    'menu',
    'menubar',
    'tablist',
    'tree',
    'grid',
    'treegrid',
    'rowgroup',
    'table',
  ]);

  const COMPOSITE_ROLES = new Set([
    'combobox',
    'listbox',
    'toolbar',
    'tablist',
    'tab',
    'menu',
    'menubar',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'tree',
    'treeitem',
    'grid',
    'gridcell',
    'treegrid',
    'slider',
    'spinbutton',
    'radiogroup',
    'radio',
  ]);

  const WIDGET_CONTAINER_ROLES = new Set([
    'toolbar',
    'tablist',
    'menu',
    'menubar',
    'listbox',
    'tree',
    'grid',
    'treegrid',
    'radiogroup',
    'combobox',
    'dialog',
    'alertdialog',
  ]);

  const INTERACTIVE_ROLES = new Set([
    'button',
    'link',
    'textbox',
    'searchbox',
    'checkbox',
    'radio',
    'switch',
    'combobox',
    'listbox',
    'option',
    'tab',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'slider',
    'spinbutton',
    'treeitem',
    'gridcell',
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
        let index = 1;
        let sib = cur.previousElementSibling;
        while (sib) {
          if (sib.tagName === cur.tagName) index += 1;
          sib = sib.previousElementSibling;
        }
        parts.unshift(tag + ':nth-of-type(' + index + ')');
      } else {
        parts.unshift(tag);
      }
      cur = parent;
    }
    return parts.join(' > ');
  };

  const getReadableSelector = (el) => {
    if (!el) return 'null';
    if (el === document.body) return 'body';
    if (el === document.documentElement) return 'html';
    if (el.id) {
      const escaped = CSS.escape(el.id);
      if (document.querySelectorAll('#' + escaped).length === 1) {
        return '#' + escaped;
      }
    }
    return getDomPath(el);
  };

  const getExplicitRole = (el) => {
    const raw = el.getAttribute('role');
    if (!raw) return null;
    const first = raw.trim().toLowerCase().split(/\\s+/)[0];
    return first || null;
  };

  const getImplicitRole = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'button') return 'button';
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return el.hasAttribute('multiple') ? 'listbox' : 'combobox';
    if (tag === 'option') return 'option';
    if (tag === 'dialog') return 'dialog';
    if (tag === 'summary') return 'button';
    if (tag === 'input') {
      const type = (el.type || 'text').toLowerCase();
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'search') return 'searchbox';
      return 'textbox';
    }
    return null;
  };

  const getEffectiveRole = (el) => getExplicitRole(el) ?? getImplicitRole(el);

  const getAccessibleNameHint = (el) => {
    const ariaLabel = el.getAttribute('aria-label')?.trim();
    if (ariaLabel) return ariaLabel;
    const labelledBy = el.getAttribute('aria-labelledby')?.trim();
    if (labelledBy) {
      const parts = labelledBy
        .split(/\\s+/)
        .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
        .filter(Boolean);
      if (parts.length > 0) return parts.join(' ');
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      if (el.id) {
        const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (lbl?.textContent?.trim()) return lbl.textContent.trim();
      }
      const parentLabel = el.closest('label');
      if (parentLabel?.textContent?.trim()) return parentLabel.textContent.trim();
    }
    return (el.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  };

  const hasAriaHiddenAncestor = (el) => {
    let cur = el;
    while (cur) {
      if (cur.getAttribute('aria-hidden') === 'true') return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const isElementHiddenOrInert = (el) => {
    let cur = el;
    while (cur) {
      if (cur.hasAttribute('hidden') || cur.hasAttribute('inert')) return true;
      const st = getComputedStyle(cur);
      if (st.display === 'none' || st.visibility === 'hidden') return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const getRectAndViewport = (el) => {
    let r = el.getBoundingClientRect();
    // For multi-line inline elements (e.g. wrapped links), use the largest non-empty
    // client rect so 9-point sampling does not land in sparse union whitespace.
    if (el.getClientRects) {
      const rects = Array.from(el.getClientRects()).filter((cr) => cr.width > 2 && cr.height > 2);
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

    // Check sr-only / visually-hidden / pointer-events:none / overflow-clipped ancestors
    let visuallyHiddenOrClipped = r.width <= 2 || r.height <= 2;
    let effectiveOpacity = 1;
    let cur = el;
    while (cur && cur !== document.documentElement) {
      const st = getComputedStyle(cur);
      if (st.display === 'none' || st.visibility === 'hidden') {
        visuallyHiddenOrClipped = true;
        break;
      }
      const op = parseFloat(st.opacity);
      if (!Number.isNaN(op)) effectiveOpacity *= op;
      if (cur === el && st.pointerEvents === 'none') {
        visuallyHiddenOrClipped = true;
      }
      // Classic sr-only CSS: clip: rect(0, 0, 0, 0) / clip: rect(1px, 1px, 1px, 1px)
      if (st.clip && st.clip !== 'auto') {
        const cm = st.clip.match(/rect\\(([^)]+)\\)/i);
        if (cm) {
          const vals = cm[1].split(/[,\\s]+/).map((v) => parseFloat(v));
          if (vals.length === 4 && vals.every((n) => !Number.isNaN(n))) {
            const clipH = vals[2] - vals[0];
            const clipW = vals[1] - vals[3];
            if (clipW <= 2 || clipH <= 2) {
              visuallyHiddenOrClipped = true;
            }
          }
        }
      }
      // Modern sr-only CSS: clip-path: inset(50%) / inset(100%) / circle(0...)
      if (st.clipPath && st.clipPath !== 'none') {
        if (/inset\\(\\s*(50|100)%|circle\\(\\s*0(?:px|%|\\s|\\))/i.test(st.clipPath)) {
          visuallyHiddenOrClipped = true;
        }
      }
      // Intersect with clipping overflow ancestors (skipping body/html)
      if (cur !== el && cur !== document.body) {
        const ox = st.overflowX;
        const oy = st.overflowY;
        const clipsX = ox === 'hidden' || ox === 'clip' || ox === 'scroll' || ox === 'auto';
        const clipsY = oy === 'hidden' || oy === 'clip' || oy === 'scroll' || oy === 'auto';
        if (clipsX || clipsY) {
          const cr = cur.getBoundingClientRect();
          if (clipsX) {
            visLeft = Math.max(visLeft, cr.left);
            visRight = Math.min(visRight, cr.right);
          }
          if (clipsY) {
            visTop = Math.max(visTop, cr.top);
            visBottom = Math.min(visBottom, cr.bottom);
          }
        }
      }
      cur = cur.parentElement;
    }

    if (effectiveOpacity <= 0.05) {
      visuallyHiddenOrClipped = true;
    }
    const visWidth = visRight - visLeft;
    const visHeight = visBottom - visTop;
    if (visWidth <= 2 || visHeight <= 2) {
      visuallyHiddenOrClipped = true;
    }
    const inViewport = r.width > 2 && r.height > 2 && visWidth > 2 && visHeight > 2;
    return {
      rect: {
        x: Number(r.left.toFixed(2)),
        y: Number(r.top.toFixed(2)),
        width: Number(r.width.toFixed(2)),
        height: Number(r.height.toFixed(2)),
      },
      inViewport,
      visuallyHiddenOrClipped,
    };
  };

  const isCrossPageNavLink = (el) => {
    if (el.tagName.toLowerCase() !== 'a' || !el.hasAttribute('href')) return false;
    const role = getExplicitRole(el);
    if (role && role !== 'link') return false;
    if (
      el.hasAttribute('aria-haspopup') ||
      el.hasAttribute('aria-expanded') ||
      el.hasAttribute('aria-controls')
    ) {
      return false;
    }
    const rawHref = (el.getAttribute('href') || '').trim();
    if (!rawHref || rawHref.startsWith('#') || rawHref.toLowerCase().startsWith('javascript:')) {
      return false;
    }
    try {
      const targetUrl = new URL(rawHref, window.location.href);
      return (
        targetUrl.origin !== window.location.origin ||
        targetUrl.pathname !== window.location.pathname ||
        targetUrl.search !== window.location.search
      );
    } catch {
      return false;
    }
  };

  const isNativeInteractive = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'button' || tag === 'select' || tag === 'textarea' || tag === 'summary') {
      return true;
    }
    if (tag === 'a' && el.hasAttribute('href')) return true;
    if (tag === 'input' && (el.type || 'text').toLowerCase() !== 'hidden') return true;
    const role = getExplicitRole(el);
    if (role && INTERACTIVE_ROLES.has(role)) return true;
    const tabIdx = el.getAttribute('tabindex');
    if (tabIdx !== null && tabIdx.trim() !== '') return true;
    return false;
  };

  const isTextEntryElement = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'textarea') return true;
    if (tag === 'input') {
      const type = (el.type || 'text').toLowerCase();
      return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'hidden'].includes(type);
    }
    if (el.getAttribute('contenteditable') === 'true') return true;
    return false;
  };

  const findWidgetContainer = (el) => {
    let cur = el;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const role = getExplicitRole(cur) ?? (cur.tagName === 'DIALOG' ? 'dialog' : null);
      if (role && WIDGET_CONTAINER_ROLES.has(role)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const active = document.activeElement ?? document.body;
  const isBody = !active || active === document.body || active === document.documentElement;
  const activeRole = isBody ? 'document' : getEffectiveRole(active);
  const activeRectInfo = getRectAndViewport(active);
  const activeWidgetContainer = isBody ? null : findWidgetContainer(active);
  const activeWidgetRole = activeWidgetContainer ? getEffectiveRole(activeWidgetContainer) : null;
  const activeDirection = getComputedStyle(active).direction === 'rtl' ? 'rtl' : 'ltr';

  const activeHasCompositeAttr =
    !isBody &&
    (active.hasAttribute('aria-expanded') ||
      active.hasAttribute('aria-haspopup') ||
      active.hasAttribute('aria-activedescendant') ||
      active.hasAttribute('aria-controls'));

  const activeIsComposite =
    !isBody &&
    ((activeRole !== null && COMPOSITE_ROLES.has(activeRole)) ||
      (activeWidgetRole !== null && COMPOSITE_ROLES.has(activeWidgetRole)) ||
      activeHasCompositeAttr);

  const activeSummary = {
    tagName: active.tagName.toLowerCase(),
    inputType: active.tagName.toLowerCase() === 'input' ? (active.type || 'text').toLowerCase() : null,
    role: activeRole,
    name: isBody ? '' : getAccessibleNameHint(active),
    selector: getReadableSelector(active),
    domPath: getDomPath(active),
    isBody,
    isInteractive: !isBody && isNativeInteractive(active),
    isTextEntry: !isBody && isTextEntryElement(active),
    isComposite: activeIsComposite,
    isCrossPageLink: !isBody && isCrossPageNavLink(active),
    visuallyHiddenOrClipped: isBody ? false : activeRectInfo.visuallyHiddenOrClipped,
    ariaExpanded: active.getAttribute('aria-expanded'),
    ariaHaspopup: active.getAttribute('aria-haspopup'),
    ariaActiveDescendant: active.getAttribute('aria-activedescendant'),
    ariaControls: active.getAttribute('aria-controls'),
    ariaDisabled: active.getAttribute('aria-disabled') === 'true' || active.hasAttribute('disabled'),
    ariaSelected:
      active.getAttribute('aria-selected') === 'true' ||
      active.getAttribute('aria-checked') === 'true' ||
      active.getAttribute('aria-pressed') === 'true',
    direction: activeDirection,
    widgetContainerSelector: activeWidgetContainer ? getReadableSelector(activeWidgetContainer) : null,
    widgetContainerDomPath: activeWidgetContainer ? getDomPath(activeWidgetContainer) : null,
    widgetContainerRole: activeWidgetRole,
    rect: activeRectInfo.rect,
    inViewport: activeRectInfo.inViewport,
  };

  const rawAdId = (!isBody ? active.getAttribute('aria-activedescendant') : null)?.trim() ?? '';
  const hasActiveDescendant = rawAdId.length > 0;
  let activeDescendantDomIssue = null;
  let adEl = null;

  if (hasActiveDescendant) {
    const root = active.getRootNode();
    if (root && typeof root.getElementById === 'function') {
      adEl = root.getElementById(rawAdId) || document.getElementById(rawAdId);
    } else {
      adEl = document.getElementById(rawAdId);
    }

    if (!adEl) {
      activeDescendantDomIssue = 'DANGLING_ID';
    } else if (!adEl.isConnected) {
      activeDescendantDomIssue = 'DISCONNECTED';
    } else if (hasAriaHiddenAncestor(adEl)) {
      activeDescendantDomIssue = 'ARIA_HIDDEN';
    } else if (isElementHiddenOrInert(adEl)) {
      activeDescendantDomIssue = 'DISPLAY_NONE_OR_HIDDEN';
    }
  }

  const effEl = hasActiveDescendant && adEl ? adEl : active;
  const effRectInfo = getRectAndViewport(effEl);
  const effRole = getEffectiveRole(effEl) ?? effEl.tagName.toLowerCase();
  const effDisabled = effEl.getAttribute('aria-disabled') === 'true' || effEl.hasAttribute('disabled');
  const effSelected =
    effEl.getAttribute('aria-selected') === 'true' ||
    effEl.getAttribute('aria-checked') === 'true';

  let collection = {
    isCollectionItem: false,
    collectionRole: null,
    collectionContainerDomPath: null,
    collectionContainerSelector: null,
    concreteIndex: -1,
    collectionSize: 0,
    quotientPos: 'NONE',
    disabled: effDisabled,
    selected: effSelected,
  };

  const canQuotientTarget =
    !isBody &&
    (!hasActiveDescendant || (adEl !== null && activeDescendantDomIssue === null)) &&
    COLLECTION_ITEM_ROLES.has(effRole);

  if (canQuotientTarget) {
    let container = effEl.parentElement;
    while (container && container !== document.body) {
      const cRole = getEffectiveRole(container);
      if (cRole && COLLECTION_CONTAINER_ROLES.has(cRole)) break;
      container = container.parentElement;
    }
    if (!container || container === document.body) {
      container = effEl.parentElement;
    }

    if (container) {
      const siblings = Array.from(container.querySelectorAll('*')).filter((el) => {
        const r = getEffectiveRole(el);
        return r === effRole && !isElementHiddenOrInert(el) && !hasAriaHiddenAncestor(el);
      });
      const idx = siblings.indexOf(effEl);
      const size = siblings.length;
      let pos = 'NONE';
      if (size > 0 && idx >= 0) {
        if (idx === 0) pos = 'FIRST';
        else if (idx === size - 1) pos = 'LAST';
        else pos = 'INTERIOR';
      }
      collection = {
        isCollectionItem: true,
        collectionRole: effRole,
        collectionContainerDomPath: getDomPath(container),
        collectionContainerSelector: getReadableSelector(container),
        concreteIndex: idx,
        collectionSize: size,
        quotientPos: pos,
        disabled: effDisabled,
        selected: effSelected,
      };
    }
  }

  const modalCandidates = Array.from(
    document.querySelectorAll(
      '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], dialog',
    ),
  ).filter((el) => {
    if (el.tagName === 'DIALOG') {
      let isNativeModal = false;
      try {
        isNativeModal = el.matches('dialog:modal');
      } catch {
        isNativeModal = false;
      }
      const isAriaModal = el.getAttribute('aria-modal') === 'true' && el.hasAttribute('open');
      if (!isNativeModal && !isAriaModal) return false;
    }
    if (isElementHiddenOrInert(el) || hasAriaHiddenAncestor(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });

  const activeModal = modalCandidates.length > 0 ? modalCandidates[modalCandidates.length - 1] : null;
  const focusInsideModal = activeModal !== null && !isBody && activeModal.contains(active);

  const modal = {
    modalOpen: activeModal !== null,
    modalSelector: activeModal ? getReadableSelector(activeModal) : null,
    modalDomPath: activeModal ? getDomPath(activeModal) : null,
    modalRole: activeModal ? getEffectiveRole(activeModal) : null,
    modalName: activeModal ? getAccessibleNameHint(activeModal) : null,
    focusInsideModal,
  };

  const expandedParts = [];
  for (const el of Array.from(document.querySelectorAll('[aria-expanded]'))) {
    expandedParts.push(getDomPath(el) + '=' + el.getAttribute('aria-expanded'));
  }
  for (const el of Array.from(document.querySelectorAll('[role="listbox"], [role="menu"]'))) {
    const visible = !isElementHiddenOrInert(el) && !hasAriaHiddenAncestor(el);
    expandedParts.push(getDomPath(el) + ':' + (visible ? 'open' : 'closed'));
  }
  expandedParts.sort();
  const expandedControlsSignature = expandedParts.join('|');

  const tabbableSelector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'summary',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');

  const tabbableElements = Array.from(document.querySelectorAll(tabbableSelector)).filter((el) => {
    if (isElementHiddenOrInert(el)) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    const tabAttr = el.getAttribute('tabindex');
    if (tabAttr !== null && parseInt(tabAttr, 10) < 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });

  const pageTabbableDomPaths = tabbableElements.map((el) => getDomPath(el));
  const scopeEl = activeWidgetContainer ?? (isBody ? null : active);
  const pageHasFocusableOutsideWidget =
    scopeEl === null
      ? tabbableElements.length > 0
      : tabbableElements.some((el) => !scopeEl.contains(el));

  return {
    activeElement: activeSummary,
    hasActiveDescendant,
    activeDescendantRawId: rawAdId,
    activeDescendantDomIssue,
    activeDescendantResolved: adEl !== null,
    effectiveTarget: {
      selector: getReadableSelector(effEl),
      domPath: getDomPath(effEl),
      role: effRole,
      name: isBody ? '' : getAccessibleNameHint(effEl),
      rect: effRectInfo.rect,
      inViewport: effRectInfo.inViewport,
      visuallyHiddenOrClipped: effRectInfo.visuallyHiddenOrClipped,
      disabled: effDisabled,
      selected: effSelected,
    },
    collection,
    modal,
    expandedControlsSignature,
    inCompositeContext: activeIsComposite,
    pageHasFocusableOutsideWidget,
    pageTabbableDomPaths,
    scrollX: Math.round(window.scrollX),
    scrollY: Math.round(window.scrollY),
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
    },
  };
})()`;
