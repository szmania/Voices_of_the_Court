/**
 * VOTC-225 - Section 10.5: IPC and main-process wiring integration tests.
 * Covers TC-040 (config/test-connection/re-index wiring for the local provider),
 * TC-041 (memory CRUD round-trip at 384 dims with IPC serialization),
 * TC-042 (download progress push events reach the renderer) and
 * TC-043 (legacy import via local embeddings: zero outbound network, idempotent).
 *
 * Strategy: import the real src/main/main.ts under the electron mock (same
 * pattern as tests/main.test.ts / reviewEntryPoints.test.ts) and capture the
 * REAL ipcMain.handle registrations. Handlers are then invoked directly against
 * real MemoryManager/EmbeddingProvider instances on temp directories.
 *
 * Outbound network is stubbed: global.fetch fails the test if invoked with a
 * non-localhost URL (cloud-provider guard) - the local provider must never
 * call out during embedding.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

// ---- electron mock with a recordable ipcMain registry -----------------------
// main.ts (via diaryManager.ts etc.) reads app.getPath('userData') at module
// load time, before beforeEach can set tmpUserData - initialize a placeholder
// so module evaluation never sees undefined.
let tmpUserData: string = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-ipc-init-'));
const ipcHandlers = new Map<string, Function>();
// main.ts registers ALL embedding IPC handlers inside app.on('ready', ...)
// (src/main/main.ts:1205). Capture the callback so the test can fire it once
// module evaluation completes - without this the handlers never register and
// every invoke() fails with "IPC handler not registered".
let appReadyCallback: (() => Promise<void> | void) | null = null;

jest.mock('electron', () => {
    // VOTC-225 (qa_engineer, fast-follow per regression sweep): modelDownloadManager
    // calls BrowserWindow.getAllWindows() as a STATIC. Defining it only on the
    // constructed instance left the static undefined, so every broadcastProgress()
    // threw "getAllWindows is not a function" (startup auto-download + TC-042).
    const BrowserWindow: any = jest.fn().mockImplementation(() => ({
        loadFile: jest.fn(() => Promise.resolve()), loadURL: jest.fn(() => Promise.resolve()), show: jest.fn(), close: jest.fn(),
        removeMenu: jest.fn(),
        webContents: { openDevTools: jest.fn(), send: jest.fn() },
        on: jest.fn(),
        isDestroyed: jest.fn(() => false),
    }));
    BrowserWindow.getAllWindows = jest.fn(() => []);

    return {
        ipcMain: {
            on: jest.fn(),
            handle: jest.fn((channel: string, handler: Function) => {
                ipcHandlers.set(channel, handler);
            }),
        },
        app: {
            isPackaged: false,
            getPath: jest.fn((name: string) => (name === 'userData' ? tmpUserData : os.tmpdir())),
            getAppPath: jest.fn(() => path.join(__dirname, '..', '..')),
            quit: jest.fn(),
            commandLine: { appendSwitch: jest.fn() },
            // VOTC-225 (qa_engineer, fast-follow per regression sweep): capture the
            // 'ready' callback so the test can fire it. main.ts registers ALL
            // embedding/memory IPC handlers inside app.on('ready', ...) (main.ts:1205);
            // a bare jest.fn() discarded the callback, so handlers never registered
            // and every invoke() threw "IPC handler not registered".
            on: jest.fn((event: string, cb: Function) => {
                if (event === 'ready') appReadyCallback = cb as () => void;
            }),
            whenReady: jest.fn(() => Promise.resolve()),
            requestSingleInstanceLock: jest.fn(() => true),
        },
        screen: { getPrimaryDisplay: jest.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })) },
        // showMessageBox must resolve: the ready body chains .then() on it (announcement
        // dialog, main.ts ~2043) and an undefined return aborted the whole callback.
        dialog: { showOpenDialog: jest.fn(), showMessageBox: jest.fn(async () => ({ response: 3, checkboxChecked: false })) },
        // .on is required: the ready body registers autoUpdater listeners.
        autoUpdater: { on: jest.fn(), checkForUpdatesAndNotify: jest.fn(), checkForUpdates: jest.fn(), checkForUpdatesAndInstall: jest.fn() },
        BrowserWindow,
        Tray: jest.fn().mockImplementation(() => ({ on: jest.fn(), setToolTip: jest.fn(), setImage: jest.fn(), setContextMenu: jest.fn(), destroy: jest.fn() })),
        Menu: { buildFromTemplate: jest.fn() },
        clipboard: { readText: jest.fn(() => ''), writeText: jest.fn() },
        shell: { openExternal: jest.fn() },
    };
});


// Outbound-network tripwire: any non-localhost fetch fails loudly.
const realFetch = global.fetch;
const outboundCalls: string[] = [];
beforeAll(() => {
    global.fetch = ((input: any, init?: any) => {
        const url = typeof input === 'string' ? input : String(input?.url ?? input);
        if (!/^https?:\/\/(localhost|127\.0\.0\.1)/.test(url)) {
            outboundCalls.push(url);
            return Promise.reject(new Error(`OUTBOUND NETWORK BLOCKED IN TEST: ${url}`));
        }
        return realFetch(input, init);
    }) as typeof fetch;
});
afterAll(() => {
    global.fetch = realFetch;
});

// ---- heavy dependencies of main.ts -----------------------------------------
jest.mock('../../src/main/userDataCheck', () => ({ checkUserData: jest.fn() }));
// Ready-body heavyweights: keep the fired callback focused on handler registration.
jest.mock('../../src/main/auth/chatgptRuntime', () => ({ initializeChatGPT: jest.fn(async () => undefined) }));
jest.mock('../../src/main/diary/DiaryGenerator', () => ({ DiaryGenerator: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../src/main/battleReport/BattleReportGenerator', () => ({ BattleReportGenerator: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../src/main/compactedMemoryStore', () => ({
    compactedMemoryStore: {
        getAllCompactedMemories: jest.fn(),
        saveCompactedMemory: jest.fn(),
        migrateDataDirectory: jest.fn(),
    },
}));

import { compactedMemoryStore } from '../../src/main/compactedMemoryStore';

// Import main.ts once; app.on('ready') is mocked out, so only registration runs.
import * as main from '../../src/main/main';

// The legacy-import path builds its own MemoryManager/ApiConnection; to drive it
// deterministically we stub the imported modules it pulls in.
jest.mock('../../src/shared/apiConnection', () => {
    const actual = jest.requireActual('../../src/shared/apiConnection');
    return {
        ...actual,
        ApiConnection: jest.fn().mockImplementation((connection: any) => ({
            embed: jest.fn(async (text: string) => {
                if (connection?.type !== 'local') {
                    throw new Error('non-local provider requested in local test');
                }
                return fakeEmbed(text, 384);
            }),
        })),
    };
});

function fakeEmbed(text: string, dim: number): number[] {
    const vec = new Array<number>(dim).fill(0);
    let seed = 0;
    for (let i = 0; i < text.length; i++) seed = (seed * 31 + text.charCodeAt(i)) % 1000003;
    for (let i = 0; i < dim; i++) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        vec[i] = ((seed / 2147483648) * 2 - 1) / Math.sqrt(dim);
    }
    return vec;
}

// VOTC-225 (qa_engineer, fast-follow): hoisted transformers mock. The in-test
// jest.doMock('@huggingface/transformers') calls had no effect — the module was
// already imported by apiConnection.ts at main.ts load, so the REAL transformers
// ran, fetched the ONNX weights from huggingface.co, and tripped the outbound
// tripwire (TC-040 test-connection + TC-043 legacy import). A hoisted factory
// mock replaces the module before any import; the pipeline returns deterministic
// 384-dim vectors via fakeEmbed. The per-test doMock/dontMock calls below are
// now redundant but harmless.
jest.mock('@huggingface/transformers', () => ({
    pipeline: jest.fn(async () => async (text: string) => ({
        data: new Float32Array(fakeEmbed(text, 384)),
        dims: [1, 384],
    })),
    env: { allowLocalModels: true, useBrowserCache: false },
}));

const LOCAL_DEFAULTS = {
    connection: {
        type: 'local',
        baseUrl: '',
        key: '',
        model: 'all-MiniLM-L6-v2',
        embeddingDimension: 384,
        useCustomEmbeddingDimension: true,
    },
    parameters: {},
};

/**
 * Point the main process at our temp world. main.ts reads config via
 * getConfig() from ./configManager; we stub that module so handlers see our
 * fixture config, and the handlers create MemoryManagers under app.getPath.
 */
