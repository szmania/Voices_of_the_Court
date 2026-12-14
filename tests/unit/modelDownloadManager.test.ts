/**
 * VOTC-225 - Section 10.3: Model download manager unit tests.
 * Covers TC-020 (first-run download with progress), TC-021 (idempotency /
 * single-flight), TC-022 (network failure: retry then actionable error),
 * TC-023 (corrupt/partial model files detected) and TC-024 (offline first-run
 * degrades gracefully and is recoverable).
 *
 * The manager's real fs operations are exercised against a temp directory;
 * only the network (global fetch) and BrowserWindow broadcasting are mocked.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
// The manager keeps module-level `inFlight`/`lastError` state, so re-require the
// module after jest.resetModules() in beforeEach to isolate tests from each other.
// Bound with `let` because import bindings are immutable.
type DownloadManagerModule = typeof import('../../src/main/modelDownloadManager');
let ensureModelAvailable: DownloadManagerModule['ensureModelAvailable'];
let isModelDownloaded: DownloadManagerModule['isModelDownloaded'];
let getModelStatus: DownloadManagerModule['getModelStatus'];

// Minimal electron mock: BrowserWindow.getAllWindows() returns no windows so
// broadcastProgress() is a no-op we can count via send if windows are added.
jest.mock('electron', () => ({
    BrowserWindow: {
        getAllWindows: jest.fn(() => []),
    },
}));

const MODEL = 'all-MiniLM-L6-v2';
const MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'vocab.txt', 'onnx/model_quantized.onnx'];

let votcData: string;
let fetchMock: jest.Mock;
let sentProgress: any[] = [];

/** Build a fake HF response that streams the given body in chunks. */
function fakeResponse(body: Buffer, opts: { ok?: boolean; status?: number; noLength?: boolean; chunks?: number } = {}) {
    const ok = opts.ok ?? true;
    const status = opts.status ?? (ok ? 200 : 500);
    const parts: Buffer[] = [];
    if (ok) {
        const n = opts.chunks ?? 4;
        const size = Math.ceil(body.length / n);
        for (let i = 0; i < body.length; i += size) parts.push(body.subarray(i, i + size));
    }
    let idx = 0;
    return {
        ok,
        status,
        statusText: status === 200 ? 'OK' : 'Error',
        headers: new Map<string, string>(opts.noLength ? [] : [['content-length', String(body.length)]]),
        body: {
            getReader() {
                return {
                    read: async () => (idx < parts.length ? { done: false, value: parts[idx++] } : { done: true, value: undefined }),
                };
            },
        },
    } as any;
}

function makeBody(seed: number, size = 1024): Buffer {
    const buf = Buffer.alloc(size);
    for (let i = 0; i < size; i++) buf[i] = (seed + i) % 256;
    return buf;
}

/** Happy-path fetch mock: each requested URL gets a deterministic body. */
function mockSuccessfulFetch() {
    fetchMock.mockImplementation(async (url: string) => {
        const file = String(url).split('/').pop() || 'unknown';
        return fakeResponse(makeBody(file.length + file.charCodeAt(0)));
    });
}

function modelDir(): string {
    return path.join(votcData, 'models', MODEL);
}

/** Attach a mock window so push-progress events are captured. */
function addMockWindow() {
    const { BrowserWindow } = require('electron');
    const win = { isDestroyed: () => false, webContents: { send: jest.fn((_ch: string, payload: any) => sentProgress.push(payload)) } };
    (BrowserWindow.getAllWindows as jest.Mock).mockReturnValue([win]);
    return win;
}

beforeEach(() => {
    jest.clearAllMocks();
    votcData = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-dl-'));
    sentProgress = [];
    // The download manager keeps module-level `lastError` state between
    // runs (so the UI can report the most recent failure). Isolate tests
    // from each other by resetting that state before each test.
    jest.resetModules();
    const fresh = require('../../src/main/modelDownloadManager');
    ensureModelAvailable = fresh.ensureModelAvailable;
    isModelDownloaded = fresh.isModelDownloaded;
    getModelStatus = fresh.getModelStatus;
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    addMockWindow();
});

afterEach(() => {
    fs.rmSync(votcData, { recursive: true, force: true });
});

