import test from 'node:test';
import assert from 'node:assert/strict';
import { sortIssuesByPriority, formatWeeklyReview } from '../scripts/weekly-review.mjs';

test('weekly-review: 0件のときは簡潔な問題なしメッセージを返す', () => {
  const out = formatWeeklyReview([], { limit: 25, dateStr: '2026-12-30' });
  assert.equal(out, '[Wiki Lint 週次レビュー] 問題なし (0件)');
});

test('weekly-review: 優先度ソートが FAIL → WARN → UNKNOWN の順になる', () => {
  const issues = [
    { ruleId: 'WIKI-004', docName: 'a.md', status: 'UNKNOWN', message: 'todo' },
    { ruleId: 'WIKI-009', docName: 'b.md', status: 'WARN', message: 'path' },
    { ruleId: 'WIKI-012', docName: 'c.md', status: 'FAIL', message: 'okf' }
  ];
  const sorted = sortIssuesByPriority(issues);
  assert.deepEqual(sorted.map((i) => i.status), ['FAIL', 'WARN', 'UNKNOWN']);
});

test('weekly-review: 上限スライスで超過分が次週繰越件数として出力される', () => {
  const issues = [
    { ruleId: 'WIKI-012', docName: 'a.md', status: 'FAIL', message: 'm1' },
    { ruleId: 'WIKI-009', docName: 'b.md', status: 'WARN', message: 'm2' },
    { ruleId: 'WIKI-004', docName: 'c.md', status: 'UNKNOWN', message: 'm3' }
  ];
  const out = formatWeeklyReview(issues, { limit: 2, dateStr: '2026-12-30' });
  const lines = out.split('\n');
  assert.equal(lines[0], '[Wiki Lint 週次レビュー] 2026-12-30（表示: 2/3件・目安30分）');
  assert.match(lines[1], /^1\. \[FAIL\/WIKI-012\] a\.md: m1/);
  assert.match(lines[2], /^2\. \[WARN\/WIKI-009\] b\.md: m2/);
  assert.equal(lines[3], '次週繰越: 1件');
});
