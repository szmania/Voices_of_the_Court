/**
 * VOTC-225 - Section 10.2: Local embedding provider unit tests.
 * Covers TC-010 (384-dim deterministic vectors), TC-011 (sad/bad paths) and
 * TC-012 (testConnection dimension + mismatch reporting).
 *
 * The transformers.js pipeline is stubbed via a jest module mock so the tests
 * are deterministic and offline: the stub returns a fixed 384-dim vector
 * derived from the input text, which is enough to prove the provider's
 * pooling/normalization plumbing and dimension handling.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { EmbeddingProvider } from '../../src/shared/apiConnection';

const MODEL = 'all-MiniLM-L6-v2';
const DIM = 384;

/** Deterministic pseudo-embedding: 384 finite floats derived from the text. */
function fakeEmbedding(text: string): Float32Array {
    const vec = new Float32Array(DIM);
    let seed = 0;
    for (let i = 0; i < text.length; i++) seed = (seed * 31 + text.charCodeAt(i)) % 1000003;
    for (let i = 0; i < DIM; i++) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        vec[i] = (seed / 2147483648) * 2 - 1;
    }
    return vec;
}

let pipelineCalls: string[] = [];
let pipelineOptions: any[] = [];
let pipelineImpl: (text: string, opts: any) => Promise<any> = async (text) => ({
    data: fakeEmbedding(text),
    dims: [1, DIM],
});

jest.mock('@huggingface/transformers', () => ({
    pipeline: jest.fn(async (task: string, modelPath: string, options: any) => {
        pipelineCalls.push(modelPath);
        pipelineOptions.push(options);
        return (text: string, opts: any) => pipelineImpl(text, opts);
    }),
}), { virtual: true });

/** Point app.getPath('userData') at a temp dir so getLocalPipeline() finds our fixture. */
function stubUserData(userData: string) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron');
    (electron.app.getPath as jest.Mock).mockImplementation((name: string) =>
        name === 'userData' ? userData : os.tmpdir()
    );
}

/** Write a minimal (non-empty) model file set so isModelDownloaded-style checks pass. */
function writeModelFiles(userData: string, model = MODEL) {
    const dir = path.join(userData, 'votc_data', 'models', model);
    fs.mkdirSync(path.join(dir, 'onnx'), { recursive: true });
    for (const f of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'vocab.txt']) {
        fs.writeFileSync(path.join(dir, f), '{}');
    }
    fs.writeFileSync(path.join(dir, 'onnx', 'model_quantized.onnx'), 'ONNX');
    return dir;
}

function makeProvider(expectedDimension?: number): EmbeddingProvider {
    return new EmbeddingProvider('local', MODEL, '', '', expectedDimension);
}

describe('VOTC-225 / TC-010: local embedding correctness', () => {
    let userData: string;

    beforeEach(() => {
        jest.clearAllMocks();
        pipelineCalls = [];
        pipelineOptions = [];
        pipelineImpl = async (text) => ({ data: fakeEmbedding(text), dims: [1, DIM] });
        userData = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-embed-'));
        stubUserData(userData);
        writeModelFiles(userData);
    });

    afterEach(() => {
        fs.rmSync(userData, { recursive: true, force: true });
    });

    it('returns a 384-length finite float vector', async () => {
        const result = await makeProvider().generateEmbedding('The king rides to war.');
        expect(result.dimensions).toBe(384);
        expect(result.vector.length).toBe(384);
        expect(result.provider).toBe('local');
        expect(result.model).toBe(MODEL);
        for (const v of result.vector) {
            expect(Number.isFinite(v)).toBe(true);
        }
    });

    it('is deterministic: identical input yields identical output', async () => {
        const provider = makeProvider();
        const a = await provider.generateEmbedding('The king rides to war.');
        const b = await provider.generateEmbedding('The king rides to war.');
        expect(Array.from(a.vector)).toEqual(Array.from(b.vector));
    });

    it('loads the pipeline from votc_data/models/<model> with local_files_only', async () => {
        await makeProvider().generateEmbedding('hello');
        expect(pipelineCalls[0]).toBe(path.join(userData, 'votc_data', 'models', MODEL));
        expect(pipelineOptions[0]).toMatchObject({ local_files_only: true });
    });

    it('caches the pipeline across calls (one load per provider instance)', async () => {
        const provider = makeProvider();
        await provider.generateEmbedding('one');
        await provider.generateEmbedding('two');
        expect(pipelineCalls.length).toBe(1);
    });

    it('embed() returns a plain number[] of length 384', async () => {
        const vector = await makeProvider().embed('The king rides to war.');
        expect(Array.isArray(vector)).toBe(true);
        expect(vector.length).toBe(384);
    });

    it('embeds a 10k-character string successfully', async () => {
        const long = 'a'.repeat(10000);
        const result = await makeProvider().generateEmbedding(long);
        expect(result.dimensions).toBe(384);
    });

    it('embeds CJK / unicode text successfully', async () => {
        const result = await makeProvider().generateEmbedding('\u56fd\u738b\u9a91\u9a6c\u53bb\u6253\u4ed7 \u00e9\u00e8\u00ea \u4f60\u597d');
        expect(result.dimensions).toBe(384);
        expect(Number.isFinite(result.vector[0])).toBe(true);
    });
});