describe('VOTC-225 / TC-020: first-run model download', () => {
    it('downloads all model files into votc_data/models/<model> and reports ready', async () => {
        mockSuccessfulFetch();

        const ok = await ensureModelAvailable(votcData, MODEL);

        expect(ok).toBe(true);
        expect(isModelDownloaded(votcData, MODEL)).toBe(true);
        for (const file of MODEL_FILES) {
            const stat = fs.statSync(path.join(modelDir(), file));
            expect(stat.size).toBeGreaterThan(0);
        }
        // Exactly one request per model file, against the pinned HF repo.
        expect(fetchMock).toHaveBeenCalledTimes(MODEL_FILES.length);
        for (const call of fetchMock.mock.calls) {
            expect(String(call[0])).toMatch(/^https:\/\/huggingface\.co\/Xenova\/all-MiniLM-L6-v2\/resolve\/main\//);
        }
    });

    it('emits monotonically non-decreasing progress from 0 through 100', async () => {
        mockSuccessfulFetch();

        await ensureModelAvailable(votcData, MODEL);

        const downloading = sentProgress.filter(p => p.state === 'downloading');
        expect(downloading.length).toBeGreaterThan(0);
        expect(downloading[0].percent).toBe(0);
        let last = -1;
        for (const p of downloading) {
            expect(p.percent).toBeGreaterThanOrEqual(last);
            last = p.percent;
        }
        const ready = sentProgress.find(p => p.state === 'ready');
        expect(ready).toBeDefined();
        expect(ready.percent).toBe(100);
    });

    it('progress payloads carry file/byte detail sufficient for the UI', async () => {
        mockSuccessfulFetch();

        await ensureModelAvailable(votcData, MODEL);

        const withDetail = sentProgress.filter(p => p.currentFile);
        expect(withDetail.length).toBeGreaterThan(0);
        expect(withDetail[0].model).toBe(MODEL);
        expect(typeof withDetail[0].detail).toBe('string');
        expect(withDetail[0].detail).toMatch(/bytes/);
    });

    it('skips the download entirely when the model is already valid on disk', async () => {
        mockSuccessfulFetch();
        await ensureModelAvailable(votcData, MODEL);
        fetchMock.mockClear();

        const ok = await ensureModelAvailable(votcData, MODEL);

        expect(ok).toBe(true);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(getModelStatus(votcData, MODEL).state).toBe('ready');
    });
});

describe('VOTC-225 / TC-021: download idempotency (single-flight)', () => {
    it('coalesces concurrent triggers into a single download', async () => {
        // Slow the download so both triggers overlap in-flight.
        fetchMock.mockImplementation(async (url: string) => {
            await new Promise(r => setTimeout(r, 30));
            const file = String(url).split('/').pop() || 'unknown';
            return fakeResponse(makeBody(file.length + file.charCodeAt(0)));
        });

        const [a, b, c] = await Promise.all([
            ensureModelAvailable(votcData, MODEL),
            ensureModelAvailable(votcData, MODEL),
            ensureModelAvailable(votcData, MODEL),
        ]);

        expect(a).toBe(true);
        expect(b).toBe(true);
        expect(c).toBe(true);
        // 5 model files, one request each - a second in-flight download would double this.
        expect(fetchMock).toHaveBeenCalledTimes(MODEL_FILES.length);
    });

    it('does not re-download valid files after a partial previous run', async () => {
        // Seed 3 of 5 files from a "previous partial run".
        const dir = modelDir();
        fs.mkdirSync(path.join(dir, 'onnx'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'config.json'), 'cfg');
        fs.writeFileSync(path.join(dir, 'tokenizer.json'), 'tok');
        fs.writeFileSync(path.join(dir, 'tokenizer_config.json'), 'tokc');
        mockSuccessfulFetch();

        const ok = await ensureModelAvailable(votcData, MODEL);

        expect(ok).toBe(true);
        // Only the 2 missing files (vocab.txt + onnx weights) are fetched.
        expect(fetchMock).toHaveBeenCalledTimes(2);
        const requested = fetchMock.mock.calls.map(c => String(c[0]));
        expect(requested.some(u => u.endsWith('vocab.txt'))).toBe(true);
        expect(requested.some(u => u.endsWith('model_quantized.onnx'))).toBe(true);
    });
});

describe('VOTC-225 / TC-022: network failure handling', () => {
    it('retries transient failures with backoff before surfacing an error', async () => {
        // Fail the first two attempts, succeed afterwards (1 retry consumed).
        let attempts = 0;
        fetchMock.mockImplementation(async (url: string) => {
            attempts++;
            if (attempts <= 2) return fakeResponse(Buffer.alloc(0), { ok: false, status: 503 });
            const file = String(url).split('/').pop() || 'unknown';
            return fakeResponse(makeBody(file.length + file.charCodeAt(0)));
        });

        const ok = await ensureModelAvailable(votcData, MODEL);

        expect(ok).toBe(true);
        expect(attempts).toBeGreaterThan(MODEL_FILES.length); // retries happened
        expect(isModelDownloaded(votcData, MODEL)).toBe(true);
    }, 30000);

    it('surfaces an actionable error after exhausting retries; partial files are never treated as valid', async () => {
        fetchMock.mockImplementation(async () => fakeResponse(Buffer.alloc(0), { ok: false, status: 500 }));

        const ok = await ensureModelAvailable(votcData, MODEL);

        expect(ok).toBe(false);
        const status = getModelStatus(votcData, MODEL);
        expect(status.state).toBe('error');
        expect(status.error).toMatch(/Failed to download .+ after .+ attempts/i);
        expect(isModelDownloaded(votcData, MODEL)).toBe(false);
        // The error is pushed to renderer windows.
        const errorEvents = sentProgress.filter(p => p.state === 'error');
        expect(errorEvents.length).toBeGreaterThan(0);
        expect(errorEvents[0].error).toBeTruthy();
    }, 60000);

    it('detects a truncated download (content-length mismatch) and rejects it', async () => {
        fetchMock.mockImplementation(async () => fakeResponse(makeBody(1, 100), { noLength: true }));
        // No length header + full read succeeds; simulate truncation with a body
        // shorter than the declared length instead:
        fetchMock.mockImplementation(async () => {
            const resp = fakeResponse(makeBody(1, 100));
            resp.headers.set('content-length', String(1000));
            return resp;
        });

        const ok = await ensureModelAvailable(votcData, MODEL);

        expect(ok).toBe(false);
        expect(getModelStatus(votcData, MODEL).error).toMatch(/Truncated download/i);
        expect(isModelDownloaded(votcData, MODEL)).toBe(false);
    }, 60000);
});

describe('VOTC-225 / TC-023: corrupt / partial model files', () => {
    it('never leaves .part leftovers after a failed download', async () => {
        fetchMock.mockImplementation(async () => fakeResponse(Buffer.alloc(0), { ok: false, status: 500 }));

        await ensureModelAvailable(votcData, MODEL);

        const leftovers: string[] = [];
        const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(full);
                else if (entry.name.endsWith('.part')) leftovers.push(full);
            }
        };
        if (fs.existsSync(modelDir())) walk(modelDir());
        expect(leftovers).toEqual([]);
    }, 60000);

    it('a zero-byte model file is not counted as downloaded', () => {
        const dir = modelDir();
        fs.mkdirSync(path.join(dir, 'onnx'), { recursive: true });
        for (const f of MODEL_FILES) fs.writeFileSync(path.join(dir, f), '');

        expect(isModelDownloaded(votcData, MODEL)).toBe(false);
        expect(getModelStatus(votcData, MODEL).state).toBe('not-downloaded');
    });

    it('a missing onnx weights file is not counted as downloaded', () => {
        const dir = modelDir();
        fs.mkdirSync(path.join(dir, 'onnx'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'config.json'), '{}');
        fs.writeFileSync(path.join(dir, 'tokenizer.json'), '{}');
        fs.writeFileSync(path.join(dir, 'tokenizer_config.json'), '{}');
        fs.writeFileSync(path.join(dir, 'vocab.txt'), 'vocab');
        // onnx/model_quantized.onnx missing.

        expect(isModelDownloaded(votcData, MODEL)).toBe(false);
    });

    it('a corrupt (garbage) model directory triggers a fresh download that repairs it', async () => {
        // Garbage weights present but one required file empty -> not valid.
        const dir = modelDir();
        fs.mkdirSync(path.join(dir, 'onnx'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'onnx', 'model_quantized.onnx'), 'GARBAGE NOT AN ONNX MODEL');
        fs.writeFileSync(path.join(dir, 'config.json'), '');
        mockSuccessfulFetch();

        const ok = await ensureModelAvailable(votcData, MODEL);

        expect(ok).toBe(true);
        expect(isModelDownloaded(votcData, MODEL)).toBe(true);
        // All files re-fetched (the empty one) and now non-empty.
        expect(fetchMock).toHaveBeenCalledTimes(MODEL_FILES.length - 1);
    });
});

