/**
 * VOTC-225 - Section 10.4: MemoryManager embedding-dimension transition tests.
 * Companion to tests/unit/memoryManager.test.ts (which covers the generic CRUD
 * behavior with the default 1536 dim). This file covers the 384-dim local
 * embedding model transition:
 *   - TC-030: manager at 384 dims round-trips vectors + nearest-neighbor search
 *   - TC-031: stale 1536-dim index detected and dropped, base rows preserved
 *   - TC-032: reindexMemories() rebuilds at 384; zero-success protects the index
 *   - TC-033: short-vector insert is warned, never silently zero-padded
 *
 * Exercises the REAL better-sqlite3 + sqlite-vec (in-memory) so vec0 schema
 * behavior is verified against the actual extension, not a mock.
 * NOTE: when the native ABI mismatches the interpreter (better-sqlite3 compiled
 * for Electron vs system Node), every test is SKIPPED with an explicit reason.
 * A skip is NOT a pass for Section 11 evidence: qa_tester must run this suite
 * under the ABI-matching interpreter and record a PASS.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { MemoryManager, Memory } from '../../src/main/memoryManager';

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
        lastAccessed: Date.now(),
    } as Memory;
}

/** Deterministic pseudo-embedding of the requested length. */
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

let tmpRoot: string;
let manager: MemoryManager;

beforeEach(() => {
    jest.clearAllMocks();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-mm-'));
    manager = new MemoryManager(tmpRoot, 384);
});

