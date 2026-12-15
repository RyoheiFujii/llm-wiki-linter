import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  splitMarkdownSections,
  buildZomaPayloads,
  classifyZomaResult,
  runAudit
} from '../scripts/zoma-audit.mjs';

test('splitMarkdownSections splits by ## headings and preserves content', () => {
  const md = '# Title\nIntro\n\n## Section A\nBody A\n\n## Section B\nBody B\n';
  const sections = splitMarkdownSections(md);
  assert.equal(sections.length, 3);
  assert.equal(sections[0].heading, '(preamble)');
  assert.equal(sections[1].heading, 'Section A');
  assert.equal(sections[2].heading, 'Section B');
});

test('classifyZomaResult enforces 0.85 confidence threshold as NEEDS_REVIEW', () => {
  assert.deepEqual(classifyZomaResult({ decision: 'PASS', confidence: 0.84 }), {
    status: 'NEEDS_REVIEW',
    confidence: 0.84
  });
  assert.deepEqual(classifyZomaResult({ decision: 'PASS', confidence: 0.85 }), {
    status: 'PASS',
    confidence: 0.85
  });
  assert.deepEqual(classifyZomaResult({ decision: 'FAIL', confidence: 0.92 }), {
    status: 'FAIL',
    confidence: 0.92
  });
});

test('runAudit --dry-run performs no HTTP fetch and reports section count and bytes', async () => {
  const tmpFile = path.join(os.tmpdir(), `zoma_dry_${Date.now()}.md`);
  fs.writeFileSync(tmpFile, '# Doc\n\n## One\nhello\n\n## Two\nworld\n', 'utf8');
  let fetchCalled = false;
  const logs = [];

  try {
    const res = await runAudit(['--dry-run', tmpFile], {
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('Must not call fetch in dry-run');
      },
      log: (m) => logs.push(m)
    });
    assert.equal(fetchCalled, false);
    assert.equal(res.mode, 'dry-run');
    assert.equal(res.count, 3);
    assert.ok(res.totalBytes > 0);
    assert.ok(logs.some((l) => l.includes('Sections: 3')));
  } finally {
    fs.unlinkSync(tmpFile);
  }
});

test('runAudit --execute fails immediately when GEMINI_API_KEY is unset', async () => {
  const tmpFile = path.join(os.tmpdir(), `zoma_exec_${Date.now()}.md`);
  fs.writeFileSync(tmpFile, '## One\nhello\n', 'utf8');

  try {
    await assert.rejects(
      () => runAudit(['--execute', tmpFile], { env: {} }),
      /GEMINI_API_KEY is unset/
    );
  } finally {
    fs.unlinkSync(tmpFile);
  }
});

test('buildZomaPayloads sets maxOutputTokens to 0 for Decisions API', () => {
  const items = buildZomaPayloads('about-digital.md', '## Test\ncontent');
  assert.equal(items.length, 1);
  assert.equal(items[0].payload.generationConfig.maxOutputTokens, 0);
});
