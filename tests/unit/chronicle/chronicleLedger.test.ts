/**
 * Unit tests for the chronicle read path that feeds the Whispers/Reports tab
 * (VOTC-227): the mapper, the campaign dir scan for player ids, and the
 * per-campaign fail-soft merge in getChronicleEntriesForPlayer.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('electron', () => ({ app: { getPath: jest.fn(() => os.tmpdir()) } }));

import {
    getChroniclePlayerIds,
    getChronicleEntriesForPlayer,
    mapChronicleEntryToWhisperRecord
} from '../../../src/main/chronicle/chronicleLedger';

let userDataDir: string;

function makeGameDate(totalDays: number, year: number, month: number, day: number): Record<string, unknown> {
    return { totalDays, year, month, day, display: `${year}.${month}.${day}` };
}

function makeEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        schemaVersion: 1,
        id: 'entry-1',
        status: 'ready',
        reason: 'quarterly',
        playerId: '42',
        playerName: 'King Test',
        periodStart: makeGameDate(430000, 1178, 1, 1),
        periodEnd: makeGameDate(430583, 1179, 9, 5),
        title: 'A quiet quarter',
        content: 'The court was peaceful and the harvest was plentiful.',
        sourceManifest: [],
        sourceDigest: 'digest-1',
        promptVersion: 0,
        generatedAt: '2026-01-01T00:00:00.000Z',
        revision: 0,
        sourceStats: {
            total: 0,
            rawConversationCount: 0,
            summarizedConversationCount: 0,
            memoryCount: 0,
            digestedMemoryCount: 0,
            letterCount: 0,
            battleReportCount: 0,
            rawVisibleChars: 0,
            selectedVisibleChars: 0,
            promptInputTokens: 0
        },
        ...overrides
    };
}

function writeChronicleEntries(campaignId: string, playerId: string, entries: unknown[]): void {
    const dir = path.join(userDataDir, 'votc_data', 'campaigns', campaignId, 'players', playerId, 'chronicle');
    fs.mkdirSync(dir, { recursive: true });
    const file = {
        schemaVersion: 1,
        campaignId,
        playerId,
        updatedAt: '2026-01-01T00:00:00.000Z',
        entries
    };
    fs.writeFileSync(path.join(dir, 'entries.json'), JSON.stringify(file, null, '\t'), 'utf8');
}

beforeEach(() => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'votc-chronicle-ledger-'));
});

afterEach(() => {
    fs.rmSync(userDataDir, { recursive: true, force: true });
});

describe('mapChronicleEntryToWhisperRecord', () => {
    it('maps a ready entry to the whisper-card shape', () => {
        const mapped = mapChronicleEntryToWhisperRecord(makeEntry(), '1-2-3-4', '42');
        expect(mapped).not.toBeNull();
        expect(mapped!.id).toBe('1-2-3-4:entry-1');
        expect(mapped!.playerId).toBe('42');
        expect(mapped!.section).toBe('CHRONICLE');
        expect(mapped!.sectionLabel).toBe('Court Chronicle');
        expect(mapped!.cadenceDays).toBe(0);
        expect(mapped!.gameDateTotalDays).toBe(430583);
        expect(mapped!.gameDate).toBe('1179.9.5');
        expect(mapped!.realDate).toBe('2026-01-01T00:00:00.000Z');
        expect(mapped!.text).toBe('The court was peaceful and the harvest was plentiful.');
    });

    it('falls back to the title for empty-status entries without content', () => {
        const entry = makeEntry({ status: 'empty', content: undefined });
        const mapped = mapChronicleEntryToWhisperRecord(entry, '1-2-3-4', '42');
        expect(mapped).not.toBeNull();
        expect(mapped!.text).toBe('A quiet quarter');
    });

    it('keeps same entry ids from different campaigns distinct', () => {
        const a = mapChronicleEntryToWhisperRecord(makeEntry(), '1-2-3-4', '42');
        const b = mapChronicleEntryToWhisperRecord(makeEntry(), '5-6-7-8', '42');
        expect(a!.id).toBe('1-2-3-4:entry-1');
        expect(b!.id).toBe('5-6-7-8:entry-1');
        expect(a!.id).not.toBe(b!.id);
    });

    it('copies the date fields verbatim', () => {
        const entry = makeEntry({
            periodEnd: makeGameDate(431000, 1179, 12, 25),
            generatedAt: '2026-06-15T12:00:00.000Z'
        });
        const mapped = mapChronicleEntryToWhisperRecord(entry, '1-2-3-4', '42');
        expect(mapped!.gameDateTotalDays).toBe(431000);
        expect(mapped!.gameDate).toBe('1179.12.25');
        expect(mapped!.realDate).toBe('2026-06-15T12:00:00.000Z');
    });

    it('returns null for invalid input', () => {
        expect(mapChronicleEntryToWhisperRecord(null, '1-2-3-4', '42')).toBeNull();
        expect(mapChronicleEntryToWhisperRecord('nope', '1-2-3-4', '42')).toBeNull();
        expect(mapChronicleEntryToWhisperRecord(makeEntry({ id: '' }), '1-2-3-4', '42')).toBeNull();
        expect(mapChronicleEntryToWhisperRecord(makeEntry({ periodEnd: undefined }), '1-2-3-4', '42')).toBeNull();
        expect(mapChronicleEntryToWhisperRecord(
            makeEntry({ periodEnd: { totalDays: 'x', display: '1179.9.5' } }), '1-2-3-4', '42'
        )).toBeNull();
    });
});

describe('getChroniclePlayerIds', () => {
    it('lists the player of a campaign holding a chronicle store', () => {
        writeChronicleEntries('1-2-3-4', '42', [makeEntry()]);
        expect(getChroniclePlayerIds(userDataDir)).toEqual([{ id: '42' }]);
    });

    it('skips campaigns without a chronicle store', () => {
        writeChronicleEntries('1-2-3-4', '42', [makeEntry()]);
        fs.mkdirSync(path.join(userDataDir, 'votc_data', 'campaigns', '5-6-7-8', 'players', '99'), { recursive: true });
        expect(getChroniclePlayerIds(userDataDir)).toEqual([{ id: '42' }]);
    });

    it('returns an empty array when the campaigns dir is missing', () => {
        expect(getChroniclePlayerIds(userDataDir)).toEqual([]);
    });

    it('skips malformed campaign dir names without throwing', () => {
        // The player-id scan validates campaign dir names so a stray directory
        // never pollutes the player dropdown (mirrors getChronicleEntriesForPlayer).
        writeChronicleEntries('not-a-campaign-id', '42', [makeEntry()]);
        writeChronicleEntries('1-2-3-4', '43', [makeEntry()]);
        expect(getChroniclePlayerIds(userDataDir)).toEqual([{ id: '43' }]);
    });

    it('dedupes player ids across campaigns', () => {
        writeChronicleEntries('1-2-3-4', '42', [makeEntry()]);
        writeChronicleEntries('5-6-7-8', '42', [makeEntry()]);
        expect(getChroniclePlayerIds(userDataDir)).toEqual([{ id: '42' }]);
    });
});

describe('getChronicleEntriesForPlayer', () => {
    it('returns mapped records for a player with entries in one campaign', () => {
        writeChronicleEntries('1-2-3-4', '42', [makeEntry()]);
        const records = getChronicleEntriesForPlayer('42', userDataDir);
        expect(records).toHaveLength(1);
        expect(records[0].id).toBe('1-2-3-4:entry-1');
        expect(records[0].section).toBe('CHRONICLE');
    });

    it('merges and dedupes entries for the same player across campaigns', () => {
        writeChronicleEntries('1-2-3-4', '42', [makeEntry()]);
        writeChronicleEntries('5-6-7-8', '42', [makeEntry(), makeEntry({ id: 'entry-2' })]);
        const records = getChronicleEntriesForPlayer('42', userDataDir);
        expect(records.map(r => r.id).sort()).toEqual(['1-2-3-4:entry-1', '5-6-7-8:entry-1', '5-6-7-8:entry-2']);
    });

    it('dedupes a repeated entry id within one campaign', () => {
        // The same logical entry id written twice in one store collapses to one
        // card (revisions of an entry reuse its id).
        writeChronicleEntries('1-2-3-4', '42', [makeEntry(), makeEntry()]);
        const records = getChronicleEntriesForPlayer('42', userDataDir);
        expect(records.map(r => r.id)).toEqual(['1-2-3-4:entry-1']);
    });

    it('skips a corrupt store and keeps the other campaigns', () => {
        writeChronicleEntries('1-2-3-4', '42', [makeEntry()]);
        const corruptDir = path.join(userDataDir, 'votc_data', 'campaigns', '5-6-7-8', 'players', '42', 'chronicle');
        fs.mkdirSync(corruptDir, { recursive: true });
        fs.writeFileSync(path.join(corruptDir, 'entries.json'), '{ not json', 'utf8');
        const records = getChronicleEntriesForPlayer('42', userDataDir);
        expect(records.map(r => r.id)).toEqual(['1-2-3-4:entry-1']);
    });

    it('skips a malformed campaign dir name and keeps scanning', () => {
        writeChronicleEntries('broken', '42', [makeEntry()]);
        writeChronicleEntries('1-2-3-4', '42', [makeEntry({ id: 'entry-2' })]);
        const records = getChronicleEntriesForPlayer('42', userDataDir);
        expect(records.map(r => r.id)).toEqual(['1-2-3-4:entry-2']);
    });

    it('includes empty-status entries with the title as text', () => {
        writeChronicleEntries('1-2-3-4', '42', [makeEntry({ status: 'empty', content: undefined })]);
        const records = getChronicleEntriesForPlayer('42', userDataDir);
        expect(records).toHaveLength(1);
        expect(records[0].text).toBe('A quiet quarter');
    });

    it('ignores other players and returns an empty array when nothing matches', () => {
        writeChronicleEntries('1-2-3-4', '99', [makeEntry()]);
        expect(getChronicleEntriesForPlayer('42', userDataDir)).toEqual([]);
    });
});

describe('locale JSON validation (VOTC-227 plan 10.6)', () => {
    // Resolved from __dirname so the check does not depend on the CWD jest is invoked from.
    const localesDir = path.join(__dirname, '..', '..', '..', 'public', 'locales');
    const expectedLocales = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'zh'];

    it('has all 11 expected locale files', () => {
        const files = fs.readdirSync(localesDir).filter(f => f.endsWith('.json'));
        for (const locale of expectedLocales) {
            expect(files).toContain(`${locale}.json`);
        }
    });

    it('parses every locale file as JSON without throwing', () => {
        const files = fs.readdirSync(localesDir).filter(f => f.endsWith('.json'));
        expect(files.length).toBeGreaterThanOrEqual(expectedLocales.length);
        for (const file of files) {
            expect(() => JSON.parse(fs.readFileSync(path.join(localesDir, file), 'utf8'))).not.toThrow();
        }
    });

    it('parses each locale file to a non-empty object', () => {
        for (const locale of expectedLocales) {
            const parsed = JSON.parse(fs.readFileSync(path.join(localesDir, `${locale}.json`), 'utf8'));
            expect(typeof parsed).toBe('object');
            expect(parsed).not.toBeNull();
            expect(Object.keys(parsed).length).toBeGreaterThan(0);
        }
    });

    it('has the new whispers chronicle keys and no system chronicle keys (TC-11.21)', () => {
        for (const locale of expectedLocales) {
            const parsed = JSON.parse(fs.readFileSync(path.join(localesDir, `${locale}.json`), 'utf8'));
            const whispers = parsed.whispers ?? {};
            const system = parsed.system ?? {};
            expect(typeof whispers.filter_type_chronicle).toBe('string');
            expect((whispers.filter_type_chronicle as string).length).toBeGreaterThan(0);
            expect(typeof whispers.section_chronicle).toBe('string');
            expect((whispers.section_chronicle as string).length).toBeGreaterThan(0);
            expect(system.chronicle).toBeUndefined();
            expect(system.show_chronicle_button).toBeUndefined();
            expect(system.show_chronicle_tooltip).toBeUndefined();
        }
    });

    it('keeps the standalone ChronicleWindow chronicle block intact (plan 3.1)', () => {
        // The top-level chronicle block belongs to the retained ChronicleWindow
        // and must not have been removed along with the System-tab keys.
        for (const locale of expectedLocales) {
            const parsed = JSON.parse(fs.readFileSync(path.join(localesDir, `${locale}.json`), 'utf8'));
            expect(typeof parsed.chronicle).toBe('object');
            expect(parsed.chronicle).not.toBeNull();
        }
    });
});