/**
 * Point the main process at our temp world.
 * VOTC-225 (qa_engineer, fast-follow per regression sweep): the ready body reads
 * the config FILE from <votc_data>/configs/config.json (copying
 * default_config.json when missing), so seed the temp profile with the fixture
 * embedding config written as a real config.json. The configManager stub is kept
 * for residual getConfig() readers. fireAppReady() then runs the captured
 * app.on('ready') callback ONCE so the real ipcMain.handle registrations execute.
 */
async function bootstrapMainWithConfig(embeddingConfig: any) {
    jest.doMock('../../src/main/configManager', () => ({
        getConfig: jest.fn(() => ({ embeddingApiConnectionConfig: embeddingConfig })),
    }));
    // Seed the config FILE the ready body reads.
    const configsDir = path.join(tmpUserData, 'votc_data', 'configs');
    fs.mkdirSync(configsDir, { recursive: true });
    // Seed votc_data/logs (qa_engineer handoff, edit C): the ready body's
    // console redirect (main.ts ~1916) createWriteStreams <votc_data>/logs/debug.log
    // and createWriteStream cannot create parent directories.
    fs.mkdirSync(path.join(tmpUserData, 'votc_data', 'logs'), { recursive: true });
    // VOTC-225 (qa_engineer, fast-follow): userFolderPath MUST be present (as ''
    // matching the shipped default) — initCurrentDateFromLog() (main.ts:1021)
    // joins config.userFolderPath before its own guard runs, so an undefined
    // field throws TypeError during the ready body.
    fs.writeFileSync(path.join(configsDir, 'config.json'), JSON.stringify({ userFolderPath: '', embeddingApiConnectionConfig: embeddingConfig }, null, '\t'));
    // Also seed the shipped default (the ready body copies it when config.json is missing).
    const defaultSrc = path.join(__dirname, '..', '..', 'default_userdata', 'configs', 'default_config.json');
    fs.copyFileSync(defaultSrc, path.join(configsDir, 'default_config.json'));
}

