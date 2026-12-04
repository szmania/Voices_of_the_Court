/**
 * Unit tests for the battle-report read path that feeds the Whispers/Reports
 * tab (plan §17.4): the mapper, the legacy + campaign store scan, the delete
 * path, and the merge/sort/filter behaviour the renderer relies on.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('electron', () => ({ app: { getPath: jest.fn(() => os.tmpdir()) } }));

import {
    getBattleReportsForPlayer,
    mapBattleReportToWhisperRecord,
    deleteBattleReport
} from '../../../src/main/battleReport/battleReportHistory';

let userDataDir: string;

function writeLegacy(playerId: string, records: unknown[]): void {
    const dir = path.join(userDataDir, 'votc_data', 'battle_report_history');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `player_${playerId}.json`), JSON.stringify(records, null, '\t'), 'utf8');
}

function writeCampaign(campaignId: string, playerId: string, records: unknown[]): void {
    const dir = path.join(userDataDir, 'votc_data', 'campaigns', campaignId, 'players', playerId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'battle_report_history.json'), JSON.stringify(records, null, '\t'), 'utf8');
}

function makeRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        schemaVersion: 1,
        sourceRecordId: 'battle-1',
        kind: 'battle_report',
        createdAt: '2026-01-01T00:00:00.000Z',
        gameDate: { totalDays: 430583, year: 1179, month: 9, day: 5, display: '1179.9.5' },
        displayDate: '1179.9.5',
        id: 'battle-1',
        dedupKey: 'battle-1',
        location: 'Hastings',
        winnerId: '1001',
        winnerName: 'William',
        loserId: 'unknown',
        loserName: 'Harold',
        content: 'The battle was long and bloody.',
        generationStatus: 'generated',
        ...overrides
    };
}

beforeEach(() => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'votc-battle-whisper-'));
});

afterEach(() => {
    fs.rmSync(userDataDir, { recursive: true, force: true });
});

describe('mapBattleReportToWhisperRecord', () => {
    it('maps a v1 record to the whisper-card shape', () => {
        const mapped = mapBattleReportToWhisperRecord(makeRecord(), '42');
        expect(mapped).not.toBeNull();
        expect(mapped!.section).toBe('BATTLE');
        expect(mapped!.id).toBe('battle-1');
        expect(mapped!.playerId).toBe('42');
        expect(mapped!.text).toBe('The battle was long and bloody.');
        expect(mapped!.gameDateTotalDays).toBe(430583);
        expect(mapped!.gameDate).toBe('1179.9.5');
        expect(mapped!.realDate).toBe('2026-01-01T00:00:00.000Z');
        expect(mapped!.sectionLabel).toBe('Battle Reports');
    });

    it('omits characters whose id is not a finite number', () => {
        const mapped = mapBattleReportToWhisperRecord(makeRecord(), '42');
        // winnerId '1001' is numeric; loserId 'unknown' must be dropped.
        expect(mapped!.materialCharacters).toEqual([{ id: 1001, name: 'William' }]);
    });

    it('falls back to sourceRecordId when id is absent', () => {
        const raw = makeRecord();
        delete raw.id;
        const mapped = mapBattleReportToWhisperRecord(raw, '42');
        expect(mapped!.id).toBe('battle-1');
    });

    it('returns null for records with no id at all', () => {
        const raw = makeRecord();
        delete raw.id;
        delete raw.sourceRecordId;
        expect(mapBattleReportToWhisperRecord(raw, '42')).toBeNull();
    });

    it('returns null for non-object input', () => {
        expect(mapBattleReportToWhisperRecord(null, '42')).toBeNull();
        expect(mapBattleReportToWhisperRecord('nope', '42')).toBeNull();
    });
});

describe('getBattleReportsForPlayer', () => {
    it('reads the legacy flat store', () => {
        writeLegacy('42', [makeRecord()]);
        const records = getBattleReportsForPlayer('42', userDataDir);
        expect(records).toHaveLength(1);
        expect(records[0].id).toBe('battle-1');
    });

    it('reads every campaign-scoped store for the player', () => {
        writeCampaign('1-2-3-4', '42', [makeRecord({ id: 'battle-a', sourceRecordId: 'battle-a' })]);
        writeCampaign('5-6-7-8', '42', [makeRecord({ id: 'battle-b', sourceRecordId: 'battle-b' })]);
        const records = getBattleReportsForPlayer('42', userDataDir);
        expect(records.map(r => r.id).sort()).toEqual(['battle-a', 'battle-b']);
    });

    it('merges legacy and campaign stores, deduping by id', () => {
        writeLegacy('42', [makeRecord()]);
        writeCampaign('1-2-3-4', '42', [makeRecord(), makeRecord({ id: 'battle-2', sourceRecordId: 'battle-2' })]);
        const records = getBattleReportsForPlayer('42', userDataDir);
        expect(records.map(r => r.id).sort()).toEqual(['battle-1', 'battle-2']);
    });

    it('ignores other players and corrupt files', () => {
        writeLegacy('42', [makeRecord()]);
        writeLegacy('99', [makeRecord({ id: 'other', sourceRecordId: 'other' })]);
        writeCampaign('1-2-3-4', '99', [makeRecord({ id: 'other-campaign', sourceRecordId: 'other-campaign' })]);
        const corruptDir = path.join(userDataDir, 'votc_data', 'battle_report_history');
        fs.writeFileSync(path.join(corruptDir, 'player_77.json'), '{ not json', 'utf8');

        const records = getBattleReportsForPlayer('42', userDataDir);
        expect(records.map(r => r.id)).toEqual(['battle-1']);
    });

    it('returns an empty array when no store exists', () => {
        expect(getBattleReportsForPlayer('42', userDataDir)).toEqual([]);
    });
});

describe('deleteBattleReport', () => {
    it('removes the record from the legacy store and reports success', () => {
        writeLegacy('42', [makeRecord(), makeRecord({ id: 'battle-2', sourceRecordId: 'battle-2' })]);
        expect(deleteBattleReport('42', 'battle-1', userDataDir)).toBe(true);

        const remaining = JSON.parse(fs.readFileSync(
            path.join(userDataDir, 'votc_data', 'battle_report_history', 'player_42.json'), 'utf8'));
        expect(remaining.map((r: any) => r.id)).toEqual(['battle-2']);
    });

    it('removes the record from a campaign-scoped store', () => {
        writeCampaign('1-2-3-4', '42', [makeRecord(), makeRecord({ id: 'battle-2', sourceRecordId: 'battle-2' })]);
        expect(deleteBattleReport('42', 'battle-1', userDataDir)).toBe(true);

        const remaining = JSON.parse(fs.readFileSync(
            path.join(userDataDir, 'votc_data', 'campaigns', '1-2-3-4', 'players', '42', 'battle_report_history.json'), 'utf8'));
        expect(remaining.map((r: any) => r.id)).toEqual(['battle-2']);
    });

    it('returns false when the id is not found anywhere', () => {
        writeLegacy('42', [makeRecord()]);
        writeCampaign('1-2-3-4', '42', [makeRecord()]);
        expect(deleteBattleReport('42', 'missing', userDataDir)).toBe(false);
    });

    it('leaves other players untouched', () => {
        writeLegacy('42', [makeRecord()]);
        writeLegacy('99', [makeRecord({ id: 'battle-1', sourceRecordId: 'battle-1' })]);
        deleteBattleReport('42', 'battle-1', userDataDir);

        const other = JSON.parse(fs.readFileSync(
            path.join(userDataDir, 'votc_data', 'battle_report_history', 'player_99.json'), 'utf8'));
        expect(other).toHaveLength(1);
    });
});

describe('merged dispatch list (whispers + battle reports)', () => {
    // Mirrors the get-all-whispers-for-player handler: whispers first, then
    // battle reports. The renderer sorts and filters this combined list.
    function merge(whispers: any[], battles: any[]): any[] {
        return [...whispers, ...battles];
    }

    it('sorts by gameDateTotalDays descending under the gameDate sort key', () => {
        const whispers = [{ id: 'w1', section: 'WORLD', gameDateTotalDays: 100, realDate: '2026-01-01T00:00:00.000Z' }];
        writeLegacy('42', [
            makeRecord({ id: 'b1', sourceRecordId: 'b1', gameDate: { totalDays: 500, year: 1180, month: 1, day: 1, display: '1180.1.1' } }),
            makeRecord({ id: 'b2', sourceRecordId: 'b2', gameDate: { totalDays: 50, year: 1178, month: 1, day: 1, display: '1178.1.1' } })
        ]);
        const battles = getBattleReportsForPlayer('42', userDataDir);

        const sorted = merge(whispers, battles).sort((a, b) => b.gameDateTotalDays - a.gameDateTotalDays);
        expect(sorted.map(r => r.id)).toEqual(['b1', 'w1', 'b2']);
    });

    it('sorts by realDate descending under the realDate sort key', () => {
        writeLegacy('42', [
            makeRecord({ id: 'b1', sourceRecordId: 'b1', createdAt: '2026-01-01T00:00:00.000Z' }),
            makeRecord({ id: 'b2', sourceRecordId: 'b2', createdAt: '2026-06-01T00:00:00.000Z' })
        ]);
        const battles = getBattleReportsForPlayer('42', userDataDir);
        const whispers = [{ id: 'w1', section: 'WORLD', gameDateTotalDays: 100, realDate: '2026-03-01T00:00:00.000Z' }];

        const sorted = merge(whispers, battles).sort((a, b) =>
            new Date(b.realDate).getTime() - new Date(a.realDate).getTime());
        expect(sorted.map(r => r.id)).toEqual(['b2', 'w1', 'b1']);
    });

    it('matches the BATTLE type filter and excludes whisper sections', () => {
        writeLegacy('42', [makeRecord()]);
        const battles = getBattleReportsForPlayer('42', userDataDir);
        const whispers = [{ id: 'w1', section: 'WORLD', gameDateTotalDays: 100, realDate: '2026-01-01T00:00:00.000Z' }];
        const merged = merge(whispers, battles);

        const battleOnly = merged.filter(r => r.section === 'BATTLE');
        expect(battleOnly.map(r => r.id)).toEqual(['battle-1']);

        const worldOnly = merged.filter(r => r.section === 'WORLD');
        expect(worldOnly.map(r => r.id)).toEqual(['w1']);
    });
});
