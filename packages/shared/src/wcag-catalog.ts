export type WcagPrinciple = 'Perceivable' | 'Operable' | 'Understandable' | 'Robust';
export type WcagLevel = 'A' | 'AA';
export type VerificationEngine =
  | 'E1_DOM'
  | 'E2_STATEFUL_KEYBOARD'
  | 'E3_SCREEN_READER_NVDA'
  | 'E4_MULTIMODAL_AI'
  | 'E5_GUIDED_HUMAN';

export interface WcagCriterion {
  id: string;
  name: string;
  principle: WcagPrinciple;
  level: WcagLevel;
  newIn22?: boolean;
  engines: VerificationEngine[];
  summary: string;
}

/**
 * Complete catalog of all 55 WCAG 2.2 Level A (31) and Level AA (24) Success Criteria.
 * Note: WCAG 2.2 deprecated 4.1.1 Parsing and introduced 9 new criteria (6 A/AA + 3 AAA).
 */
export const WCAG_22_AA_CATALOG: WcagCriterion[] = [
  // Principle 1: Perceivable
  { id: '1.1.1', name: 'Non-text Content', principle: 'Perceivable', level: 'A', engines: ['E1_DOM', 'E4_MULTIMODAL_AI'], summary: 'Text alternatives exist and meaningfully describe non-text content.' },
  { id: '1.2.1', name: 'Audio-only and Video-only (Prerecorded)', principle: 'Perceivable', level: 'A', engines: ['E1_DOM', 'E4_MULTIMODAL_AI', 'E5_GUIDED_HUMAN'], summary: 'Transcript or audio alternative provided for prerecorded media.' },
  { id: '1.2.2', name: 'Captions (Prerecorded)', principle: 'Perceivable', level: 'A', engines: ['E1_DOM', 'E2_STATEFUL_KEYBOARD', 'E5_GUIDED_HUMAN'], summary: 'Synchronized captions are provided for prerecorded audio in video.' },
  { id: '1.2.3', name: 'Audio Description or Media Alternative', principle: 'Perceivable', level: 'A', engines: ['E1_DOM', 'E5_GUIDED_HUMAN'], summary: 'Alternative for time-based media or audio description is provided.' },
  { id: '1.2.4', name: 'Captions (Live)', principle: 'Perceivable', level: 'AA', engines: ['E5_GUIDED_HUMAN'], summary: 'Live audio content in synchronized media has captions.' },
  { id: '1.2.5', name: 'Audio Description (Prerecorded)', principle: 'Perceivable', level: 'AA', engines: ['E1_DOM', 'E5_GUIDED_HUMAN'], summary: 'Audio description is provided for prerecorded video content.' },
  { id: '1.3.1', name: 'Info and Relationships', principle: 'Perceivable', level: 'A', engines: ['E1_DOM', 'E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Visual structure, headings, lists, and form groupings are programmatically determinable.' },
  { id: '1.3.2', name: 'Meaningful Sequence', principle: 'Perceivable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD', 'E3_SCREEN_READER_NVDA', 'E4_MULTIMODAL_AI'], summary: 'Screen reader / DOM reading order matches logical visual sequence.' },
  { id: '1.3.3', name: 'Sensory Characteristics', principle: 'Perceivable', level: 'A', engines: ['E4_MULTIMODAL_AI'], summary: 'Instructions do not rely solely on shape, color, size, or visual location.' },
  { id: '1.3.4', name: 'Orientation', principle: 'Perceivable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Content does not restrict view/operation to portrait or landscape only.' },
  { id: '1.3.5', name: 'Identify Input Purpose', principle: 'Perceivable', level: 'AA', engines: ['E1_DOM', 'E4_MULTIMODAL_AI'], summary: 'Personal data inputs use standard autocomplete attributes.' },
  { id: '1.4.1', name: 'Use of Color', principle: 'Perceivable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Color is not the sole visual means of conveying information or errors.' },
  { id: '1.4.2', name: 'Audio Control', principle: 'Perceivable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Auto-playing audio (>3s) can be paused, stopped, or muted independently.' },
  { id: '1.4.3', name: 'Contrast (Minimum)', principle: 'Perceivable', level: 'AA', engines: ['E1_DOM', 'E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Text maintains >= 4.5:1 (or 3:1 large text) contrast, including over images/gradients.' },
  { id: '1.4.4', name: 'Resize Text', principle: 'Perceivable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Text can be resized up to 200% without loss of content or clipping.' },
  { id: '1.4.5', name: 'Images of Text', principle: 'Perceivable', level: 'AA', engines: ['E4_MULTIMODAL_AI'], summary: 'Real text is used rather than images of text (except logos).' },
  { id: '1.4.10', name: 'Reflow', principle: 'Perceivable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Content reflows at 320 CSS px (400% zoom) without two-dimensional scrolling.' },
  { id: '1.4.11', name: 'Non-text Contrast', principle: 'Perceivable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'UI boundaries, icons, and focus indicators have >= 3:1 contrast.' },
  { id: '1.4.12', name: 'Text Spacing', principle: 'Perceivable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'No loss of content/functionality when user increases line/letter/word spacing.' },
  { id: '1.4.13', name: 'Content on Hover or Focus', principle: 'Perceivable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Tooltips/popovers are dismissible (Escape), hoverable, and persistent.' },

  // Principle 2: Operable
  { id: '2.1.1', name: 'Keyboard', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD', 'E3_SCREEN_READER_NVDA'], summary: 'All functionality is reachable and operable via keyboard alone.' },
  { id: '2.1.2', name: 'No Keyboard Trap', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD', 'E3_SCREEN_READER_NVDA'], summary: 'Keyboard focus can enter and exit every component without trapping the user.' },
  { id: '2.1.4', name: 'Character Key Shortcuts', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Single-key shortcuts can be turned off, remapped, or require focus.' },
  { id: '2.2.1', name: 'Timing Adjustable', principle: 'Operable', level: 'A', engines: ['E4_MULTIMODAL_AI', 'E5_GUIDED_HUMAN'], summary: 'Session/time limits can be turned off, adjusted, or extended by the user.' },
  { id: '2.2.2', name: 'Pause, Stop, Hide', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Moving/blinking/auto-updating content (>5s) has pause, stop, or hide controls.' },
  { id: '2.3.1', name: 'Three Flashes or Below Threshold', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'No content flashes more than three times in any one-second period.' },
  { id: '2.4.1', name: 'Bypass Blocks', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD', 'E3_SCREEN_READER_NVDA'], summary: 'Skip link or landmark mechanism allows bypassing repeated navigation blocks.' },
  { id: '2.4.2', name: 'Page Titled', principle: 'Operable', level: 'A', engines: ['E1_DOM', 'E4_MULTIMODAL_AI'], summary: 'Pages have descriptive, route-specific <title> elements.' },
  { id: '2.4.3', name: 'Focus Order', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Tab order preserves meaning and operability without jarring spatial jumps.' },
  { id: '2.4.4', name: 'Link Purpose (In Context)', principle: 'Operable', level: 'A', engines: ['E1_DOM', 'E4_MULTIMODAL_AI'], summary: 'Purpose of each link is clear from link text or programmatic context.' },
  { id: '2.4.5', name: 'Multiple Ways', principle: 'Operable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'More than one way exists to locate a page within a set of pages.' },
  { id: '2.4.6', name: 'Headings and Labels', principle: 'Operable', level: 'AA', engines: ['E4_MULTIMODAL_AI'], summary: 'Headings and labels clearly describe topic or purpose.' },
  { id: '2.4.7', name: 'Focus Visible', principle: 'Operable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Keyboard focus indicator is visibly rendered on every focusable element.' },
  { id: '2.4.11', name: 'Focus Not Obscured (Minimum)', principle: 'Operable', level: 'AA', newIn22: true, engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Focused element is not completely hidden by sticky headers, footers, or banners.' },
  { id: '2.5.1', name: 'Pointer Gestures', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Multipoint or path-based gestures have single-pointer alternatives.' },
  { id: '2.5.2', name: 'Pointer Cancellation', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Actions trigger on up-event or provide abort/undo mechanisms.' },
  { id: '2.5.3', name: 'Label in Name', principle: 'Operable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD', 'E3_SCREEN_READER_NVDA'], summary: 'Accessible name exposed to NVDA contains the visible UI text label.' },
  { id: '2.5.4', name: 'Motion Actuation', principle: 'Operable', level: 'A', engines: ['E1_DOM', 'E5_GUIDED_HUMAN'], summary: 'Device-motion functionality can be operated via UI and disabled.' },
  { id: '2.5.7', name: 'Dragging Movements', principle: 'Operable', level: 'AA', newIn22: true, engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Dragging interactions have a single-pointer click/tap alternative.' },
  { id: '2.5.8', name: 'Target Size (Minimum)', principle: 'Operable', level: 'AA', newIn22: true, engines: ['E1_DOM', 'E2_STATEFUL_KEYBOARD'], summary: 'Interactive targets are at least 24x24 CSS px or maintain 24px spacing.' },

  // Principle 3: Understandable
  { id: '3.1.1', name: 'Language of Page', principle: 'Understandable', level: 'A', engines: ['E1_DOM'], summary: 'Default human language of each page is programmatically determined.' },
  { id: '3.1.2', name: 'Language of Parts', principle: 'Understandable', level: 'AA', engines: ['E4_MULTIMODAL_AI'], summary: 'Human language of foreign phrases/passages is marked via lang attribute.' },
  { id: '3.2.1', name: 'On Focus', principle: 'Understandable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Receiving focus does not initiate an unexpected change of context.' },
  { id: '3.2.2', name: 'On Input', principle: 'Understandable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Changing a UI setting/input does not unexpectedly change context without warning.' },
  { id: '3.2.3', name: 'Consistent Navigation', principle: 'Understandable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD'], summary: 'Navigational mechanisms appear in the same relative order across pages.' },
  { id: '3.2.4', name: 'Consistent Identification', principle: 'Understandable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Components with identical functionality are identified consistently.' },
  { id: '3.2.6', name: 'Consistent Help', principle: 'Understandable', level: 'A', newIn22: true, engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Help mechanisms appear in the same relative order across pages.' },
  { id: '3.3.1', name: 'Error Identification', principle: 'Understandable', level: 'A', engines: ['E2_STATEFUL_KEYBOARD', 'E3_SCREEN_READER_NVDA', 'E4_MULTIMODAL_AI'], summary: 'Input errors are automatically detected, described in text, and announced to AT.' },
  { id: '3.3.2', name: 'Labels or Instructions', principle: 'Understandable', level: 'A', engines: ['E1_DOM', 'E4_MULTIMODAL_AI'], summary: 'Labels or instructions are provided when content requires user input.' },
  { id: '3.3.3', name: 'Error Suggestion', principle: 'Understandable', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Known input error corrections are suggested to the user.' },
  { id: '3.3.4', name: 'Error Prevention (Legal, Financial, Data)', principle: 'Understandable', level: 'AA', engines: ['E4_MULTIMODAL_AI', 'E5_GUIDED_HUMAN'], summary: 'Submissions with legal/financial/data impact are reversible, checked, or confirmed.' },
  { id: '3.3.7', name: 'Redundant Entry', principle: 'Understandable', level: 'A', newIn22: true, engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Previously entered information in the same process is auto-populated or selectable.' },
  { id: '3.3.8', name: 'Accessible Authentication (Minimum)', principle: 'Understandable', level: 'AA', newIn22: true, engines: ['E2_STATEFUL_KEYBOARD', 'E4_MULTIMODAL_AI'], summary: 'Cognitive tests (puzzles, password recall without paste/managers) are not required without an alternative.' },

  // Principle 4: Robust
  { id: '4.1.2', name: 'Name, Role, Value', principle: 'Robust', level: 'A', engines: ['E1_DOM', 'E2_STATEFUL_KEYBOARD', 'E3_SCREEN_READER_NVDA'], summary: 'Custom UI widgets expose accurate name, role, and live state transitions to NVDA/AT.' },
  { id: '4.1.3', name: 'Status Messages', principle: 'Robust', level: 'AA', engines: ['E2_STATEFUL_KEYBOARD', 'E3_SCREEN_READER_NVDA'], summary: 'Status updates/toasts are programmatically determinable via live regions without moving focus.' },
];

export const WCAG_CRITERION_MAP = new Map(WCAG_22_AA_CATALOG.map((c) => [c.id, c]));