describe('VOTC-225 / TC-011: local provider sad/bad paths', () => {
    let userData: string;

    beforeEach(() => {
        jest.clearAllMocks();
        pipelineCalls = [];
        pipelineOptions = [];
        pipelineImpl = async (text) => ({ data: fakeEmbedding(text), dims: [1, DIM] });
        userData = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-embed-sad-'));
        stubUserData(userData);
    });

    afterEach(() => {
        fs.rmSync(userData, { recursive: true, force: true });
    });

    it('rejects empty text with a clear validation error', async () => {
        await expect(makeProvider().generateEmbedding('')).rejects.toThrow(/empty text/i);
    });

    it('rejects whitespace-only text with a clear validation error', async () => {
        await expect(makeProvider().generateEmbedding('   \n\t ')).rejects.toThrow(/empty text/i);
    });

    it('produces an actionable error when model files are missing (no unhandled crash)', async () => {
        // No model files written: getLocalPipeline() must throw an actionable error.
        await expect(makeProvider().generateEmbedding('hello')).rejects.toThrow(/not downloaded yet/i);
    });

    it('the missing-model error names the expected model path and the remedy', async () => {
        const expectedPath = path.join(userData, 'votc_data', 'models', MODEL);
        await expect(makeProvider().generateEmbedding('hello')).rejects.toThrow(
            new RegExp(expectedPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        );
    });

    it('a corrupt/incomplete model at inference time still rejects (no unhandled crash)', async () => {
        writeModelFiles(userData);
        // Simulate transformers.js failing on malformed weights.
        pipelineImpl = async () => { throw new Error('invalid onnx graph'); };
        // VOTC-225: inference-time failures are wrapped with the same
        // actionable 'corrupt or incomplete' message as load-time failures
        // (generateLocalEmbedding resets the cached pipeline and rethrows).
        await expect(makeProvider().generateEmbedding('hello')).rejects.toThrow(/corrupt or incomplete/i);
        await expect(makeProvider().generateEmbedding('hello')).rejects.toThrow(/Failed to run local embedding model/i);
    });

    it('a corrupt model at pipeline LOAD time surfaces the actionable re-download message', async () => {
        writeModelFiles(userData);
        // The load itself (require + pipeline construction) fails -> wrapped error.
        const transformers = require('@huggingface/transformers');
        (transformers.pipeline as jest.Mock).mockImplementationOnce(async () => {
            throw new Error('invalid onnx graph');
        });
        await expect(makeProvider().generateEmbedding('hello')).rejects.toThrow(/corrupt or incomplete/i);
    });

    it('does not cache a failed pipeline (a later retry can succeed)', async () => {
        writeModelFiles(userData);
        pipelineImpl = async () => { throw new Error('temporary load failure'); };
        await expect(makeProvider().generateEmbedding('hello')).rejects.toThrow();
        pipelineImpl = async (text) => ({ data: fakeEmbedding(text), dims: [1, DIM] });
        const result = await makeProvider().generateEmbedding('hello');
        expect(result.dimensions).toBe(384);
    });
});

describe('VOTC-225 / TC-012: testConnection dimension + mismatch reporting', () => {
    let userData: string;

    beforeEach(() => {
        jest.clearAllMocks();
        pipelineCalls = [];
        pipelineOptions = [];
        pipelineImpl = async (text) => ({ data: fakeEmbedding(text), dims: [1, DIM] });
        userData = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-embed-test-'));
        stubUserData(userData);
        writeModelFiles(userData);
    });

    afterEach(() => {
        fs.rmSync(userData, { recursive: true, force: true });
    });

    it('reports success with dimensions=384 when the configured dimension matches', async () => {
        const result = await makeProvider(384).testConnection();
        expect(result.success).toBe(true);
        expect(result.dimensions).toBe(384);
        expect(result.provider).toBe('local');
        expect(result.model).toBe(MODEL);
        expect(result.mismatch).toBeUndefined();
    });

    it('flags a mismatch with requested-vs-returned dimensions when configured differently', async () => {
        const result = await makeProvider(1536).testConnection();
        expect(result.success).toBe(false);
        expect(result.mismatch).toBe(true);
        expect(result.dimensions).toBe(384);
        expect(result.expectedDimension).toBe(1536);
        expect(result.message).toContain('1536');
        expect(result.message).toContain('384');
    });

    it('reports failure with the actionable message when the model is missing', async () => {
        fs.rmSync(path.join(userData, 'votc_data'), { recursive: true, force: true });
        const result = await makeProvider(384).testConnection();
        expect(result.success).toBe(false);
        expect(result.message).toMatch(/not downloaded yet/i);
        expect(result.provider).toBe('local');
    });
});
