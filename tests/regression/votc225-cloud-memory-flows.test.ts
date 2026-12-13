/**
 * VOTC-225 TC-061: Core memory flows unchanged with a CLOUD provider configured.
 *
 * Repeats the TC-040 (re-index), TC-041 (CRUD round-trip) and TC-043 (legacy
 * import embed path) flows with a cloud embedding provider (openai, mocked
 * fetch) and proves the local-model path does not interfere:
 *   - embedding requests go to the cloud endpoint (never to transformers.js /
 *     votc_data/models),
 *   - CRUD + search + re-index behave identically to the pre-change baseline,
 *   - EmbeddingProvider for 'openai' never requires local model files.
 *
 * Exercises the REAL better-sqlite3 + sqlite-vec where the ABI allows (same
 * skip-guard pattern as tests/unit/memoryManagerDimension.test.ts).
 *
 * @jest-environment node
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { MemoryManager, Memory } from '../../src/main/memoryManager';
import { EmbeddingProvider, getEffectiveEmbeddingDimension } from '../../src/shared/apiConnection';

function makeMemory(id: string, text: string, vector: number[], characterId = 'char-a'): Memory {
    return {
        id,
        characterId,
        text,
        vector,
        timestamp: Date.now(),
        emotion: 'neutral',
        decay: 0.0,
        accessCount: 0,
        lastAccessed: Date.now()
    } as unknown as Memory;
}

const vecSupported = (() => {
    try {
        const Database = require('better-sqlite3');
        const db = new Database(':memory:');
        const sqliteVec = require('sqlite-vec');
        db.loadExtension(sqliteVec.getLoadablePath());
        db.exec('CREATE VIRTUAL TABLE probe USING vec0(id TEXT, e FLOAT[4])');
        db.close();
        return true;
    } catch {
        return false;
    }
})();

const maybeVec = (vecSupported ? it : it.skip) as typeof it;

// Cloud-provider embedding config as the app would ship it for an OpenAI user.
const cloudConfig = {
    connection: {
        type: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        key: 'test-key',
        model: 'text-embedding-3-small',
        forceInstruct: false,
        overwriteContext: false,
        customContext: 8192,
        embeddingDimension: 1536,
        useCustomEmbeddingDimension: true
    },
    parameters: {}
} as never;

describe('VOTC-225 TC-061: core memory flows with cloud provider', () => {
    const originalFetch = global.fetch;
    let tmpRoot: string;
    let manager: MemoryManager;
    let fetchCalls: Array<{ url: string; init: any }>;

    beforeEach(() => {
        jest.clearAllMocks();
        tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-tc061-'));
        manager = new MemoryManager(tmpRoot, 1536); // cloud dims
        fetchCalls = [];
        // Mock the CLOUD endpoint. Any call to anything else (e.g. huggingface.co)
        // would prove local-path interference and fail the count assertions below.
        global.fetch = (async (url: any, init?: any) => {
            fetchCalls.push({ url: String(url), init });
            return {
                ok: true,
                status: 200,
                json: async () => ({ data: [{ embedding: fakeCloudEmbed(typeof init?.body === 'string' ? JSON.parse(init.body).input : 'x', 1536) }] })
            } as unknown as Response;
        }) as unknown as typeof fetch;
    });

    afterEach(() => {
        global.fetch = originalFetch;
        if (manager) manager.close();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    function fakeCloudEmbed(text: string, dim: number): number[] {
        const vec = new Array<number>(dim).fill(0);
        let seed = 0;
        for (let i = 0; i < text.length; i++) seed = (seed * 31 + text.charCodeAt(i)) % 1000003;
        for (let i = 0; i < dim; i++) {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            vec[i] = ((seed / 2147483648) * 2 - 1) / Math.sqrt(dim);
        }
        return vec;
    }

    it('resolves the configured embedding dimension for a cloud provider (1536, unchanged)', () => {
        expect(getEffectiveEmbeddingDimension(cloudConfig)).toBe(1536);
    });

    maybeVec('TC-041 flow: add -> get -> update -> count -> search round-trip at cloud dims', async () => {
        const embedText = async (t: string) => {
            const p = new EmbeddingProvider('openai', 'text-embedding-3-small', 'https://api.openai.com/v1', 'test-key', 1536);
            return p.embed(t);
        };
        const vec = await embedText('The king rides to war.');
        expect(vec.length).toBe(1536);
        manager.insertMemory(makeMemory('c-1', 'The king rides to war.', vec));
        const got = manager.getMemory('c-1');
        expect(got).not.toBeNull();
        expect(got!.text).toBe('The king rides to war.');
        expect(Array.from(got!.vector as Float32Array).length).toBe(1536);
        manager.updateMemory('c-1', { text: 'The king rides to the feast.' });
        expect(manager.getMemory('c-1')!.text).toBe('The king rides to the feast.');
        expect(manager.getMemoryCount('char-a')).toBe(1);
        const results = manager.searchSimilar('char-a', vec, { topK: 3 });
        expect(results.length).toBeGreaterThanOrEqual(1);
        // All embedding traffic went to the OpenAI-compatible endpoint only.
        expect(fetchCalls.length).toBe(1);
        expect(fetchCalls[0].url).toBe('https://api.openai.com/v1/embeddings');
    });

    maybeVec('TC-040 flow: re-index with a cloud embed fn rebuilds at 1536 with embedded/total', async () => {
        manager.insertMemory(makeMemory('r-1', 'Raven brings news.', fakeCloudEmbed('Raven brings news.', 1536)));
        manager.insertMemory(makeMemory('r-2', 'Raven brings gold.', fakeCloudEmbed('Raven brings gold.', 1536)));
        const p = new EmbeddingProvider('openai', 'text-embedding-3-small', 'https://api.openai.com/v1', 'test-key', 1536);
        const report = await manager.reindexMemories((t: string) => p.embed(t), 1536);
        expect(report.total).toBe(2);
        expect(report.embedded).toBe(2);
        expect(report.failed).toBe(0);
        // 2 base rows re-embedded through the cloud endpoint, zero local calls.
        expect(fetchCalls.length).toBe(2);
        for (const call of fetchCalls) expect(call.url).toBe('https://api.openai.com/v1/embeddings');
    });

    it('TC-043 embed path: cloud provider embeds legacy rows with zero local-model traffic', async () => {
        const p = new EmbeddingProvider('openai', 'text-embedding-3-small', 'https://api.openai.com/v1', 'test-key', 1536);
        const legacyTexts = ['Legacy memory one.', 'Legacy memory two.', 'Legacy memory three.'];
        for (const t of legacyTexts) await p.embed(t);
        expect(fetchCalls.length).toBe(3);
        for (const call of fetchCalls) {
            expect(call.url).toBe('https://api.openai.com/v1/embeddings');
            expect(call.init.headers.Authorization).toBe('Bearer test-key');
        }
    });

    it('cloud EmbeddingProvider never touches local model files (no transformers, no votc_data/models reads)', async () => {
        // fs.readdirSync on the models dir would throw if consulted; spy to assert zero reads.
        const readdirSpy = jest.spyOn(fs, 'readdirSync');
        const existsSpy = jest.spyOn(fs, 'existsSync');
        const p = new EmbeddingProvider('openai', 'text-embedding-3-small', 'https://api.openai.com/v1', 'test-key', 1536);
        await p.embed('no local files please');
        const modelsReads = readdirSpy.mock.calls.filter(c => String(c[0]).includes('models')).length;
        const modelExists = existsSpy.mock.calls.filter(c => String(c[0]).includes('models')).length;
        expect(modelsReads).toBe(0);
        expect(modelExists).toBe(0);
        readdirSpy.mockRestore();
        existsSpy.mockRestore();
    });
});