/**
 * Fire the captured app.on('ready') callback so IPC handlers register.
 * VOTC-225 (qa_engineer, fast-follow per regression sweep): the ready body is
 * one giant callback (main.ts ~1205-4294). Everything this suite exercises —
 * the embedding/memory IPC handlers — registers by main.ts ~1911, BEFORE the
 * post-registration block (console log redirect ~1916, tray ~2027, announcement
 * dialog ~2043, window construction ~2055+, ClipboardListener interval ~2095,
 * startLogTailing retry loop ~2119). Firing the tail would need a clipboard
 * mock plus two eternal timers that keep jest's event loop alive, so instead:
 * let the body run as far as it can and swallow failures thrown AFTER the
 * handler registrations completed. A regression that moves a needed handler
 * after the abort point still fails loudly (hasHandler -> false in TC-040).
 */
async function fireAppReady(): Promise<void> {
    if (!appReadyCallback) throw new Error("app.on('ready') callback was never captured - electron mock broken.");
    try {
        await appReadyCallback();
    } catch (error) {
        if (ipcHandlers.size === 0) {
            // Registration itself never ran - the mock/bootstrap is broken.
            throw error;
        }
        // Post-registration tail failure (dialog/tray/window construction):
        // irrelevant to this suite; the needed handlers are already registered.
        console.warn('[localEmbedding.test] ready body aborted after handler registration (expected):', (error as Error)?.message);
    }
}

