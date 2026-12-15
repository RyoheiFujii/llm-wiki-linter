import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ZOMA_MODEL = 'gemini-decision-1';
export const CONFIDENCE_THRESHOLD = 0.85;
export const ZOMA_CRITERIA = [
  {
    id: 'SECRET_LEAK',
    question: 'Does this section contain plaintext API keys, tokens, passwords, or private credentials?'
  },
  {
    id: 'SSOT_CONSISTENCY',
    question: 'Does this section contradict canonical SSOT paths, IDs, or operational rules without clear deprecation?'
  }
];

/**
 * Split markdown text by level-2 headings (## ).
 * @param {string} markdown
 * @returns {Array<{ heading: string, body: string }>}
 */
export function splitMarkdownSections(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let currentHeading = '(preamble)';
  let buffer = [];

  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      const text = buffer.join('\n').trim();
      if (text.length > 0 || sections.length > 0) {
        sections.push({ heading: currentHeading, body: text });
      }
      currentHeading = line.replace(/^##\s+/, '').trim();
      buffer = [line];
    } else {
      buffer.push(line);
    }
  }

  const tail = buffer.join('\n').trim();
  if (tail.length > 0) {
    sections.push({ heading: currentHeading, body: tail });
  }
  return sections;
}

/**
 * Build ZOMA (Decisions API) payloads for each section.
 * @param {string} filePath
 * @param {string} markdown
 * @returns {Array<{ heading: string, payload: object, bytes: number }>}
 */
export function buildZomaPayloads(filePath, markdown) {
  const sections = splitMarkdownSections(markdown);
  const docName = path.basename(filePath);

  return sections.map((sec) => {
    const payload = {
      model: ZOMA_MODEL,
      input: `[${docName} :: ${sec.heading}]\n${sec.body}`,
      criteria: ZOMA_CRITERIA,
      generationConfig: {
        maxOutputTokens: 0
      }
    };
    const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    return { heading: sec.heading, payload, bytes };
  });
}

/**
 * Classify a ZOMA decision score against the 0.85 confidence threshold.
 * @param {{ decision?: string, confidence?: number }} result
 * @returns {{ status: 'PASS' | 'FAIL' | 'NEEDS_REVIEW', confidence: number }}
 */
export function classifyZomaResult(result) {
  const confidence = typeof result?.confidence === 'number' ? result.confidence : 0;
  if (confidence < CONFIDENCE_THRESHOLD) {
    return { status: 'NEEDS_REVIEW', confidence };
  }
  const decision = String(result?.decision || '').toUpperCase();
  if (decision === 'FAIL' || decision === 'VIOLATION' || decision === 'TRUE') {
    return { status: 'FAIL', confidence };
  }
  return { status: 'PASS', confidence };
}

/**
 * Execute ZOMA audit in dry-run (default) or live execute mode.
 * @param {string[]} argv
 * @param {{ fetchImpl?: typeof fetch, env?: Record<string, string | undefined>, log?: (msg: string) => void }} [opts]
 * @returns {Promise<{ mode: string, count: number, totalBytes: number, results?: Array<object> }>}
 */
export async function runAudit(argv, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const env = opts.env || process.env;
  const log = opts.log || ((msg) => console.log(msg));

  let execute = false;
  let targetFile = '';

  for (const arg of argv) {
    if (arg === '--execute') {
      execute = true;
    } else if (arg === '--dry-run') {
      execute = false;
    } else if (!arg.startsWith('-')) {
      targetFile = arg;
    }
  }

  if (!targetFile) {
    throw new Error('Usage: node scripts/zoma-audit.mjs [--dry-run|--execute] <markdown-file>');
  }

  const resolvedPath = path.resolve(targetFile);
  const content = fs.readFileSync(resolvedPath, 'utf8');
  const items = buildZomaPayloads(resolvedPath, content);
  const totalBytes = items.reduce((acc, item) => acc + item.bytes, 0);

  if (!execute) {
    log(`[DRY-RUN] File: ${resolvedPath}`);
    log(`[DRY-RUN] Model: ${ZOMA_MODEL} | Sections: ${items.length} | Total Payload Bytes: ${totalBytes}`);
    return { mode: 'dry-run', count: items.length, totalBytes };
  }

  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is unset. Inject via op run before running --execute.');
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${ZOMA_MODEL}:generateContent`;
  const results = [];

  for (const item of items) {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(item.payload)
    });

    if (!res.ok) {
      throw new Error(`ZOMA API error (${res.status}) on section "${item.heading}"`);
    }

    const data = await res.json();
    const classified = classifyZomaResult(data);
    results.push({ heading: item.heading, ...classified });
    log(`[${classified.status}] (${classified.confidence.toFixed(2)}) ${item.heading}`);
  }

  return { mode: 'execute', count: items.length, totalBytes, results };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  runAudit(process.argv.slice(2)).catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
