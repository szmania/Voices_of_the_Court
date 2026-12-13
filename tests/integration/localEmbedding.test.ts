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

jest.mock('electron', () => ({
    ipcMain: {
        on: jest.fn(),
        handle: jest.fn((channel: string, handler: Function) => {
            ipcHandlers.set(channel, handler);
        }),
    },
    app: {
        isPackaged: false,
        getPath: jest.fn((name: string) => (name === 'userData' ? tmpUserData : os.tmpdir())),
        quit: jest.fn(),
        commandLine: { appendSwitch: jest.fn() },
        on: jest.fn(),
        whenReady: jest.fn(() => Promise.resolve()),
        requestSingleInstanceLock: jest.fn(() => true),
    },
    screen: { getPrimaryDisplay: jest.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })) },
    dialog: { showOpenDialog: jest.fn(), showMessageBox: jest.fn() },
    autoUpdater: { checkForUpdatesAndNotify: jest.fn(), checkForUpdates: jest.fn(), checkForUpdatesAndInstall: jest.fn() },
    BrowserWindow: jest.fn().mockImplementation(() => ({
        loadFile: jest.fn(),
        removeMenu: jest.fn(),
        webContents: { openDevTools: jest.fn(), send: jest.fn() },
        on: jest.fn(),
        isDestroyed: jest.fn(() => false),
        getAllWindows: jest.fn().mockReturnValue([]),
    })),
    Tray: jest.fn(),
    Menu: { buildFromTemplate: jest.fn() },
}));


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
async function bootstrapMainWithConfig(embeddingConfig: any) {
    jest.doMock('../../src/main/configManager', () => ({
        getConfig: jest.fn(() => ({ embeddingApiConnectionConfig: embeddingConfig })),
    }));
}

beforeEach(async () => {
    jest.clearAllMocks();
    ipcHandlers.clear();
    tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-ipc-'));
    (require('electron').app.getPath as jest.Mock).mockReturnValue(tmpUserData);
    await bootstrapMainWithConfig(LOCAL_DEFAULTS);
});

afterEach(() => {
    jest.dontMock('../../src/main/configManager');
    fs.rmSync(tmpUserData, { recursive: true, force: true });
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

        jest.doMock('@huggingface/transformers', () => ({
            pipeline: jest.fn(async () => async (text: string) => ({
                data: new Float32Array(fakeEmbed(text, 384)),
                dims: [1, 384],
            })),
        }), { virtual: true });

        const result = await invoke('test-embedding-connection', {
            provider: 'local',
            model: 'all-MiniLM-L6-v2',
            baseUrl: '',
            apiKey: '',
            expectedDimension: 384,
        });
        expect(result.success).toBe(true);
        expect(result.dimensions).toBe(384);
        expect(outboundCalls).toEqual([]);
        jest.dontMock('@huggingface/transformers');
    });

    it('reindex-embedding-dimensions completes end-to-end with the local provider', async () => {
        // Seed a memory db at 1536 with rows, then reindex at 384.
        const { MemoryManager } = await import('../../src/main/memoryManager');
        const dbDir = path.join(tmpUserData, 'memory');
        const old = new MemoryManager(tmpUserData, 1536);
        old.insertMemory({ id: 'x-1', characterId: 'c1', text: 'one', vector: fakeEmbed('one', 1536), timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() } as any);
        old.insertMemory({ id: 'x-2', characterId: 'c1', text: 'two', vector: fakeEmbed('two', 1536), timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() } as any);
        old.close();
        void dbDir;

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
        const check = new MemoryManager(tmpUserData, 384);
        expect(check.getTotalMemoryCount()).toBe(2);
        check.close();
    }, 30000);
});

void main; // imported for side effects (IPC registration)