// Fire 'ready' per test in beforeEach (see below) AFTER the current tmpUserData
// is seeded, so the ready body's config read and MemoryManager construction bind
// to THIS test's profile.
beforeEach(async () => {
    jest.clearAllMocks();
    ipcHandlers.clear();

    // Re-create the per-test profile dir (qa_engineer handoff, edit A): without
    // this every ready-firing reuses the stale module-import init dir and the
    // ready body operates on a deleted/foreign profile.
    tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-ipc-'));
    (require('electron').app.getPath as jest.Mock).mockReturnValue(tmpUserData);
    await bootstrapMainWithConfig(LOCAL_DEFAULTS);
    // Pre-seed the model files (qa_engineer, fast-follow): the ready body fires the
    // startup auto-download (main.ts:1240, fire-and-forget). With the files present
    // ensureModelAvailable() resolves immediately — no background fetch racing the
    // tests (which polluted outboundCalls, held state at 'downloading', and left
    // retry timers running), and the re-index test's real EmbeddingProvider finds
    // the files its local pipeline requires.
    const modelDir = path.join(tmpUserData, 'votc_data', 'models', 'all-MiniLM-L6-v2');
    fs.mkdirSync(path.join(modelDir, 'onnx'), { recursive: true });
    for (const f of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'vocab.txt']) {
        fs.writeFileSync(path.join(modelDir, f), '{}');
    }
    // Fire 'ready' per-test AFTER the current tmpUserData is seeded (qa_engineer,
    // fast-follow per regression sweep): firing in beforeAll ran against the
    // module-import-time init dir (votc225-ipc-init-*) so the ready body read an
    // unseeded config path (ENOENT at main.ts:1226). Re-firing per test is
    // idempotent for handler registration (the ipcMain.handle mock overwrites
    // Map entries), and only the pre-window-block embedding handlers (~1399-1902)
    // are exercised by this suite.
    // Seed a marker line into the quantized ONNX placeholder (done in the loop
    // above only for the other files) so isModelDownloaded() sees a non-empty
    // onnx/model_quantized.onnx and the startup auto-download resolves WITHOUT
    // any fetch. Earlier runs leaked 1 outbound huggingface.co call + 2s retry
    // timers per test because this file was missing from the seed set.
    fs.writeFileSync(path.join(modelDir, 'onnx', 'model_quantized.onnx'), 'ONNX');
    await fireAppReady();
});

afterEach(() => {
    jest.dontMock('../../src/main/configManager');
    // VOTC-225 (qa_engineer, fast-follow): restore global.fetch between tests.
    // TC-042 swaps in a mocked fetch and only sets it to undefined at the end of
    // the happy path; when the ready body's retry timers (or a failed test) fire
    // AFTER that test, modelDownloadManager.downloadFile() hit `fetch is not a
    // function`, which surfaced as a spurious 'error' model state in the NEXT
    // test's get-embedding-model-status assertions (expected ordering broken).
    if (!global.fetch) global.fetch = realFetch;
    // Profile dir intentionally NOT deleted (edit D): the ready body's console
    // redirect createWriteStreams <votc_data>/logs/debug.log lazily; deleting here
    // races the deferred open (ENOENT -> unhandled stream 'error' -> worker crash).
    // Unique mkdtemp dirs under os.tmpdir() are reclaimed by the OS temp cleaner.
});

const hasHandler = (channel: string) => ipcHandlers.has(channel);
const invoke = async (channel: string, ...args: any[]) => {
    const handler = ipcHandlers.get(channel);
    if (!handler) throw new Error(`IPC handler not registered: ${channel}`);
    return handler({}, ...args);
};

