import { WIKI_DOCS, MasterDoc } from './masters';
import type {
  DeterministicStatus,
  LintRuleId,
  RuleCategory,
  LintIssue,
  RuleSummary,
  LintAuditResult,
  VerificationEntry,
  ParsedFrontmatter,
  LintDocumentInput
} from './types';

export type {
  DeterministicStatus,
  LintRuleId,
  RuleCategory,
  LintIssue,
  RuleSummary,
  LintAuditResult,
  VerificationEntry,
  ParsedFrontmatter,
  LintDocumentInput
};

export const EXCLUDED_ORPHAN_DOCS = [
  'about-me.md',
  'README.md',
  'log.md',
  'AGENTS.md',
  'custom-instructions-master.md'
];

export const EXCLUDED_OKF_VERSION_DOCS = [
  'CLAUDE.md'
];

const ISO8601_TZ_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const TOP_LEVEL_TIMESTAMP_KEYS = ['updated', 'created', 'stale_after', 'last_verified'];

/**
 * WIKI-006: 単一ドキュメント本文からクロスリファレンスを抽出・検証し、被参照カウントを加算する
 */
export function checkCrossReferencesInText(
  text: string,
  docName: string,
  validDocNames: Set<string>,
  inboundRefCount: Map<string, number>
): LintIssue[] {
  const issues: LintIssue[] = [];
  const crossRefRegex = /\babout-[a-z0-9_-]+\.md\b/g;
  let match: RegExpExecArray | null;

  while ((match = crossRefRegex.exec(text)) !== null) {
    const targetDocName = match[0];
    if (!validDocNames.has(targetDocName)) {
      issues.push({
        ruleId: 'WIKI-006',
        docName: docName,
        category: 'BrokenCrossReference',
        status: 'FAIL',
        message: `未登録のマスター文書へのクロスリファレンス（リンク切れ）を検知: "${targetDocName}"`
      });
    } else {
      if (targetDocName !== docName) {
        inboundRefCount.set(targetDocName, (inboundRefCount.get(targetDocName) || 0) + 1);
      }
    }
  }

  return issues;
}

/**
 * WIKI-006: 全ドキュメント走査後に、被参照カウントが 0 の孤立マスターを検出する
 */
export function detectOrphanDocuments(
  allDocNames: string[],
  inboundRefCount: Map<string, number>,
  excludedDocs: string[] = EXCLUDED_ORPHAN_DOCS
): LintIssue[] {
  const issues: LintIssue[] = [];

  for (const docName of allDocNames) {
    if (excludedDocs.includes(docName)) {
      continue;
    }
    const refCount = inboundRefCount.get(docName) || 0;
    if (refCount === 0) {
      issues.push({
        ruleId: 'WIKI-006',
        docName: docName,
        category: 'OrphanDocument',
        status: 'UNKNOWN',
        message: `他のマスター文書からの被参照リンクが存在しない孤立マスター (Inbound Refs: 0)`
      });
    }
  }

  return issues;
}

// ============================================================
// OKF v0.3 汎用ライフサイクル規約（WIKI-007 〜 WIKI-010）
// ============================================================

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineArray(value: string): string[] | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    return null;
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(',').map(item => stripQuotes(item));
}

function serializeYamlValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(v => serializeYamlValue(v)).join(', ')}]`;
  }
  if (typeof value === 'string') {
    if (/^[a-zA-Z0-9_./:-]+$/.test(value) && !/^\d{4}-\d{2}-\d{2}/.test(value) && !/^\d+\.\d+$/.test(value)) {
      return value;
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * 簡易 YAML フロントマターパーサ（外部依存ゼロ / GAS互換）
 * CRLF / LF / CR のいずれの改行にも耐える。
 */
export function parseFrontmatter(text: string): ParsedFrontmatter {
  const empty: ParsedFrontmatter = {
    hasFrontmatter: false,
    raw: '',
    eol: '\n',
    fields: {}
  };

  const openMatch = /^---(\r\n|\r|\n)/.exec(text);
  if (!openMatch) {
    return empty;
  }

  const eol = openMatch[1];
  const rest = text.slice(openMatch[0].length);
  const closeRegex = /(^|\r\n|\r|\n)---(?=\r\n|\r|\n|$)/;
  const closeMatch = closeRegex.exec(rest);
  if (!closeMatch) {
    return empty;
  }

  const raw = rest.slice(0, closeMatch.index);
  const lines = raw.split(/\r\n|\r|\n/);
  const fields: Record<string, unknown> = {};

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) {
      i++;
      continue;
    }

    const topMatch = /^([A-Za-z0-9_.-]+):(?:\s*(.*))?$/.exec(line);
    if (!topMatch) {
      i++;
      continue;
    }

    const key = topMatch[1];
    const inlineVal = (topMatch[2] || '').trim();

    if (inlineVal) {
      const arr = parseInlineArray(inlineVal);
      fields[key] = arr !== null ? arr : stripQuotes(inlineVal);
      i++;
      continue;
    }

    // ネストされたブロック（マップまたは配列）を読み込む
    const blockLines: string[] = [];
    let j = i + 1;
    while (j < lines.length) {
      const nextLine = lines[j];
      if (!nextLine.trim()) {
        blockLines.push(nextLine);
        j++;
        continue;
      }
      if (/^[ \t]+/.test(nextLine)) {
        blockLines.push(nextLine);
        j++;
      } else {
        break;
      }
    }

    const nonEmpty = blockLines.filter(l => l.trim() && !l.trim().startsWith('#'));
    if (nonEmpty.length === 0) {
      fields[key] = '';
    } else if (nonEmpty[0].trim().startsWith('- ')) {
      const items: unknown[] = [];
      let currentObj: Record<string, string> | null = null;
      for (const bl of nonEmpty) {
        const trimmed = bl.trim();
        if (trimmed.startsWith('- ')) {
          const itemRest = trimmed.slice(2).trim();
          const kv = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(itemRest);
          if (kv) {
            currentObj = { [kv[1]]: stripQuotes(kv[2]) };
            items.push(currentObj);
          } else {
            currentObj = null;
            items.push(stripQuotes(itemRest));
          }
        } else if (currentObj) {
          const kv = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(trimmed);
          if (kv) {
            currentObj[kv[1]] = stripQuotes(kv[2]);
          }
        }
      }
      fields[key] = items;
    } else {
      const obj: Record<string, string> = {};
      for (const bl of nonEmpty) {
        const kv = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(bl.trim());
        if (kv) {
          obj[kv[1]] = stripQuotes(kv[2]);
        }
      }
      fields[key] = obj;
    }

    i = j;
  }

  const generatedRaw = fields['generated'];
  const generated =
    generatedRaw && typeof generatedRaw === 'object' && !Array.isArray(generatedRaw)
      ? (generatedRaw as { at?: string; [key: string]: unknown })
      : undefined;

  const verifiedRaw = fields['verified'];
  const verified: VerificationEntry[] | undefined = Array.isArray(verifiedRaw)
    ? verifiedRaw
        .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v))
        .map(v => ({
          by: String(v['by'] ?? v['actor'] ?? ''),
          at: v['at'] !== undefined ? String(v['at']) : undefined
        }))
    : undefined;

  const resourceRaw = fields['resource'];
  const resource = Array.isArray(resourceRaw)
    ? resourceRaw.map(v => String(v))
    : typeof resourceRaw === 'string' && resourceRaw
    ? resourceRaw
    : undefined;

  return {
    hasFrontmatter: true,
    raw,
    eol,
    fields,
    generated,
    verified,
    status: typeof fields['status'] === 'string' ? fields['status'] : undefined,
    resource,
    superseded_by: typeof fields['superseded_by'] === 'string' ? fields['superseded_by'] : undefined
  };
}

/**
 * フロントマターの本文を分離して返す
 */
export function stripFrontmatter(text: string): string {
  const openMatch = /^---(\r\n|\r|\n)/.exec(text);
  if (!openMatch) return text;
  const rest = text.slice(openMatch[0].length);
  const closeMatch = /(^|\r\n|\r|\n)---(?=\r\n|\r|\n|$)/.exec(rest);
  if (!closeMatch) return text;
  return rest.slice(closeMatch.index + closeMatch[0].length);
}

/**
 * WIKI-010: 未知キー非破壊フロントマター更新ヘルパー
 * 既存のトップレベルキー順序・仕様外キー（例: x-custom-owner）・ネストブロック・コメントを一切失わずに更新する。
 */
export function updateFrontmatter(text: string, updates: Record<string, unknown>): string {
  const openMatch = /^---(\r\n|\r|\n)/.exec(text);
  if (!openMatch) {
    const newLines = Object.entries(updates).map(([k, v]) => `${k}: ${serializeYamlValue(v)}`);
    return `---\n${newLines.join('\n')}\n---\n${text}`;
  }

  const eol = openMatch[1];
  const rest = text.slice(openMatch[0].length);
  const closeMatch = /(^|\r\n|\r|\n)---(?=\r\n|\r|\n|$)/.exec(rest);
  if (!closeMatch) {
    return text;
  }

  const raw = rest.slice(0, closeMatch.index);
  const body = rest.slice(closeMatch.index);
  const lines = raw.split(/\r\n|\r|\n/);

  const outLines: string[] = [];
  const applied = new Set<string>();

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const topMatch = /^([A-Za-z0-9_.-]+):(?:\s*(.*))?$/.exec(line);
    if (topMatch && Object.prototype.hasOwnProperty.call(updates, topMatch[1])) {
      const key = topMatch[1];
      applied.add(key);
      outLines.push(`${key}: ${serializeYamlValue(updates[key])}`);
      // 既存キーがブロック形式だった場合、その子行だけスキップ
      i++;
      while (i < lines.length && /^[ \t]+/.test(lines[i])) {
        i++;
      }
      continue;
    }
    outLines.push(line);
    i++;
  }

  for (const [key, value] of Object.entries(updates)) {
    if (!applied.has(key)) {
      outLines.push(`${key}: ${serializeYamlValue(value)}`);
    }
  }

  return `---${eol}${outLines.join(eol)}${body}`;
}

function parseTimestamp(dateStr: string | undefined): number | null {
  if (!dateStr) return null;
  const parsed = Date.parse(dateStr);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * WIKI-007: 検証鮮度チェック (WARN)
 * - generated.at が存在し、verified 配列内の human: アクターの検証がすべて verified.at < generated.at の場合、
 *   現行ティアを human-reviewed 扱い不可（machine-confirmed / unverified 相当）として WARN を返す。
 * - team: アクターのみの場合も human-reviewed 昇格不可として WARN を返す。
 */
export function checkVerificationFreshness(
  frontmatter: ParsedFrontmatter,
  docName: string
): LintIssue[] {
  const issues: LintIssue[] = [];
  const generatedAtStr = frontmatter.generated?.at;
  if (!generatedAtStr) {
    return issues;
  }

  const generatedAt = parseTimestamp(generatedAtStr);
  if (generatedAt === null) {
    return issues;
  }

  const entries = frontmatter.verified || [];
  const humanEntries = entries.filter(e => e.by.startsWith('human:'));
  const teamEntries = entries.filter(e => e.by.startsWith('team:'));
  const machineEntries = entries.filter(
    e => !e.by.startsWith('human:') && !e.by.startsWith('team:') && e.by.length > 0
  );

  if (humanEntries.length > 0) {
    const hasFreshHuman = humanEntries.some(e => {
      const ts = parseTimestamp(e.at);
      return ts !== null && ts >= generatedAt;
    });
    if (!hasFreshHuman) {
      const hasMachine = machineEntries.length > 0;
      const effectiveTier = hasMachine ? 'machine-confirmed' : 'unverified';
      issues.push({
        ruleId: 'WIKI-007',
        docName,
        category: 'VerificationFreshness',
        status: 'WARN',
        message: `human: 検証がすべて generated.at (${generatedAtStr}) より古いため、human-reviewed 扱い不可（現行ティア相当: ${effectiveTier}）`
      });
    }
    return issues;
  }

  if (teamEntries.length > 0) {
    issues.push({
      ruleId: 'WIKI-007',
      docName,
      category: 'VerificationFreshness',
      status: 'WARN',
      message: `verified が team: アクターのみのため、human-reviewed へ昇格不可（generated.at: ${generatedAtStr}）`
    });
  }

  return issues;
}

function normalizeDocPath(rawPath: string): string {
  const withoutQuery = rawPath.split('#')[0].split('?')[0].trim();
  const unified = withoutQuery.replace(/\\/g, '/');
  const stripped = unified.replace(/^\/+/, '').replace(/^\.\//, '');
  const parts = stripped.split('/');
  const resolved: string[] = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') {
      resolved.pop();
    } else {
      resolved.push(p);
    }
  }
  return resolved.join('/');
}

/**
 * WIKI-008: 置換ポインタ整合チェック (FAIL)
 * - status: deprecated のファイルで superseded_by が未定義、参照先が存在しない、または循環参照している場合に FAIL とする。
 */
export function checkSupersededPointers(docs: LintDocumentInput[]): LintIssue[] {
  const issues: LintIssue[] = [];
  const docMap = new Map<string, LintDocumentInput>();

  for (const doc of docs) {
    const parsed = doc.frontmatter ?? parseFrontmatter(doc.text);
    const entry: LintDocumentInput = { ...doc, frontmatter: parsed };
    docMap.set(normalizeDocPath(doc.docName), entry);
    if (doc.docPath) {
      docMap.set(normalizeDocPath(doc.docPath), entry);
    }
  }

  for (const doc of docs) {
    const fm = doc.frontmatter ?? parseFrontmatter(doc.text);
    if (fm.status !== 'deprecated') {
      continue;
    }

    const pointer = (fm.superseded_by || '').trim();
    if (!pointer) {
      issues.push({
        ruleId: 'WIKI-008',
        docName: doc.docName,
        category: 'SupersededPointer',
        status: 'FAIL',
        message: 'status: deprecated ですが superseded_by が未定義です'
      });
      continue;
    }

    if (pointer.startsWith('https://')) {
      continue;
    }

    const targetKey = normalizeDocPath(pointer);
    if (!docMap.has(targetKey)) {
      issues.push({
        ruleId: 'WIKI-008',
        docName: doc.docName,
        category: 'SupersededPointer',
        status: 'FAIL',
        message: `superseded_by の参照先が存在しません: "${pointer}"`
      });
      continue;
    }

    // 循環参照チェック
    const visited = new Set<string>([normalizeDocPath(doc.docPath || doc.docName)]);
    let currentKey: string | null = targetKey;
    while (currentKey) {
      if (visited.has(currentKey)) {
        issues.push({
          ruleId: 'WIKI-008',
          docName: doc.docName,
          category: 'SupersededPointer',
          status: 'FAIL',
          message: `superseded_by に循環参照を検知しました: "${pointer}"`
        });
        break;
      }
      visited.add(currentKey);
      const nextDoc = docMap.get(currentKey);
      const nextPointer = (nextDoc?.frontmatter?.superseded_by || '').trim();
      if (!nextPointer || nextPointer.startsWith('https://')) {
        currentKey = null;
      } else {
        const nextKey = normalizeDocPath(nextPointer);
        currentKey = docMap.has(nextKey) ? nextKey : null;
      }
    }
  }

  return issues;
}

function isValidPathFormat(target: string): boolean {
  if (target.startsWith('https://')) return true;
  if (target.startsWith('/')) return !target.includes('\\');
  if (target.startsWith('./') || target.startsWith('../')) return !target.includes('\\');
  return false;
}

/**
 * WIKI-009: パス解決統一チェック (WARN)
 * - フロントマターのパス項目（resource, superseded_by 等）と本文リンクが、
 *   https: 絶対URL / ルート基準相対パス (/) / 明示的相対パス (./, ../) のいずれかに揃っており、
 *   ローカル参照先が実在することを確認する。
 */
export function checkPathResolution(
  text: string,
  docName: string,
  frontmatter: ParsedFrontmatter,
  existingPaths: Set<string>
): LintIssue[] {
  const issues: LintIssue[] = [];
  const normalizedExisting = new Set<string>();
  for (const p of existingPaths) {
    normalizedExisting.add(normalizeDocPath(p));
  }

  const checkSingleTarget = (target: string, source: string) => {
    const trimmed = target.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('mailto:')) {
      return;
    }

    if (!isValidPathFormat(trimmed)) {
      issues.push({
        ruleId: 'WIKI-009',
        docName,
        category: 'PathResolution',
        status: 'WARN',
        message: `${source} のパス形式が統一規約（https: または /・./ 始まり）に準拠していません: "${trimmed}"`
      });
    }

    if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
      const normalized = normalizeDocPath(trimmed);
      if (normalized && !normalizedExisting.has(normalized)) {
        issues.push({
          ruleId: 'WIKI-009',
          docName,
          category: 'PathResolution',
          status: 'WARN',
          message: `${source} の参照先が存在しません: "${trimmed}"`
        });
      }
    }
  };

  // フロントマター: resource / superseded_by
  if (frontmatter.resource) {
    const resources = Array.isArray(frontmatter.resource)
      ? frontmatter.resource
      : [frontmatter.resource];
    for (const r of resources) {
      checkSingleTarget(r, 'frontmatter.resource');
    }
  }
  if (frontmatter.superseded_by) {
    checkSingleTarget(frontmatter.superseded_by, 'frontmatter.superseded_by');
  }

  // 本文 Markdown リンク
  const body = stripFrontmatter(text);
  const linkRegex = /\[([^\]]+)\]\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(body)) !== null) {
    checkSingleTarget(match[2], 'body link');
  }

  return issues;
}

/**
 * ローカルドキュメント集合に対して WIKI-007〜009 を一括実行するヘルパー
 */
/**
 * WIKI-011: 単独 CR (\r without \n) 混入チェック (FAIL)
 */
export function checkBareCarriageReturns(text: string, docName: string): LintIssue[] {
  const matches = text.match(/\r(?!\n)/g);
  if (!matches || matches.length === 0) return [];
  return [{
    ruleId: 'WIKI-011',
    docName,
    category: 'BareCarriageReturn',
    status: 'FAIL',
    message: `単独の CR (\\r) が ${matches.length} 箇所検出されました。LF (\\n) へ正規化してください。`
  }];
}

/**
 * WIKI-012: OKF v0.3 バージョン & タイムゾーン付き ISO 8601 日時検証 (FAIL)
 * - okf_version が "0.3" であることを確認（CLAUDE.md は除外）
 * - updated / created / stale_after / last_verified / generated.at / verified[].at / sources[].last_modified
 *   が存在する場合、タイムゾーンオフセット（+09:00 / Z 等）付きの ISO 8601 形式であることを確認（YYYY-MM-DD のみは NG）
 */
export function checkOkfVersionAndTimestamps(
  frontmatter: ParsedFrontmatter,
  docName: string,
  excludedDocs: string[] = EXCLUDED_OKF_VERSION_DOCS
): LintIssue[] {
  const baseName = docName.split(/[\\/]/).pop() || docName;
  if (excludedDocs.includes(baseName)) {
    return [];
  }

  const issues: LintIssue[] = [];
  if (!frontmatter.hasFrontmatter) {
    issues.push({
      ruleId: 'WIKI-012',
      docName,
      category: 'OkfVersionGuard',
      status: 'FAIL',
      message: 'フロントマターが存在しません（okf_version: "0.3" が必要です）。'
    });
    return issues;
  }

  const okfVersion = typeof frontmatter.fields['okf_version'] === 'string'
    ? String(frontmatter.fields['okf_version']).trim()
    : '';
  if (okfVersion !== '0.3') {
    issues.push({
      ruleId: 'WIKI-012',
      docName,
      category: 'OkfVersionGuard',
      status: 'FAIL',
      message: `okf_version が "0.3" ではありません（現在値: "${okfVersion || 'MISSING'}"）。`
    });
  }

  const checkTimestampValue = (keyPath: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return;
    const str = String(value).trim();
    if (!ISO8601_TZ_REGEX.test(str)) {
      issues.push({
        ruleId: 'WIKI-012',
        docName,
        category: 'TimestampOffset',
        status: 'FAIL',
        message: `${keyPath} にタイムゾーンオフセット付き ISO 8601 形式（例: +09:00 / Z）が必要です（現在値: "${str}"）。`
      });
    }
  };

  for (const key of TOP_LEVEL_TIMESTAMP_KEYS) {
    if (Object.prototype.hasOwnProperty.call(frontmatter.fields, key)) {
      checkTimestampValue(key, frontmatter.fields[key]);
    }
  }

  if (frontmatter.generated && frontmatter.generated.at !== undefined) {
    checkTimestampValue('generated.at', frontmatter.generated.at);
  }

  if (Array.isArray(frontmatter.verified)) {
    frontmatter.verified.forEach((entry, idx) => {
      if (entry.at !== undefined) {
        checkTimestampValue(`verified[${idx}].at`, entry.at);
      }
    });
  }

  const sourcesRaw = frontmatter.fields['sources'];
  if (Array.isArray(sourcesRaw)) {
    sourcesRaw.forEach((entry, idx) => {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>;
        if (rec['last_modified'] !== undefined) {
          checkTimestampValue(`sources[${idx}].last_modified`, rec['last_modified']);
        }
      }
    });
  }

  return issues;
}

export function lintLocalDocuments(docs: LintDocumentInput[]): LintIssue[] {
  const issues: LintIssue[] = [];
  const existingPaths = new Set<string>();
  const prepared: LintDocumentInput[] = [];

  for (const doc of docs) {
    existingPaths.add(doc.docName);
    if (doc.docPath) existingPaths.add(doc.docPath);
    prepared.push({
      ...doc,
      frontmatter: doc.frontmatter ?? parseFrontmatter(doc.text)
    });
  }

  for (const doc of prepared) {
    const fm = doc.frontmatter!;
    issues.push(...checkVerificationFreshness(fm, doc.docName));
    issues.push(...checkPathResolution(doc.text, doc.docName, fm, existingPaths));
    issues.push(...checkBareCarriageReturns(doc.text, doc.docName));
    issues.push(...checkOkfVersionAndTimestamps(fm, doc.docName));
  }
  issues.push(...checkSupersededPointers(prepared));

  return issues;
}

export function runFullWikiLint(): LintAuditResult {
  Logger.log('=== LLM Wiki Health & Lint Audit 開始 (SEC-08: Judge by Rule) ===');
  const issues: LintIssue[] = [];
  let scannedCount = 0;

  // WIKI-006 / WIKI-008 / WIKI-009 準備: 全マスター名集合と被参照カウンター
  const validDocNames = new Set(WIKI_DOCS.map(d => d.name));
  const inboundRefCount = new Map<string, number>(WIKI_DOCS.map(d => [d.name, 0]));
  const parsedDocs: LintDocumentInput[] = [];

  for (const doc of WIKI_DOCS) {
    try {
      const gDoc = DocumentApp.openById(doc.id);
      const body = gDoc.getBody();
      const text = body.getText();
      scannedCount++;

      // WIKI-005: log.md 肥大化・ネスト表検知ガード (50,000文字上限 / テーブル数5上限)
      if (doc.name === 'log.md' || doc.id === '15m6Rk7ey3rUoFY4zpP9R0NxTKHF8iecI0wd9ea8GKxI') {
        const tableCount = body.getTables().length;
        if (text.length > 50000 || tableCount > 5) {
          issues.push({
            ruleId: 'WIKI-005',
            docName: doc.name,
            category: 'LogSizeGuard',
            status: 'FAIL',
            message: `log.md 肥大化・ネスト表検知 (文字数: ${text.length}/上限50,000, テーブル数: ${tableCount}/上限5)。月次アーカイブ分割を実行してください。`
          });
        }
      }

      // WIKI-001: 破損・不正URLチェック (FAIL判定)
      const linkRegex = /\[([^\]]+)\]\(([^)]*)\)/g;
      let match: RegExpExecArray | null;
      while ((match = linkRegex.exec(text)) !== null) {
        const linkText = match[1];
        const url = match[2].trim();
        if (!url || url === '#' || !url.startsWith('http')) {
          issues.push({
            ruleId: 'WIKI-001',
            docName: doc.name,
            category: 'BrokenLink',
            status: 'FAIL',
            message: `不正または空のURL: [${linkText}](${url})`
          });
        }
      }

      // WIKI-002: 日付表記揺れチェック (FAIL判定)
      const slashDateRegex = /\b202\d\/(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\b/g;
      let dateMatch: RegExpExecArray | null;
      while ((dateMatch = slashDateRegex.exec(text)) !== null) {
        issues.push({
          ruleId: 'WIKI-002',
          docName: doc.name,
          category: 'DateFormat',
          status: 'FAIL',
          message: `スラッシュ区切りの日付表記 (推奨: YYYY-MM-DD): "${dateMatch[0]}"`
        });
      }

      // WIKI-003: センシティブデータ候補 (UNKNOWN判定: LLM調査・文脈確認へ委譲)
      const myNumberRegex = /\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g;
      if (myNumberRegex.test(text)) {
        issues.push({
          ruleId: 'WIKI-003',
          docName: doc.name,
          category: 'SensitiveData',
          status: 'UNKNOWN',
          message: '12桁の連続数値（マイナンバー等の機密番号候補・要文脈確認）を検知'
        });
      }

      // WIKI-004: 未解決の問い・TODOの抽出 (UNKNOWN判定: 意味的レビューへ委譲)
      const lines = text.split('\n');
      for (const line of lines) {
        if (line.includes('【未解決の問い】') || line.includes('要確認') || line.includes('TODO') || line.includes('FIXME')) {
          issues.push({
            ruleId: 'WIKI-004',
            docName: doc.name,
            category: 'OpenQuestion',
            status: 'UNKNOWN',
            message: line.trim().substring(0, 100)
          });
        }
      }

      // WIKI-006: クロスリファレンス抽出 & 被参照カウント
      const crossRefIssues = checkCrossReferencesInText(text, doc.name, validDocNames, inboundRefCount);
      issues.push(...crossRefIssues);

      // WIKI-007 / WIKI-008 / WIKI-009 / WIKI-012: OKF v0.3 汎用ライフサイクル規約
      const fm = parseFrontmatter(text);
      parsedDocs.push({ docName: doc.name, text, frontmatter: fm });
      issues.push(...checkVerificationFreshness(fm, doc.name));
      issues.push(...checkPathResolution(text, doc.name, fm, validDocNames));
      issues.push(...checkOkfVersionAndTimestamps(fm, doc.name));

    } catch (e: any) {
      Logger.log(`[エラー] ${doc.name} の読み込みに失敗: ${e.message}`);
    }
  }

  // WIKI-006: 全ドキュメント走査完了後、孤立マスター (Orphan Documents) 判定
  const orphanIssues = detectOrphanDocuments(WIKI_DOCS.map(d => d.name), inboundRefCount, EXCLUDED_ORPHAN_DOCS);
  issues.push(...orphanIssues);

  // WIKI-008: 置換ポインタ整合チェック
  issues.push(...checkSupersededPointers(parsedDocs));

  const failCount = issues.filter(i => i.status === 'FAIL').length;
  const warnCount = issues.filter(i => i.status === 'WARN').length;
  const unknownCount = issues.filter(i => i.status === 'UNKNOWN').length;

  let overallStatus: DeterministicStatus = 'PASS';
  if (failCount > 0) {
    overallStatus = 'FAIL';
  } else if (warnCount > 0) {
    overallStatus = 'WARN';
  } else if (unknownCount > 0) {
    overallStatus = 'UNKNOWN';
  }

  const ruleSummaries: RuleSummary[] = [
    {
      ruleId: 'WIKI-001',
      name: 'Broken/Invalid Links',
      status: issues.some(i => i.ruleId === 'WIKI-001' && i.status === 'FAIL') ? 'FAIL' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-001').length
    },
    {
      ruleId: 'WIKI-002',
      name: 'Date Format Standard (YYYY-MM-DD)',
      status: issues.some(i => i.ruleId === 'WIKI-002' && i.status === 'FAIL') ? 'FAIL' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-002').length
    },
    {
      ruleId: 'WIKI-003',
      name: 'Sensitive Identifier Scan',
      status: issues.some(i => i.ruleId === 'WIKI-003' && i.status === 'UNKNOWN') ? 'UNKNOWN' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-003').length
    },
    {
      ruleId: 'WIKI-004',
      name: 'Open Questions & Backlog TODOs',
      status: issues.some(i => i.ruleId === 'WIKI-004' && i.status === 'UNKNOWN') ? 'UNKNOWN' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-004').length
    },
    {
      ruleId: 'WIKI-005',
      name: 'log.md Size & Table Bloat Guard (<=50KB / <=5 tables)',
      status: issues.some(i => i.ruleId === 'WIKI-005' && i.status === 'FAIL') ? 'FAIL' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-005').length
    },
    {
      ruleId: 'WIKI-006',
      name: 'Cross-Reference & Orphan Guard',
      status: issues.some(i => i.ruleId === 'WIKI-006' && i.status === 'FAIL')
        ? 'FAIL'
        : issues.some(i => i.ruleId === 'WIKI-006' && i.status === 'UNKNOWN')
        ? 'UNKNOWN'
        : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-006').length
    },
    {
      ruleId: 'WIKI-007',
      name: 'Verification Freshness (OKF v0.3)',
      status: issues.some(i => i.ruleId === 'WIKI-007' && i.status === 'WARN') ? 'WARN' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-007').length
    },
    {
      ruleId: 'WIKI-008',
      name: 'Superseded Pointer Integrity (OKF v0.3)',
      status: issues.some(i => i.ruleId === 'WIKI-008' && i.status === 'FAIL') ? 'FAIL' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-008').length
    },
    {
      ruleId: 'WIKI-009',
      name: 'Path Resolution Uniformity (OKF v0.3)',
      status: issues.some(i => i.ruleId === 'WIKI-009' && i.status === 'WARN') ? 'WARN' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-009').length
    },
    {
      ruleId: 'WIKI-011',
      name: 'Bare CR Normalization',
      status: issues.some(i => i.ruleId === 'WIKI-011' && i.status === 'FAIL') ? 'FAIL' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-011').length
    },
    {
      ruleId: 'WIKI-012',
      name: 'OKF v0.3 Version & Timezone Timestamp Guard',
      status: issues.some(i => i.ruleId === 'WIKI-012' && i.status === 'FAIL') ? 'FAIL' : 'PASS',
      count: issues.filter(i => i.ruleId === 'WIKI-012').length
    }
  ];

  // レポート出力
  Logger.log('-----------------------------------------');
  Logger.log(`Overall Deterministic Status: [${overallStatus}]`);
  Logger.log(`走査完了ドキュメント数: ${scannedCount} / ${WIKI_DOCS.length}`);
  Logger.log(`検知イシュー総数: ${issues.length} 件 (FAIL: ${failCount}, WARN: ${warnCount}, UNKNOWN: ${unknownCount})`);

  ruleSummaries.forEach(r => {
    Logger.log(`- [${r.status}] ${r.ruleId} ${r.name}: ${r.count} 件`);
  });

  if (issues.length > 0) {
    Logger.log('--- [主な検知詳細 (抜粋)] ---');
    issues.slice(0, 15).forEach(issue => {
      Logger.log(`[${issue.status}] (${issue.ruleId}/${issue.category}) ${issue.docName}: ${issue.message}`);
    });
  }
  Logger.log('=========================================');

  return {
    timestamp: new Date().toISOString(),
    overallStatus,
    scannedDocs: scannedCount,
    totalDocs: WIKI_DOCS.length,
    ruleSummaries,
    issues
  };
}
