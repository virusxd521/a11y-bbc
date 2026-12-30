export type WidgetType = 'modal-dialog' | 'toolbar' | 'combobox';

export type FixtureVariant = 'broken' | 'clean';

export type ExpectedBugCode =
  | 'WCAG_2_1_2_KEYBOARD_TRAP'
  | 'WCAG_2_4_3_MODAL_FOCUS_ESCAPE'
  | 'WCAG_2_4_3_MODAL_FOCUS_RETURN'
  | 'WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT'
  | 'WCAG_2_4_11_FOCUS_OBSCURED';

export interface FixtureOpenAction {
  selector: string;
  key: string;
  description: string;
}

export interface FixtureSpec {
  id: string;
  widgetType: WidgetType;
  variant: FixtureVariant;
  title: string;
  path: string;
  counterpartId: string;
  wcagCriteria: string[];
  expectedBugs: ExpectedBugCode[];
  openAction?: FixtureOpenAction;
  description: string;
}

export const FIXTURES: FixtureSpec[] = [
  {
    id: 'modal-broken',
    widgetType: 'modal-dialog',
    variant: 'broken',
    title: 'Modal Dialog (Broken Focus Containment & Restore)',
    path: '/modal-broken.html',
    counterpartId: 'modal-clean',
    wcagCriteria: ['2.4.3', '2.1.1'],
    expectedBugs: [
      'WCAG_2_4_3_MODAL_FOCUS_ESCAPE',
      'WCAG_2_4_3_MODAL_FOCUS_RETURN',
    ],
    openAction: {
      selector: '#open-modal-btn',
      key: 'Enter',
      description: 'Activate the modal trigger button with Enter to open the dialog',
    },
    description:
      'W3C APG modal dialog with valid static ARIA at rest and when opened, but Tab escapes behind the open dialog and Escape drops focus to document.body instead of restoring the invoker.',
  },
  {
    id: 'modal-clean',
    widgetType: 'modal-dialog',
    variant: 'clean',
    title: 'Modal Dialog (Spec-Compliant APG Control)',
    path: '/modal-clean.html',
    counterpartId: 'modal-broken',
    wcagCriteria: ['2.4.3', '2.1.1'],
    expectedBugs: [],
    openAction: {
      selector: '#open-modal-btn',
      key: 'Enter',
      description: 'Activate the modal trigger button with Enter to open the dialog',
    },
    description:
      'Spec-compliant W3C APG modal dialog that traps Tab/Shift+Tab inside the open modal and restores focus to the invoker button on Escape or Close.',
  },
  {
    id: 'toolbar-trap-broken',
    widgetType: 'toolbar',
    variant: 'broken',
    title: 'Formatting Toolbar (Broken Non-Modal Keyboard Trap)',
    path: '/toolbar-trap-broken.html',
    counterpartId: 'toolbar-trap-clean',
    wcagCriteria: ['2.1.2'],
    expectedBugs: ['WCAG_2_1_2_KEYBOARD_TRAP'],
    openAction: {
      selector: '#tb-bold',
      key: 'Tab',
      description: 'Focus the toolbar and press Tab inside the trapped toolbar',
    },
    description:
      'W3C APG formatting toolbar with valid static ARIA, but a buggy keydown handler hijacks Tab/Shift+Tab to loop strictly across the 4 toolbar buttons and ignores Escape.',
  },
  {
    id: 'toolbar-trap-clean',
    widgetType: 'toolbar',
    variant: 'clean',
    title: 'Formatting Toolbar (Spec-Compliant Roving Tabindex)',
    path: '/toolbar-trap-clean.html',
    counterpartId: 'toolbar-trap-broken',
    wcagCriteria: ['2.1.2'],
    expectedBugs: [],
    openAction: {
      selector: '#tb-bold',
      key: 'ArrowRight',
      description: 'Focus the toolbar and move roving tabindex with ArrowRight',
    },
    description:
      'Spec-compliant W3C APG roving-tabindex toolbar where ArrowLeft/ArrowRight/Home/End move internally and Tab/Shift+Tab exit cleanly to surrounding controls.',
  },
  {
    id: 'combobox-broken',
    widgetType: 'combobox',
    variant: 'broken',
    title: '100-Option Municipality Combobox (Broken ActiveDescendant & Sticky Occlusion)',
    path: '/combobox-broken.html',
    counterpartId: 'combobox-clean',
    wcagCriteria: ['4.1.2', '2.4.11'],
    expectedBugs: [
      'WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT',
      'WCAG_2_4_11_FOCUS_OBSCURED',
    ],
    openAction: {
      selector: '#city-combobox',
      key: 'ArrowDown',
      description: 'Open the 100-option municipality combobox with ArrowDown',
    },
    description:
      '100-option municipality combobox with valid static ARIA at rest and on initial open, but further ArrowDown navigation sets aria-activedescendant to a detached/dangling ID (opt-ghost) and focusing #after-widget scrolls it completely behind the opaque 72px fixed header.',
  },
  {
    id: 'combobox-clean',
    widgetType: 'combobox',
    variant: 'clean',
    title: '100-Option Municipality Combobox (Spec-Compliant APG Control)',
    path: '/combobox-clean.html',
    counterpartId: 'combobox-broken',
    wcagCriteria: ['4.1.2', '2.4.11'],
    expectedBugs: [],
    openAction: {
      selector: '#city-combobox',
      key: 'ArrowDown',
      description: 'Open the 100-option municipality combobox with ArrowDown',
    },
    description:
      'Spec-compliant 100-option W3C APG combobox with valid visible aria-activedescendant traversal, Escape close keeping combobox focus, clean Tab exit, and scroll-margin-top preventing sticky header occlusion.',
  },
];

export function getFixtureById(id: string): FixtureSpec | undefined {
  return FIXTURES.find((fixture) => fixture.id === id);
}
