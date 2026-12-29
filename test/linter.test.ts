const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadLinterFunctions() {
  const linterJsPath = path.join(__dirname, '../dist/linter.js');
  const jsCode = fs.readFileSync(linterJsPath, 'utf8');

  const sandbox = {
    Logger: { log: () => {} },
    DocumentApp: {},
    WIKI_DOCS: [],
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(jsCode, sandbox);

  return {
    checkCrossReferencesInText: sandbox.checkCrossReferencesInText,
    detectOrphanDocuments: sandbox.detectOrphanDocuments,
    EXCLUDED_ORPHAN_DOCS: sandbox.EXCLUDED_ORPHAN_DOCS,
    parseFrontmatter: sandbox.parseFrontmatter,
    updateFrontmatter: sandbox.updateFrontmatter,
    checkVerificationFreshness: sandbox.checkVerificationFreshness,
    checkSupersededPointers: sandbox.checkSupersededPointers,
    checkPathResolution: sandbox.checkPathResolution,
    lintLocalDocuments: sandbox.lintLocalDocuments
  };
}

const {
  checkCrossReferencesInText,
  detectOrphanDocuments,
  EXCLUDED_ORPHAN_DOCS,
  parseFrontmatter,
  updateFrontmatter,
  checkVerificationFreshness,
  checkSupersededPointers,
  checkPathResolution
} = loadLinterFunctions();

test('WIKI-006: 存在しない about-dummy-notfound.md を検知して BrokenCrossReference (FAIL) を起票する', () => {
  const validDocNames = new Set(['about-me.md', 'about-car.md', 'about-pet.md']);
  const inboundRefCount = new Map([
    ['about-me.md', 0],
    ['about-car.md', 0],
    ['about-pet.md', 0]
  ]);

  const text = '詳細は [about-dummy-notfound.md](https://example.com) を参照してください。';
  const issues = checkCrossReferencesInText(text, 'about-car.md', validDocNames, inboundRefCount);

  assert.equal(issues.length, 1);
  assert.equal(issues[0].ruleId, 'WIKI-006');
  assert.equal(issues[0].category, 'BrokenCrossReference');
  assert.equal(issues[0].status, 'FAIL');
  assert.match(issues[0].message, /about-dummy-notfound\.md/);
});

test('WIKI-006: 正当なリンク（about-pet.md）を含むテキスト走査で inboundRefCount が加算されエラーが出ない', () => {
  const validDocNames = new Set(['about-me.md', 'about-car.md', 'about-pet.md']);
  const inboundRefCount = new Map([
    ['about-me.md', 0],
    ['about-car.md', 0],
    ['about-pet.md', 0]
  ]);

  const text = '愛猫の情報は about-pet.md に記録されています。';
  const issues = checkCrossReferencesInText(text, 'about-car.md', validDocNames, inboundRefCount);

  assert.equal(issues.length, 0);
  assert.equal(inboundRefCount.get('about-pet.md'), 1);
});

test('WIKI-006: 起点文書（about-me.md 等）が被参照 0 でも OrphanDocument 判定から除外される', () => {
  const allDocNames = ['about-me.md', 'README.md', 'log.md', 'AGENTS.md', 'custom-instructions-master.md', 'about-car.md'];
  const inboundRefCount = new Map([
    ['about-me.md', 0],
    ['README.md', 0],
    ['log.md', 0],
    ['AGENTS.md', 0],
    ['custom-instructions-master.md', 0],
    ['about-car.md', 1]
  ]);

  const issues = detectOrphanDocuments(allDocNames, inboundRefCount, EXCLUDED_ORPHAN_DOCS);

  // 起点文書群は被参照0でも除外されるため、issuesは0件
  assert.equal(issues.length, 0);
});

test('WIKI-006: 被参照 0 の一般マスターが OrphanDocument (UNKNOWN) として起票される', () => {
  const allDocNames = ['about-me.md', 'about-car.md', 'about-isolated.md'];
  const inboundRefCount = new Map([
    ['about-me.md', 0],
    ['about-car.md', 1],
    ['about-isolated.md', 0]
  ]);

  const issues = detectOrphanDocuments(allDocNames, inboundRefCount, EXCLUDED_ORPHAN_DOCS);

  assert.equal(issues.length, 1);
  assert.equal(issues[0].ruleId, 'WIKI-006');
  assert.equal(issues[0].category, 'OrphanDocument');
  assert.equal(issues[0].status, 'UNKNOWN');
  assert.equal(issues[0].docName, 'about-isolated.md');
});

// ============================================================
// WIKI-007: 検証鮮度チェック (WARN)
// ============================================================

test('WIKI-007 正常系: human: 検証が generated.at 以上であれば警告なし', () => {
  const md = [
    '---',
    'okf_version: "0.3"',
    'generated:',
    '  at: "2026-12-10"',
    'verified:',
    '  - by: "human:ryohei"',
    '    at: "2026-12-12"',
    '---',
    'Body'
  ].join('\n');
  const fm = parseFrontmatter(md);
  const issues = checkVerificationFreshness(fm, 'about-car.md');
  assert.equal(issues.length, 0);
});

test('WIKI-007 正常系: generated.at が存在しない場合は対象外', () => {
  const md = [
    '---',
    'okf_version: "0.3"',
    'verified:',
    '  - by: "team:qa"',
    '    at: "2026-12-01"',
    '---',
    'Body'
  ].join('\n');
  const fm = parseFrontmatter(md);
  const issues = checkVerificationFreshness(fm, 'about-car.md');
  assert.equal(issues.length, 0);
});

test('WIKI-007 異常系: human: 検証がすべて generated.at より古い場合は WARN (unverified 相当)', () => {
  const md = [
    '---',
    'okf_version: "0.3"',
    'generated:',
    '  at: "2026-12-15"',
    'verified:',
    '  - by: "human:ryohei"',
    '    at: "2026-12-01"',
    '---',
    'Body'
  ].join('\n');
  const fm = parseFrontmatter(md);
  const issues = checkVerificationFreshness(fm, 'about-car.md');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].ruleId, 'WIKI-007');
  assert.equal(issues[0].status, 'WARN');
  assert.match(issues[0].message, /unverified/);
});