afterEach(() => {
    if (manager) manager.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('VOTC-225 / TC-030: MemoryManager at 384 dims', () => {
    maybeVec('creates a vec0 index at FLOAT[384]', () => {
        expect(manager.isVecAvailable()).toBe(true);
        const db = new (require('better-sqlite3'))(path.join(tmpRoot, 'memory', 'memories.db'));
        const row = db.prepare("SELECT sql FROM sqlite_master WHERE name='memory_vectors'").get() as any;
        db.close();
        expect(row?.sql).toMatch(/FLOAT\[384\]/);
    });

    maybeVec('round-trips a 384-dim vector through insert/get', () => {
        const vector = fakeEmbed('The king rides to war.', 384);
        manager.insertMemory(makeMemory('rt-1', 'The king rides to war.', vector));
        const retrieved = manager.getMemory('rt-1');
        expect(retrieved).not.toBeNull();
        expect(retrieved!.text).toBe('The king rides to war.');
        // Vectors are stored as Float32 BLOBs; compare with float32 tolerance, not exact float64 equality.
        const storedRt = Array.from(retrieved!.vector as Float32Array);
        expect(storedRt.length).toBe(384);
        storedRt.forEach((v, i) => expect(v).toBeCloseTo(vector[i], 5));
    });

    maybeVec('searchSimilar ranks the nearest-neighbor memory first', () => {
        const near = fakeEmbed('The king rides to war.', 384);
        const other = fakeEmbed('The queen weaves cloth in the solar.', 384);
        manager.insertMemory(makeMemory('near-1', 'The king rides to war.', near));
        manager.insertMemory(makeMemory('far-1', 'The queen weaves cloth in the solar.', other));
        const results = manager.searchSimilar('char-a', near, { topK: 2 });
        expect(results.length).toBeGreaterThanOrEqual(1);
        expect(results[0].id).toBe('near-1');
    });
});

describe('VOTC-225 / TC-031: stale-index detection on upgrade 1536 -> 384', () => {
    maybeVec('sets dimensionMismatchDetected, drops the stale index, and preserves every base row', () => {
        // 1. Seed a database at the OLD 1536 dimension with base rows.
        const old = new MemoryManager(tmpRoot, 1536);
        old.insertMemory(makeMemory('legacy-1', 'Old memory one', fakeEmbed('Old memory one', 1536)));
        old.insertMemory(makeMemory('legacy-2', 'Old memory two', fakeEmbed('Old memory two', 1536)));
        old.insertMemory(makeMemory('legacy-3', 'Old memory three', fakeEmbed('Old memory three', 1536)));
        old.close();

        // 2. Re-open the SAME db configured at the NEW 384 dimension.
        const upgraded = new MemoryManager(tmpRoot, 384);

        expect(upgraded.dimensionMismatchDetected).toBe(true);

        // 3. Base rows survive untouched.
        expect(upgraded.getTotalMemoryCount()).toBe(3);
        expect(upgraded.getMemory('legacy-1')!.text).toBe('Old memory one');
        expect(upgraded.getMemory('legacy-2')!.text).toBe('Old memory two');
        expect(upgraded.getMemory('legacy-3')!.text).toBe('Old memory three');

        // 4. Stale vec0 index was dropped (recreated empty at 384).
        const db = new (require('better-sqlite3'))(path.join(tmpRoot, 'memory', 'memories.db'));
        db.loadExtension(require('sqlite-vec').getLoadablePath()); // vec0 module needed to query the virtual table
        const row = db.prepare("SELECT sql FROM sqlite_master WHERE name='memory_vectors'").get() as any;
        const vecCount = db.prepare('SELECT COUNT(*) as c FROM memory_vectors').get() as any;
        db.close();
        expect(row?.sql).toMatch(/FLOAT\[384\]/);
        expect(vecCount.c).toBe(0);

        // 5. No crash on subsequent search with the fresh empty index.
        const results = upgraded.searchSimilar('char-a', fakeEmbed('query', 384), { topK: 5 });
        expect(Array.isArray(results)).toBe(true);
        upgraded.close();
    });
});

describe('VOTC-225 / TC-032: reindexMemories() at the new dimension', () => {
    maybeVec('rebuilds the index at 384 and refreshes base BLOBs with correct counts', async () => {
        // Seed 3 memories at 1536.
        const old = new MemoryManager(tmpRoot, 1536);
        old.insertMemory(makeMemory('r-1', 'alpha', fakeEmbed('alpha', 1536)));
        old.insertMemory(makeMemory('r-2', 'beta', fakeEmbed('beta', 1536)));
        old.insertMemory(makeMemory('r-3', 'gamma', fakeEmbed('gamma', 1536)));
        old.close();

        const upgraded = new MemoryManager(tmpRoot, 384);
        const result = await upgraded.reindexMemories(
            (text) => Promise.resolve(fakeEmbed(text, 384)),
            384
        );

        expect(result.total).toBe(3);
        expect(result.embedded).toBe(3);
        expect(result.failed).toBe(0);

        // Index rebuilt at 384 with all vectors present.
        const db = new (require('better-sqlite3'))(path.join(tmpRoot, 'memory', 'memories.db'));
        db.loadExtension(require('sqlite-vec').getLoadablePath()); // vec0 module needed to query the virtual table
        const row = db.prepare("SELECT sql FROM sqlite_master WHERE name='memory_vectors'").get() as any;
        const vecCount = db.prepare('SELECT COUNT(*) as c FROM memory_vectors').get() as any;
        const blobLen = db.prepare("SELECT length(embedding) as len FROM memories WHERE id='r-1'").get() as any;
        db.close();
        expect(row?.sql).toMatch(/FLOAT\[384\]/);
        expect(vecCount.c).toBe(3);
        // 384 floats x 4 bytes = 1536-byte BLOB in the base table.
        expect(blobLen.len).toBe(384 * 4);

        // Nearest-neighbor sanity: the 384 query ranks its own text first.
        const q = fakeEmbed('beta', 384);
        const results = upgraded.searchSimilar('char-a', q, { topK: 3 });
        expect(results[0].id).toBe('r-2');
        upgraded.close();
    });

    maybeVec('reports failures for a failing embed fn and leaves the index intact', async () => {
        // Seed 2 memories at 384 (healthy state).
        manager.insertMemory(makeMemory('k-1', 'keep me', fakeEmbed('keep me', 384)));
        manager.insertMemory(makeMemory('k-2', 'keep me too', fakeEmbed('keep me too', 384)));

        const result = await manager.reindexMemories(
            () => Promise.reject(new Error('embed provider down')),
            384
        );

        expect(result.total).toBe(2);
        expect(result.embedded).toBe(0);
        expect(result.failed).toBe(2);

        // Zero successful embeddings must NOT destroy the existing index.
        const db = new (require('better-sqlite3'))(path.join(tmpRoot, 'memory', 'memories.db'));
        db.loadExtension(require('sqlite-vec').getLoadablePath()); // vec0 module needed to query the virtual table
        const vecCount = db.prepare('SELECT COUNT(*) as c FROM memory_vectors').get() as any;
        db.close();
        expect(vecCount.c).toBe(2);
        expect(manager.getMemory('k-1')).not.toBeNull();
    });
});

describe('VOTC-225 / TC-033: short-vector insert guard', () => {
    maybeVec('warns explicitly when a 384-dim vector is inserted into a 1536-dim manager (never silent)', () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const big = new MemoryManager(fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-mm-big-')), 1536);
        try {
            const shortVector = fakeEmbed('short', 384);
            big.insertMemory(makeMemory('short-1', 'short', shortVector));

            // The mismatch must be loudly warned, not silent.
            expect(warnSpy).toHaveBeenCalledWith(
                expect.stringContaining('vector dimension mismatch: expected 1536, got 384')
            );

            // Defined, safe behavior: padded to 1536 (documented upgrade path),
            // never a crash and never a silent degradation.
            const retrieved = big.getMemory('short-1');
            expect(retrieved).not.toBeNull();
            const stored = Array.from(retrieved!.vector as Float32Array);
            expect(stored.length).toBe(1536);
            // Float32 storage: compare with tolerance, not exact equality.
            stored.slice(0, 384).forEach((v, i) => expect(v).toBeCloseTo(shortVector[i], 5));
        } finally {
            warnSpy.mockRestore();
            big.close();
        }
    });
});
