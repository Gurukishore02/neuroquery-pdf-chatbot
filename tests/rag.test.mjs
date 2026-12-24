import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

// Run all tests against an isolated temp DATA_DIR (never touches ./data/neuroquery.db).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nq-rag-test-'));
process.env.DATA_DIR = tmpDir;
process.env.DATABASE_URL = '';

const {
  chunkPages,
  cosineSimilarity,
  lexicalScore,
  normalizeVector,
  reciprocalRankFusion,
  tokenizeTerms,
  vectorLiteral,
} = await import('../server/rag.ts');

test.after(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // On Windows, node:sqlite holds the DB handle open until process exit.
  }
});

test('chunkPages preserves page numbers, ignores blank pages, and overlaps long pages', () => {
  const longPage = Array.from({ length: 40 }, (_, i) => `Sentence number ${i + 1} explains solar grid storage efficiency.`).join(' ');
  const chunks = chunkPages(['Short intro page.', '', longPage], { chunkSize: 400, overlap: 80 });
  assert.ok(chunks.length >= 4, `expected >=4 chunks, got ${chunks.length}`);
  assert.equal(chunks[0].page, 1);
  assert.equal(chunks[0].chunkIndex, 0);
  assert.ok(chunks.every((c) => c.page !== 2), 'blank page 2 must be skipped');
  assert.ok(chunks.slice(1).every((c) => c.page === 3));
  // Verify overlapping text between consecutive chunks of the long page.
  const tail = chunks[1].content.slice(-30).trim();
  assert.ok(chunks[2].content.includes(tail.split(' ').slice(-2).join(' ')), 'consecutive chunks must overlap');
});

test('tokenizeTerms and lexicalScore preserve Telugu combining marks (matras)', () => {
  const telugu = 'సోలార్ ఎనర్జీ సామర్థ్యం 24.5 GW పెరిగింది';
  const terms = tokenizeTerms(telugu);
  assert.ok(terms.includes('సోలార్'), `missing Telugu word in ${JSON.stringify(terms)}`);
  assert.ok(terms.includes('సామర్థ్యం'), `missing Telugu word in ${JSON.stringify(terms)}`);
  assert.ok(lexicalScore(telugu, ['సామర్థ్యం']) > 0);
  assert.equal(lexicalScore('English only text', ['సామర్థ్యం']), 0);
});

test('cosineSimilarity and normalizeVector compute accurate cosine scores', () => {
  const a = normalizeVector([3, 4, 0]);
  const b = normalizeVector([3, 4, 0]);
  const c = normalizeVector([-4, 3, 0]);
  assert.ok(Math.abs(cosineSimilarity(a, b) - 1) < 1e-6);
  assert.ok(Math.abs(cosineSimilarity(a, c)) < 1e-6);
  assert.equal(cosineSimilarity([], []), 0);
});

test('reciprocalRankFusion boosts items ranked high in both semantic and keyword lists', () => {
  const fused = reciprocalRankFusion([
    ['chk_a', 'chk_b', 'chk_c'],
    ['chk_c', 'chk_a', 'chk_d'],
  ]);
  const ordered = [...fused.entries()].sort((x, y) => y[1] - x[1]).map(([id]) => id);
  assert.equal(ordered[0], 'chk_a');
  assert.ok((fused.get('chk_a') ?? 0) > (fused.get('chk_b') ?? 0));
});

test('vectorLiteral formats valid pgvector syntax with finite numbers', () => {
  const lit = vectorLiteral([0.123456789, Number.NaN, -0.5]);
  assert.equal(lit, '[0.123457,0,-0.5]');
});