test('WIKI-007 異常系: human: が古く machine: 検証がある場合は WARN (machine-confirmed 相当)', () => {
  const md = [
    '---',
    'okf_version: "0.3"',
    'generated:',
    '  at: "2026-12-15"',
    'verified:',
    '  - by: "human:ryohei"',
    '    at: "2026-12-01"',
    '  - by: "machine:linter"',
    '    at: "2026-12-16"',
    '---',
    'Body'
  ].join('\n');
  const fm = parseFrontmatter(md);
  const issues = checkVerificationFreshness(fm, 'about-car.md');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].ruleId, 'WIKI-007');
  assert.equal(issues[0].status, 'WARN');
  assert.match(issues[0].message, /machine-confirmed/);
});

test('WIKI-007 異常系: team: アクターのみの場合は human-reviewed 昇格不可として WARN', () => {
  const md = [
    '---',
    'okf_version: "0.3"',
    'generated:',
    '  at: "2026-12-15"',
    'verified:',
    '  - by: "team:editors"',
    '    at: "2026-12-16"',
    '---',
    'Body'
  ].join('\n');
  const fm = parseFrontmatter(md);
  const issues = checkVerificationFreshness(fm, 'about-car.md');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].ruleId, 'WIKI-007');
  assert.equal(issues[0].status, 'WARN');
  assert.match(issues[0].message, /team:/);
});

// ============================================================
// WIKI-008: 置換ポインタ整合 (FAIL)
// ============================================================

test('WIKI-008 正常系: deprecated 文書が実在する非循環の superseded_by を指している場合は PASS', () => {
  const docs = [
    { docName: 'old.md', text: '---\nstatus: deprecated\nsuperseded_by: ./new.md\n---\nold' },
    { docName: 'new.md', text: '---\nstatus: active\n---\nnew' }
  ];
  const issues = checkSupersededPointers(docs);
  assert.equal(issues.length, 0);
});

test('WIKI-008 異常系: deprecated で superseded_by が未定義の場合は FAIL', () => {
  const docs = [
    { docName: 'old.md', text: '---\nstatus: deprecated\n---\nold' }
  ];
  const issues = checkSupersededPointers(docs);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].ruleId, 'WIKI-008');
  assert.equal(issues[0].status, 'FAIL');
  assert.match(issues[0].message, /未定義/);
});

