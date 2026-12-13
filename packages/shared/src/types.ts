import type { VerificationEngine, WcagLevel, WcagPrinciple } from './wcag-catalog.js';

export type IssueSeverity = 'critical' | 'serious' | 'moderate' | 'minor';
export type AuthMode = 'none' | 'storage_state' | 'login_script' | 'local_bridge';
export type ScreenReaderMode = 'virtual_sr' | 'real_nvda' | 'both';
export type AiProvider = 'none' | 'gemini' | 'openai' | 'anthropic';

export interface SafeModeConfig {
  enabled: boolean;
  blockHttpMethods: Array<'DELETE' | 'PUT' | 'PATCH'>;
  blockedUrlPatterns: string[];
  blockedButtonKeywords: string[];
}

export interface AuthConfig {
  mode: AuthMode;
  /** Encrypted JSON payload or local path to Playwright storageState */
  encryptedStorageState?: string;
  /** Optional login URL and selector steps for staging script auth */
  loginUrl?: string;
  usernameEnvOrValue?: string;
  passwordEnvOrValue?: string;
  usernameSelector?: string;
  passwordSelector?: string;
  submitSelector?: string;
  postLoginUrlPattern?: string;
  roleLabel?: string;
}

export interface AiConfig {
  provider: AiProvider;
  apiKey?: string;
  model?: string;
  redactPii: boolean;
}

export interface ScanRequestConfig {
  targetUrl: string;
  maxPages: number;
  maxInteractiveStatesPerPage: number;
  includeSubdomains: boolean;
  includeBestPractices?: boolean;
  selectedWcagCriteria?: string[];
  dedupeByTemplate?: boolean;
  explicitUrls?: string[];
  excludeUrls?: string[];
  auth: AuthConfig;
  safeMode: SafeModeConfig;
  screenReaderMode: ScreenReaderMode;
  ai: AiConfig;
  viewports: Array<{ name: string; width: number; height: number }>;
}

export interface DiscoveredPageEntry {
  url: string;
  template: string;
  status: 'scanned' | 'pending';
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TabStop {
  index: number;
  selector: string;
  tagName: string;
  role: string;
  accessibleName: string;
  visibleText: string;
  box: BoundingBox | null;
  focusVisible: boolean;
  focusContrastNote?: string;
  obscuredBy?: string | null;
  obscuredPercent: number;
  unexpectedNavigation: boolean;
  screenReaderPhrase?: string;
}

export interface ScreenReaderSpeechEvent {
  step: number;
  engine: 'virtual_sr' | 'real_nvda';
  action: string;
  spokenPhrase: string;
  selector?: string;
  liveRegionUpdate?: boolean;
}

export interface RawIssue {
  ruleId: string;
  wcagCriteria: string[];
  engine: VerificationEngine;
  severity: IssueSeverity;
  title: string;
  description: string;
  url: string;
  stateLabel: string;
  selector: string;
  htmlSnippet: string;
  reproductionSteps: string[];
  screenshotPath?: string;
  nvdaSpokenActual?: string;
  nvdaSpokenExpected?: string;
  confidence: number; // 0..1 (1.0 for deterministic DOM/keyboard checks)
  needsHumanReview?: boolean;
  isBestPractice?: boolean;
  fixSuggestion?: string;
}

export interface IssueCluster {
  clusterId: string;
  signature: string;
  ruleId: string;
  wcagCriteria: string[];
  principle: WcagPrinciple;
  level: WcagLevel;
  engine: VerificationEngine;
  severity: IssueSeverity;
  title: string;
  description: string;
  occurrenceCount: number;
  affectedUrls: string[];
  sampleSelector: string;
  sampleHtml: string;
  reproductionSteps: string[];
  screenshotPath?: string;
  nvdaSpokenActual?: string;
  nvdaSpokenExpected?: string;
  confidence: number;
  confidenceTier: 'verified' | 'likely' | 'needs_review';
  needsHumanReview: boolean;
  isBestPractice?: boolean;
  reviewStatus?: 'open' | 'confirmed' | 'dismissed';
  fixSuggestion?: string;
}

export interface ScanProgressLogEntry {
  timestamp: string;
  level: 'info' | 'action' | 'warn' | 'error';
  phase: string;
  message: string;
}

export interface PageAuditResult {
  url: string;
  title: string;
  pageScore: number;
  stateCount: number;
  tabOrderOverlayPath?: string;
  tabStops: TabStop[];
  speechEvents: ScreenReaderSpeechEvent[];
  reflowPassed: boolean;
  textSpacingPassed: boolean;
  rawIssues: RawIssue[];
}

export interface CriterionStatusSummary {
  criterionId: string;
  name: string;
  level: WcagLevel;
  principle: WcagPrinciple;
  status: 'passed' | 'failed' | 'needs_review' | 'not_applicable';
  issueClusterCount: number;
  enginesUsed: VerificationEngine[];
}

export interface GuidedChecklistItem {
  criterionId: string;
  name: string;
  level: WcagLevel;
  prompt: string;
  autoCollectedEvidence: string;
  status: 'pending' | 'pass' | 'fail' | 'not_applicable';
  reviewerNotes?: string;
}

export interface ScanReport {
  scanId: string;
  targetUrl: string;
  roleLabel?: string;
  startedAt: string;
  completedAt: string;
  score: number; // 0..100 weighted WCAG 2.2 AA readiness score
  includeBestPractices: boolean;
  selectedWcagCriteria: string[];
  aiProviderUsed: AiProvider;
  aiModelUsed?: string;
  pagesScanned: number;
  statesExplored: number;
  totalRawIssues: number;
  clusteredIssues: IssueCluster[];
  criterionBreakdown: CriterionStatusSummary[];
  guidedChecklist: GuidedChecklistItem[];
  pageResults: PageAuditResult[];
  discoveredPages?: DiscoveredPageEntry[];
  logs?: ScanProgressLogEntry[];
}