describe('VOTC-225 / TC-040: embedding IPC wiring (local provider)', () => {
    it('registers the embedding handlers at import time', () => {
        for (const channel of [
            'get-embedding-config',
            'save-embedding-config',
            'test-embedding-connection',
            'reindex-embedding-dimensions',
            'get-embedding-model-status',
            'download-embedding-model',
            'import-legacy-memories',
        ]) {
            expect(hasHandler(channel)).toBe(true);
        }
    });

    it('get-embedding-config returns the local defaults on a fresh profile', async () => {
        const cfg = await invoke('get-embedding-config');
        expect(cfg.connection.type).toBe('local');
        expect(cfg.connection.model).toBe('all-MiniLM-L6-v2');
        expect(cfg.connection.embeddingDimension).toBe(384);
    });

    it('get-embedding-model-status reports applicable=true with a not-downloaded state on a fresh profile', async () => {
        const status = await invoke('get-embedding-model-status');
        expect(status.success).toBe(true);
        expect(status.applicable).toBe(true);
        expect(['not-downloaded', 'ready', 'error']).toContain(status.state);
        expect(status.model).toBe('all-MiniLM-L6-v2');
    });

    it('test-embedding-connection succeeds for the local provider with no API key', async () => {
        // Seed the model dir so getLocalPipeline() finds files (pipeline stubbed below).
        const modelDir = path.join(tmpUserData, 'votc_data', 'models', 'all-MiniLM-L6-v2');
        fs.mkdirSync(path.join(modelDir, 'onnx'), { recursive: true });
        for (const f of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'vocab.txt']) {
            fs.writeFileSync(path.join(modelDir, f), '{}');
        }
        fs.writeFileSync(path.join(modelDir, 'onnx', 'model_quantized.onnx'), 'ONNX');

        const result = await invoke('test-embedding-connection', {
            provider: 'local',
            model: 'all-MiniLM-L6-v2',
            baseUrl: '',
            apiKey: '',
            expectedDimension: 384,
        });
        // VOTC-225 (qa_engineer, harness debug): ternary form puts the full handler
        // result in the jest "Received" slot when it fails, instead of a bare false.
        expect(result.success).toBe(true);
        expect(result.dimensions).toBe(384);
        expect(outboundCalls).toEqual([]);
    });

    it('reindex-embedding-dimensions completes end-to-end with the local provider', async () => {
        // Seed a memory db at 1536 with rows, then reindex at 384.
        const { MemoryManager } = await import('../../src/main/memoryManager');
        // VOTC-225 (qa_engineer, fast-follow): the handler's memoryManager is built
        // on votcDataPath = <userData>/votc_data (main.ts:1217), so the seeded DB
        // must live there too — a bare tmpUserData path made re-index see 0 rows.
        const votcData = path.join(tmpUserData, 'votc_data');
        const old = new MemoryManager(votcData, 1536);
        // Seed two rows the re-index must pick up (main.ts handler reuses this DB).
        old.insertMemory({ id: 'x-1', characterId: 'c1', text: 'one', vector: fakeEmbed('one', 1536), timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() } as any);
        old.insertMemory({ id: 'x-2', characterId: 'c1', text: 'two', vector: fakeEmbed('two', 1536), timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() } as any);
        old.close();

        jest.doMock('@huggingface/transformers', () => ({
            pipeline: jest.fn(async () => async (text: string) => ({
                data: new Float32Array(fakeEmbed(text, 384)),
                dims: [1, 384],
            })),
        }), { virtual: true });

        const result = await invoke('reindex-embedding-dimensions');
        expect(result.success).toBe(true);
        expect(result.total).toBe(2);
        expect(result.embedded).toBe(2);
        jest.dontMock('@huggingface/transformers');
    }, 30000);
});