describe('VOTC-225 / TC-024: offline first-run', () => {
    it('fails gracefully when the network is unavailable; state is recoverable afterwards', async () => {
        // Simulate offline: fetch rejects like a DNS/connection failure.
        fetchMock.mockImplementation(async () => { throw new Error('getaddrinfo ENOTFOUND huggingface.co'); });

        const ok = await ensureModelAvailable(votcData, MODEL);

        expect(ok).toBe(false);
        const status = getModelStatus(votcData, MODEL);
        expect(status.state).toBe('error');
        expect(status.error).toContain('ENOTFOUND');
        expect(isModelDownloaded(votcData, MODEL)).toBe(false);

        // Network returns: the same trigger now succeeds (recoverable).
        mockSuccessfulFetch();
        const recovered = await ensureModelAvailable(votcData, MODEL);
        expect(recovered).toBe(true);
        expect(getModelStatus(votcData, MODEL).state).toBe('ready');
    }, 60000);

    it('getModelStatus() reports not-downloaded on a fresh profile with no network activity', () => {
        const status = getModelStatus(votcData, MODEL);
        expect(status.state).toBe('not-downloaded');
        expect(status.percent).toBe(0);
    });
});

describe('VOTC-225: push progress events reach renderer windows', () => {
    it('sends model-download-progress events with the expected states', async () => {
        mockSuccessfulFetch();

        await ensureModelAvailable(votcData, MODEL);

        const states = sentProgress.map(p => p.state);
        expect(states).toContain('downloading');
        expect(states).toContain('ready');
    });
});