test('WIKI-008 異常系: deprecated で superseded_by の参照先が存在しない場合は FAIL', () => {
  const docs = [
    { docName: 'old.md', text: '---\nstatus: deprecated\nsuperseded_by: ./missing.md\n---\nold' }
  ];
  const issues = checkSupersededPointers(docs);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].ruleId, 'WIKI-008');
  assert.equal(issues[0].status, 'FAIL');
  assert.match(issues[0].message, /missing\.md/);
});

test('WIKI-008 異常系: deprecated 文書間で循環参照している場合は FAIL', () => {
  const docs = [
    { docName: 'a.md', text: '---\nstatus: deprecated\nsuperseded_by: ./b.md\n---\na' },
    { docName: 'b.md', text: '---\nstatus: deprecated\nsuperseded_by: ./a.md\n---\nb' }
  ];
  const issues = checkSupersededPointers(docs);
  assert.equal(issues.length, 2);
  assert.ok(issues.every(i => i.ruleId === 'WIKI-008' && i.status === 'FAIL'));
  assert.ok(issues.every(i => /循環参照/.test(i.message)));
});

// ============================================================
// WIKI-009: パス解決統一 (WARN)
// ============================================================

test('WIKI-009 正常系: https: 絶対URL / / 始まり / ./ 始まりで実在する参照は WARN なし', () => {
  const md = [
    '---',
    'resource: https://example.com/spec',
    'superseded_by: /about-new.md',
    '---',
    '詳細は [車両](./about-car.md) と [外部](https://example.com) を参照。'
  ].join('\n');
  const fm = parseFrontmatter(md);
  const existing = new Set(['about-car.md', 'about-new.md']);
  const issues = checkPathResolution(md, 'about-me.md', fm, existing);
  assert.equal(issues.length, 0);
});

test('WIKI-009 異常系: スキームなしベアパスや存在しない相対パスを WARN 検知する', () => {
  const md = [
    '---',
    'resource: about-car.md',
    '---',
    '詳細は [欠損](./about-missing.md) と [非推奨](http://example.com) を参照。'
  ].join('\n');
  const fm = parseFrontmatter(md);
  const existing = new Set(['about-car.md']);
  const issues = checkPathResolution(md, 'about-me.md', fm, existing);
  assert.equal(issues.length, 3);
  assert.ok(issues.every(i => i.ruleId === 'WIKI-009' && i.status === 'WARN'));
});

// ============================================================
// WIKI-010: 未知キー非破壊（回帰テスト）
// ============================================================

test('WIKI-010 正常系: フロントマター更新前後で未知キー（x-custom-owner 等）と値が完全に保持される', () => {
  const original = [
    '---',
    'okf_version: "0.2"',
    'title: Sample',
    'x-custom-owner: "ryohei-fujii"',
    'x-custom-meta:',
    '  tier: primary',
    '  tags: [keep-me, safe]',
    '---',
    '# Body',
    'Content stays untouched.'
  ].join('\n');

  const updated = updateFrontmatter(original, {
    okf_version: '0.3',
    description: 'Updated routing description.'
  });

  const fm = parseFrontmatter(updated);
  assert.equal(fm.fields['okf_version'], '0.3');
  assert.equal(fm.fields['title'], 'Sample');
  assert.equal(fm.fields['description'], 'Updated routing description.');
  assert.equal(fm.fields['x-custom-owner'], 'ryohei-fujii');
  assert.match(updated, /x-custom-meta:\n  tier: primary\n  tags: \[keep-me, safe\]/);
  assert.match(updated, /# Body\nContent stays untouched\./);
});

test('WIKI-010 異常系/境界: CR単体改行のフロントマターでも未知キーを破壊せずに更新できる', () => {
  const original = '---\rokf_version: "0.2"\rx-custom-owner: "kept"\r---\rBody text';
  const updated = updateFrontmatter(original, { okf_version: '0.3' });
  const fm = parseFrontmatter(updated);
  assert.equal(fm.fields['okf_version'], '0.3');
  assert.equal(fm.fields['x-custom-owner'], 'kept');
  assert.match(updated, /Body text$/);
});