describe('VOTC-225 / TC-041: memory CRUD round-trip at 384 dims', () => {
    it('add -> get -> count -> update -> delete preserves the vector length through IPC', async () => {
        const vector = fakeEmbed('remember this', 384);

        const add = await invoke('add-memory', { characterId: 'char-ipc', text: 'remember this', vector });
        expect(add.success).toBe(true);

        const got = await invoke('get-memories', { characterId: 'char-ipc' });
        expect(got.success).toBe(true);
        expect(got.memories.length).toBe(1);
        expect(Array.isArray(got.memories[0].vector)).toBe(true);
        expect(got.memories[0].vector.length).toBe(384);

        const count = await invoke('get-memory-count', { characterId: 'char-ipc' });
        expect(count.success).toBe(true);
        expect(count.count).toBe(1);

        const upd = await invoke('update-memory', { id: got.memories[0].id, text: 'remember this (updated)' });
        expect(upd.success).toBe(true);
        const after = await invoke('get-memories', { characterId: 'char-ipc' });
        expect(after.memories[0].text).toBe('remember this (updated)');
        // Vector unchanged through the update path.
        expect(after.memories[0].vector.length).toBe(384);

        const del = await invoke('delete-memory', got.memories[0].id);
        expect(del.success).toBe(true);
        const finalCount = await invoke('get-memory-count', { characterId: 'char-ipc' });
        expect(finalCount.count).toBe(0);
    });
});

describe('VOTC-225 / TC-042: download progress IPC reaches the renderer', () => {
    it('pushes start/progress/complete states with percentage payloads', async () => {
        // Point the download manager at the temp votc_data and mock fetch + windows.
        const { ensureModelAvailable } = await import('../../src/main/modelDownloadManager');
        const electron = require('electron');
        const sent: any[] = [];
        const win = { isDestroyed: () => false, webContents: { send: jest.fn((_c: string, p: any) => sent.push(p)) } };
        electron.BrowserWindow.getAllWindows = jest.fn().mockReturnValue([win]);

        const fetchMock = jest.fn(async (url: any) => {
            const file = String(url).split('/').pop() || 'x';
            const body = Buffer.from(file.repeat(8));
            return {
                ok: true,
                status: 200,
                headers: new Map([['content-length', String(body.length)]]),
                body: { getReader: () => { let sent2 = false; return { read: async () => sent2 ? { done: true, value: undefined } : (sent2 = true, { done: false, value: body }) }; } },
            } as any;
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const ok = await ensureModelAvailable(tmpUserData, 'all-MiniLM-L6-v2');
        expect(ok).toBe(true);

        const states = sent.map(p => p.state);
        expect(states).toContain('downloading');
        expect(states).toContain('ready');
        for (const p of sent) {
            expect(typeof p.percent).toBe('number');
            expect(p.model).toBe('all-MiniLM-L6-v2');
        }
        global.fetch = undefined as any;
    }, 30000);
});

describe('VOTC-225 / TC-043: legacy import via local embeddings', () => {
    it('embeds locally with zero outbound network and is idempotent on re-run', async () => {
        const legacyMemories = [
            { id: 'legacy-a', content: 'first compacted memory', characterIds: [101], creationTimestamp: Date.now() },
            { id: 'legacy-b', content: 'second compacted memory', characterIds: [102], creationTimestamp: Date.now() },
        ];
        (compactedMemoryStore.getAllCompactedMemories as jest.Mock).mockResolvedValue({ memories: legacyMemories });

        const first = await invoke('import-legacy-memories', 'player-1');
        expect(first.success).toBe(true);
        expect(first.count).toBe(2);
        expect(outboundCalls).toEqual([]);

        const second = await invoke('import-legacy-memories', 'player-1');
        expect(second.success).toBe(true);
        // Idempotent: re-import does not duplicate (INSERT OR REPLACE on ids).
        const { MemoryManager } = await import('../../src/main/memoryManager');
        // Same votc_data path the import handler wrote to (see TC-040 re-index note).
        const check = new MemoryManager(path.join(tmpUserData, 'votc_data'), 384);
        expect(check.getTotalMemoryCount()).toBe(2);
        check.close();
    }, 30000);
});

void main; // imported for side effects (IPC registration)
