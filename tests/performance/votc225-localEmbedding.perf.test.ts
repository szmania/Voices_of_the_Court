/**
 * VOTC-225 TC-070: Local embedding performance.
 *
 * Budget (senior_qa_engineer): median single-embed < 1s (ideally < 200ms on
 * reference hardware); a 100-memory legacy batch import completes without
 * timeout. Results are recorded in the test notes by qa_tester.
 *
 * Runs REAL transformers.js ONNX inference (q8 quantized weights) against the
 * model the app downloads to <userData>/votc_data/models/all-MiniLM-L6-v2.
 * The electron mock's app.getPath('userData') is pointed at the repo root,
 * where qa_tester staged the model files (votc_data/models/all-MiniLM-L6-v2).
 * Skips with an explicit reason if the model is absent.
 *
 * @jest-environment node
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EmbeddingProvider } from '../../src/shared/apiConnection';

// Repo root: <rootDir>/tests/performance -> up 2. The electron mock (jest
// moduleNameMapper) resolves 'electron' to __mocks__/electron.js whose
// app.getPath is a jest.fn we re-point at the repo root below.
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MODEL = 'all-MiniLM-L6-v2';
const MODEL_DIR = path.join(REPO_ROOT, 'votc_data', 'models', MODEL);

const modelPresent = fs.existsSync(path.join(MODEL_DIR, 'onnx', 'model_quantized.onnx'));
const maybeModel = (modelPresent ? it : it.skip) as typeof it;

function percentile(sorted: number[], p: number): number {
    if (sorted.length === 0) return NaN;
    const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[Math.max(0, idx)];
}

beforeAll(() => {
    if (!modelPresent) {
        console.warn(`[TC-070] SKIP reason: model files not found at ${MODEL_DIR}. Trigger the download via the Memories tab or qa_tc070_download_model.mjs first.`);
        return;
    }
    // Point getLocalPipeline() at the staged model: userData/votc_data/models/<model>.
    const electron = require('electron');
    (electron.app.getPath as jest.Mock).mockImplementation((name: string) =>
        name === 'userData' ? REPO_ROOT : os.tmpdir()
    );
});

describe('VOTC-225 TC-070: local embedding performance', () => {
    maybeModel('median single-embed latency within budget (< 1s, target < 200ms)', async () => {
        const provider = new EmbeddingProvider('local', MODEL, '', '', 384);
        const samples: number[] = [];
        const N = 50;
        // Warm-up (pipeline load + WASM init) excluded from samples.
        await provider.embed('Warm up the local pipeline.');
        for (let i = 0; i < N; i++) {
            const t0 = performance.now();
            const vec = await provider.embed(`Performance sample ${i}: the court whispers of intrigue.`);
            const dt = performance.now() - t0;
            expect(vec.length).toBe(384);
            samples.push(dt);
        }
        samples.sort((a, b) => a - b);
        const median = percentile(samples, 50);
        const p95 = percentile(samples, 95);
        console.log(`[TC-070] single-embed: median=${median.toFixed(1)}ms p95=${p95.toFixed(1)}ms min=${samples[0].toFixed(1)}ms max=${samples[N - 1].toFixed(1)}ms over ${N} runs`);
        expect(median).toBeLessThan(1000); // hard budget
    }, 300000);

    maybeModel('100-memory legacy batch import completes without timeout', async () => {
        const provider = new EmbeddingProvider('local', MODEL, '', '', 384);
        const t0 = performance.now();
        const vectors: number[][] = [];
        for (let i = 0; i < 100; i++) {
            vectors.push(await provider.embed(`Legacy import memory ${i}: record of court events, letters and whispers for batch import performance measurement.`));
        }
        const dt = performance.now() - t0;
        const avg = dt / 100;
        console.log(`[TC-070] 100-memory batch: total=${(dt / 1000).toFixed(2)}s avg=${avg.toFixed(1)}ms/memory`);
        expect(vectors.length).toBe(100);
        vectors.forEach(v => expect(v.length).toBe(384));
        // Batch budget: completes well inside the 300s test timeout.
        expect(dt).toBeLessThan(290000);
    }, 300000);
});
