import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SEVERITY_ORDER = {
  FAIL: 0,
  WARN: 1,
  UNKNOWN: 2,
  PASS: 3
};

const DEFAULT_DIR = path.join(os.homedir(), 'about-me');
const DEFAULT_LIMIT = 25;

const SUGGESTION_MAP = {
  'WIKI-001': '有効なURLまたは相対パスへ修正',
  'WIKI-002': 'YYYY-MM-DD 形式へ統一',
  'WIKI-003': '機密番号か文脈確認（不要ならマスク）',
  'WIKI-004': '要確認・TODOを解消またはTasksへ移管',
  'WIKI-005': 'log.md を月次アーカイブへ分割',
  'WIKI-006': '参照リンク追加または孤立文書をindex接続',
  'WIKI-007': 'human検証日を更新または記述を確認',
  'WIKI-008': 'superseded_by の実在・非循環を修正',
  'WIKI-009': 'https: または ./ / / 始まりの実在パスへ統一',
  'WIKI-010': '未知キー保持のままフロントマター修正',
  'WIKI-011': '単独CRをLF (\\n) へ正規化',
  'WIKI-012': 'okf_version "0.3" ＆ ISO 8601 +09:00 へ統一'
};

export function loadLintLocalDocuments(distLinterPath) {
  const code = fs.readFileSync(distLinterPath, 'utf8');
  const sandbox = {
    Logger: { log: () => {} },
    DocumentApp: {},
    WIKI_DOCS: [],
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  if (typeof sandbox.lintLocalDocuments !== 'function') {
    throw new Error('lintLocalDocuments not found in dist/linter.js');
  }
  return sandbox.lintLocalDocuments;
}

export function sortIssuesByPriority(issues) {
  return [...issues].sort((a, b) => {
    const sa = SEVERITY_ORDER[a.status] ?? 9;
    const sb = SEVERITY_ORDER[b.status] ?? 9;
    if (sa !== sb) return sa - sb;
    if (a.ruleId !== b.ruleId) return String(a.ruleId).localeCompare(String(b.ruleId));
    return String(a.docName).localeCompare(String(b.docName));
  });
}

export function formatWeeklyReview(issues, opts = {}) {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const dateStr = opts.dateStr || new Date().toISOString().slice(0, 10);

  if (!issues || issues.length === 0) {
    return `[Wiki Lint 週次レビュー] 問題なし (0件)`;
  }

  const sorted = sortIssuesByPriority(issues);
  const shown = sorted.slice(0, limit);
  const carryOver = Math.max(0, sorted.length - shown.length);

  const lines = [
    `[Wiki Lint 週次レビュー] ${dateStr}（表示: ${shown.length}/${sorted.length}件・目安30分）`
  ];

  shown.forEach((issue, idx) => {
    const suggestion = SUGGESTION_MAP[issue.ruleId] || '内容を確認して修正';
    lines.push(
      `${idx + 1}. [${issue.status}/${issue.ruleId}] ${issue.docName}: ${issue.message} → ${suggestion} / 回答: 1=反映 / 2=スキップ / 3=保留`
    );
  });

  if (carryOver > 0) {
    lines.push(`次週繰越: ${carryOver}件`);
  }

  return lines.join('\n');
}

export function parseArgs(argv) {
  let targetDir = DEFAULT_DIR;
  let limit = DEFAULT_LIMIT;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dir' && argv[i + 1]) {
      targetDir = argv[++i];
    } else if (arg.startsWith('--dir=')) {
      targetDir = arg.slice('--dir='.length);
    } else if (arg === '--limit' && argv[i + 1]) {
      limit = Number(argv[++i]);
    } else if (arg.startsWith('--limit=')) {
      limit = Number(arg.slice('--limit='.length));
    }
  }

  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error(`Invalid --limit value: ${limit}`);
  }

  return { targetDir: path.resolve(targetDir), limit };
}

export function scanLocalWikiDir(targetDir, lintLocalDocuments) {
  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const docs = [];

  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
    const full = path.join(targetDir, ent.name);
    const text = fs.readFileSync(full, 'utf8');
    docs.push({ docName: ent.name, docPath: ent.name, text });
  }

  return {
    scannedCount: docs.length,
    issues: lintLocalDocuments(docs)
  };
}

export function runWeeklyReview(argv, opts = {}) {
  const { targetDir, limit } = parseArgs(argv);
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const distLinterPath = opts.distLinterPath || path.join(__dirname, '../dist/linter.js');
  const lintLocalDocuments = loadLintLocalDocuments(distLinterPath);
  const { scannedCount, issues } = scanLocalWikiDir(targetDir, lintLocalDocuments);
  const output = formatWeeklyReview(issues, { limit, dateStr: opts.dateStr });
  return { targetDir, scannedCount, limit, totalIssues: issues.length, output };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const res = runWeeklyReview(process.argv.slice(2));
    console.log(res.output);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
