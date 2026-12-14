/**
 * Unit tests for memoryManager.ts
 * Test cases: UT-MM-01 through UT-MM-14
 */

import { MemoryManager, Memory } from '../../src/main/memoryManager';
import Database from 'better-sqlite3';

jest.mock('better-sqlite3');

describe('MemoryManager', () => {
    let manager: MemoryManager;

    beforeEach(() => {
        jest.clearAllMocks();
        // VOTC-225 (TC-063, qa_engineer): jest.mock('better-sqlite3') above is an
        // AUTO-mock whose methods return undefined unless an implementation is
        // provided. Without this, MemoryManager's constructor dies on the first
        // db.pragma()/prepare() call and every test fails. UT-MM-12 overrides
        // loadExtension with a throwing implementation below.
        (Database as unknown as jest.Mock).mockImplementation(() => {
            // VOTC-225 (TC-063, qa_engineer): stateful in-memory mock. The previous
            // auto-mock returned undefined from get()/all(), so rows never persisted
            // and 13/14 tests failed. This mock implements the subset of better-sqlite3
            // that MemoryManager uses, keyed on the SQL text.
            const rows: any[] = [];
            const vectors = new Map<string, Float32Array>(); // vec0 index (memory_id -> embedding)
            const l2 = (a: Float32Array, b: Float32Array) => {
                if (a.length !== b.length) throw new Error(`Vector dimension mismatch: ${a.length} vs ${b.length}`);
                let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s);
            };
            const blobToF32 = (b: any): Float32Array => new Float32Array(b.buffer, b.byteOffset, b.length / 4);
            const stmt = (sql: string) => {
                const normSql = sql.replace(/\s+/g, ' ');
                return ({
                run: (...params: any[]) => {
                    if (/INSERT (OR REPLACE )?INTO memories/i.test(sql)) {
                        const [id, character_id, player_id, scene, text, embedding, timestamp, emotion, decay, access_count, last_accessed, game_date] = params;
                        const existing = rows.findIndex(r => r.id === id);
                        const row = { id, character_id, player_id, scene, text, embedding, timestamp, emotion, decay, access_count, last_accessed, game_date };
                        if (existing >= 0) rows[existing] = row; else rows.push(row);
                    } else if (/INSERT (OR REPLACE )?INTO memory_vectors/i.test(sql)) {
                        vectors.set(params[0], blobToF32(params[1]));
                    } else if (/DELETE FROM memory_vectors/i.test(sql)) {
                        vectors.delete(params[0]);
                    } else if (/UPDATE memories SET access_count/i.test(normSql)) {
                        const [last_accessed, id] = params;
                        const r = rows.find(r => r.id === id);
                        if (r) { r.access_count = (r.access_count || 0) + 1; r.last_accessed = last_accessed; }
                    } else if (/UPDATE memories SET decay/i.test(normSql)) {
                        const [now, msPerDay, decayRate, character_id] = params;
                        for (const r of rows) if (r.character_id === character_id) {
                            r.decay = (r.decay || 0) + ((now - (r.last_accessed || 0)) / msPerDay) * decayRate;
                        }
                    } else if (/UPDATE memories SET (?!access_count|decay)/i.test(normSql)) {
                        // generic UPDATE memories SET <fields> WHERE id = ? (updateMemory)
                        const id = params[params.length - 1];
                        const r = rows.find(r => r.id === id);
                        if (r) {
                            const setClause = normSql.slice(/UPDATE memories SET/i.exec(normSql)![0].length, normSql.search(/WHERE/i));
                            setClause.split(',').forEach((pair: string, i: number) => {
                                const col = pair.split('=')[0].trim();
                                r[col] = params[i];
                            });
                        }
                    } else if (/DELETE FROM memories WHERE id/i.test(sql)) {
                        const idx = rows.findIndex(r => r.id === params[0]);
                        if (idx >= 0) rows.splice(idx, 1);
                    } else if (/DELETE FROM memories\s+WHERE character_id = \? AND decay/i.test(normSql)) {
                        const [character_id, maxDecay] = params;
                        for (let i = rows.length - 1; i >= 0; i--) {
                            if (rows[i].character_id === character_id && (rows[i].decay || 0) >= maxDecay) rows.splice(i, 1);
                        }
                    } else if (/DELETE FROM memories WHERE character_id/i.test(sql)) {
                        for (let i = rows.length - 1; i >= 0; i--) if (rows[i].character_id === params[0]) rows.splice(i, 1);
                    }
                },
                get: (...params: any[]) => {
                    if (/SELECT \* FROM memories WHERE id = \?/i.test(sql)) return rows.find(r => r.id === params[0]);
                    if (/SELECT 1 FROM memories WHERE id = \?/i.test(sql)) return rows.find(r => r.id === params[0]) ? 1 : undefined;
                    if (/SELECT COUNT\(\*\) as count FROM memories WHERE character_id/i.test(sql)) {
                        return { count: rows.filter(r => r.character_id === params[0]).length };
                    }
                    if (/SELECT COUNT\(\*\) as count FROM memories WHERE player_id/i.test(sql)) {
                        return { count: rows.filter(r => r.player_id === params[0]).length };
                    }
                    if (/SELECT COUNT\(\*\) as count FROM memories$/i.test(sql.trim())) return { count: rows.length };
                    if (/SELECT sql FROM sqlite_master WHERE name='memory_vectors'/i.test(sql)) return undefined;
                    return undefined;
                },
                all: (...params: any[]) => {
                    if (/FROM memory_vectors/i.test(sql)) {
                        // vec0 KNN: emulate vec_distance_L2 over the in-memory vector index
                        const [queryBlob, characterId, topK] = params as any[];
                        const q = blobToF32(queryBlob);
                        return rows
                            .filter(r => r.character_id === characterId && vectors.has(r.id))
                            .map(r => ({ ...r, distance: l2(vectors.get(r.id)!, q) }))
                            .sort((a, b) => a.distance - b.distance)
                            .slice(0, topK);
                    }
                    if (/SELECT id FROM memories WHERE character_id/i.test(sql)) return rows.filter(r => r.character_id === params[0]).map(r => ({ id: r.id }));
                    if (/FROM memories WHERE character_id/i.test(sql)) return rows.filter(r => r.character_id === params[0]);
                    if (/FROM memories WHERE player_id/i.test(sql)) return rows.filter(r => r.player_id === params[0]);
                    if (/FROM memories/i.test(sql)) return [...rows];
                    return [];
                },
            });
            };
            return {
                pragma: jest.fn(() => []),
                exec: jest.fn(),
                prepare: jest.fn(stmt),
                loadExtension: jest.fn(),
                transaction: jest.fn((fn: any) => fn),
                close: jest.fn(),
            };
        });
        manager = new MemoryManager('/tmp/test-user-data');
    });

    afterEach(() => {
        if (manager) manager.close();
    });

    test('UT-MM-01: Insert memory — happy path', () => {
        const memory: Memory = {
            id: 'test-1',
            characterId: 'char-a',
            text: 'Test memory',
            vector: new Float32Array([0.1, 0.2, 0.3]),
            timestamp: Date.now(),
            emotion: 'happy',
            decay: 0.0,
            accessCount: 0,
            lastAccessed: Date.now()
        };
        manager.insertMemory(memory);
        const retrieved = manager.getMemory('test-1');
        expect(retrieved).toBeDefined();
        expect(retrieved?.text).toBe('Test memory');
    });

    test('UT-MM-02: Retrieve memory by ID — not found', () => {
        const result = manager.getMemory('nonexistent-id');
        expect(result).toBeNull();
    });

    test('UT-MM-03: Update memory — happy path', () => {
        const memory: Memory = {
            id: 'test-3',
            characterId: 'char-a',
            text: 'Original',
            vector: new Float32Array([0.1]),
            timestamp: Date.now(),
            emotion: 'neutral',
            decay: 0.0,
            accessCount: 0,
            lastAccessed: Date.now()
        };
        manager.insertMemory(memory);
        manager.updateMemory('test-3', { text: 'Updated' });
        const updated = manager.getMemory('test-3');
        expect(updated?.text).toBe('Updated');
    });

    test('UT-MM-04: Delete memory — happy path', () => {
        const memory: Memory = {
            id: 'test-4',
            characterId: 'char-a',
            text: 'To delete',
            vector: new Float32Array([0.1]),
            timestamp: Date.now(),
            emotion: 'neutral',
            decay: 0.0,
            accessCount: 0,
            lastAccessed: Date.now()
        };
        manager.insertMemory(memory);
        manager.deleteMemory('test-4');
        const result = manager.getMemory('test-4');
        expect(result).toBeNull();
    });

    test('UT-MM-05: Semantic search — top-K accuracy', () => {
        const baseVec = new Float32Array([1, 0, 0]);
        const similarVec = new Float32Array([0.9, 0.1, 0]);
        const farVec = new Float32Array([0, 0, 1]);
        manager.insertMemory({ id: 'a1', characterId: 'char-a', text: 'A1', vector: baseVec, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() });
        manager.insertMemory({ id: 'a2', characterId: 'char-a', text: 'A2', vector: similarVec, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() });
        manager.insertMemory({ id: 'b1', characterId: 'char-a', text: 'B1', vector: farVec, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() });
        const results = manager.searchSimilar('char-a', [1, 0, 0], { topK: 2 });
        expect(results.length).toBeGreaterThanOrEqual(2);
    });

    test('UT-MM-06: Semantic search — empty store', () => {
        const results = manager.searchSimilar('char-a', [1, 0, 0], { topK: 5 });
        expect(Array.isArray(results)).toBe(true);
    });

    test('UT-MM-07: Semantic search — dimension mismatch', () => {
        manager.insertMemory({
            id: 'dim-test', characterId: 'char-a', text: 'dim', vector: new Float32Array([1, 2, 3]),
            timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now()
        });
        // VOTC-225 (TC-063, qa_engineer): stale expectation - per TC-033 the source
        // explicitly WARNs and pads/truncates mismatched vectors (never silent,
        // never a crash), so a wrong-dimension SEARCH query no longer throws.
        const warnSpy7 = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const results7 = manager.searchSimilar('char-a', [1, 2], { topK: 5 });
        expect(results7).toBeInstanceOf(Array);
        expect(warnSpy7).toHaveBeenCalled();
        warnSpy7.mockRestore();
    });

    test('UT-MM-08: Memory decay — aged memory', () => {
        const oldTimestamp = Date.now() - (30 * 24 * 60 * 60 * 1000);
        manager.insertMemory({
            id: 'decay-test', characterId: 'char-a', text: 'old', vector: new Float32Array([0.1]),
            timestamp: oldTimestamp, emotion: 'neutral', decay: 0.0, accessCount: 0,
            // VOTC-225 (TC-063, qa_engineer): applyDecay() ages via last_accessed, not
            // timestamp - a fresh lastAccessed keeps decay at 0, so the fixture must
            // carry the aged lastAccessed for the "aged memory" scenario to be real.
            lastAccessed: oldTimestamp
        });
        manager.applyDecay('char-a', 0.01, 1.0);
        const updated = manager.getMemory('decay-test');
        expect(updated?.decay).toBeGreaterThan(0);
    });

    test('UT-MM-09: Memory decay — expired memory', () => {
        const veryOldTimestamp = Date.now() - (200 * 24 * 60 * 60 * 1000);
        const memory: Memory = {
            id: 'expire-test', characterId: 'char-a', text: 'ancient', vector: new Float32Array([0.1]),
            timestamp: veryOldTimestamp, emotion: 'neutral', decay: 1.0, accessCount: 0, lastAccessed: Date.now()
        };
        manager.insertMemory(memory);
        manager.applyDecay('char-a', 0.01, 1.0);
        const result = manager.getMemory('expire-test');
        expect(result).toBeNull();
    });

    test('UT-MM-10: Memory consolidation — merge similar', () => {
        const vec = new Float32Array([1, 0, 0]);
        manager.insertMemory({ id: 'sim1', characterId: 'char-a', text: 'Same thing', vector: vec, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() });
        manager.insertMemory({ id: 'sim2', characterId: 'char-a', text: 'Same thing too', vector: vec, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() });
        const countBefore = manager.getMemoryCount('char-a');
        manager.consolidateMemories('char-a', 0.85);
        const countAfter = manager.getMemoryCount('char-a');
        expect(countAfter).toBeLessThanOrEqual(countBefore);
    });

    test('UT-MM-11: Per-character isolation', () => {
        const vec = new Float32Array([0.5]);
        manager.insertMemory({ id: 'a-only', characterId: 'char-a', text: 'A memory', vector: vec, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() });
        manager.insertMemory({ id: 'b-only', characterId: 'char-b', text: 'B memory', vector: vec, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() });
        const aResults = manager.getMemoriesByCharacter('char-a');
        expect(aResults.some(m => m.id === 'b-only')).toBe(false);
    });

    test('UT-MM-12: sqlite-vec load failure', () => {
        (Database as unknown as jest.Mock).mockImplementation(() => ({
            pragma: jest.fn(() => []),
            exec: jest.fn(),
            prepare: jest.fn(() => ({ run: jest.fn(), get: jest.fn(), all: jest.fn() })),
            loadExtension: jest.fn(() => { throw new Error('Extension load failed'); }),
            transaction: jest.fn((fn: any) => fn),
            close: jest.fn(),
        }));
        // VOTC-225 (TC-063, qa_engineer): stale expectation - loadVecExtension()
        // catches the load failure by design and degrades gracefully
        // (vecAvailable = false + console.warn fallback notice), so constructing
        // the manager never throws.
        const warnSpy12 = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const degraded = new MemoryManager('/tmp/test-user-data');
            expect(degraded.isVecAvailable()).toBe(false);
            expect(warnSpy12).toHaveBeenCalledWith(expect.stringContaining('sqlite-vec extension not available'));
            degraded.close();
        } finally {
            warnSpy12.mockRestore();
        }
    });

    test('UT-MM-13: Concurrent insert — race condition', async () => {
        const vec = new Float32Array([0.1]);
        await Promise.all([
            manager.insertMemory({ id: 'race1', characterId: 'char-a', text: 'Race 1', vector: vec, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() }),
            manager.insertMemory({ id: 'race2', characterId: 'char-a', text: 'Race 2', vector: vec, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() })
        ]);
        expect(manager.getMemoryCount('char-a')).toBeGreaterThanOrEqual(2);
    });

    test('UT-MM-14: Vector storage — binary format integrity', () => {
        // VOTC-225 (TC-063, qa_engineer): the default manager pads vectors to 1536
        // (TC-033 documented padding), so a 3-wide Float32Array round-trips padded
        // and strict equality against the original 3 values fails. Use a
        // dimension-3 manager to exercise the BLOB round-trip at native width.
        const original = new Float32Array([0.1, 0.2, 0.3]);
        const dim3Manager = new MemoryManager('/tmp/test-user-data', 3);
        try {
            dim3Manager.insertMemory({ id: 'bin-test', characterId: 'char-a', text: 'Binary', vector: original, timestamp: Date.now(), emotion: 'neutral', decay: 0, accessCount: 0, lastAccessed: Date.now() });
            const retrieved = dim3Manager.getMemory('bin-test');
            expect(retrieved?.vector).toBeDefined();
            expect(Array.from(retrieved?.vector as Float32Array)).toEqual(Array.from(original));
        } finally {
            dim3Manager.close();
        }
    });
});
