import { MasterDoc } from './masters';

export type DeterministicStatus = 'PASS' | 'WARN' | 'FAIL' | 'UNKNOWN';

export type LintRuleId =
  | 'WIKI-001'
  | 'WIKI-002'
  | 'WIKI-003'
  | 'WIKI-004'
  | 'WIKI-005'
  | 'WIKI-006'
  | 'WIKI-007'
  | 'WIKI-008'
  | 'WIKI-009'
  | 'WIKI-010'
  | 'WIKI-011'
  | 'WIKI-012';

export type RuleCategory =
  | 'BrokenLink'
  | 'DateFormat'
  | 'SensitiveData'
  | 'OpenQuestion'
  | 'LogSizeGuard'
  | 'BrokenCrossReference'
  | 'OrphanDocument'
  | 'VerificationFreshness'
  | 'SupersededPointer'
  | 'PathResolution'
  | 'FrontmatterPreservation'
  | 'BareCarriageReturn'
  | 'OkfVersionGuard'
  | 'TimestampOffset';

export interface VerificationEntry {
  by: string;
  at?: string;
}

export interface ParsedFrontmatter {
  hasFrontmatter: boolean;
  raw: string;
  eol: string;
  fields: Record<string, unknown>;
  generated?: { at?: string; [key: string]: unknown };
  verified?: VerificationEntry[];
  status?: string;
  resource?: string | string[];
  superseded_by?: string;
}

export interface LintDocumentInput {
  docName: string;
  docPath?: string;
  text: string;
  frontmatter?: ParsedFrontmatter;
}

export interface LintIssue {
  ruleId: LintRuleId;
  docName: string;
  category: RuleCategory;
  status: DeterministicStatus;
  message: string;
  lineSnippet?: string;
}

export interface RuleSummary {
  ruleId: LintRuleId;
  name: string;
  status: DeterministicStatus;
  count: number;
}

export interface LintAuditResult {
  timestamp: string;
  overallStatus: DeterministicStatus;
  scannedDocs: number;
  totalDocs: number;
  ruleSummaries: RuleSummary[];
  issues: LintIssue[];
}
