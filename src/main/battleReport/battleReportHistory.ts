import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import type { CampaignPlayerIdentity } from '../../shared/gameData/CampaignIdentity.js';
import { battleReportHistoryPath } from '../campaignDataPaths.js';
import { updateJsonArrayAtomic } from '../history/historyAtomicJson.js';
import { captureHistoryCharacterSnapshots } from '../history/historyCharacterSnapshots.js';
import type { BattleReportHistoryRecordV1, HistoryCharacterRole } from '../history/historyRecordTypes.js';
import type { Ck3GameDate } from '../../shared/gameData/gameDate.js';
import type { GameData } from '../../shared/gameData/GameData.js';
import { resolveBattleReportGameDate } from './battleReportGameDate.js';
import type { BattleReportData } from './BattleReportGenerator.js';

/**
 * Persists a schema v1 battle report record using the shared atomic array
 * update, following the saveIncomingLetterHistory pattern. Fail-closed: an
 * existing corrupt file aborts the write instead of being replaced.
 *
 * Idempotent on `sourceRecordId` (the generator's deterministic battle
 * signature). Update-by-id semantics: when a record with the same
 * `sourceRecordId` already exists, it is replaced in place so
 * `generationStatus`/`content` can advance from 'fallback' to 'generated'.
 *
 * Errors propagate to the caller, which owns user-facing feedback.
 */
export async function saveBattleReportHistory(
    record: BattleReportHistoryRecordV1,
    identity: CampaignPlayerIdentity
): Promise<void> {
    // Route to the campaign-scoped file using the identity captured at
    // operation start by the caller. Do NOT re-resolve here.
    const filePath = battleReportHistoryPath(app.getPath('userData'), identity);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    await updateJsonArrayAtomic<unknown>(
        filePath,
        (value) => {
            if (!Array.isArray(value)) {
                throw new Error('existing battle report history file is not an array');
            }
            return value;
        },
        (records) => {
            const existingIndex = records.findIndex(
                (existing) => (existing as { sourceRecordId?: unknown } | null)?.sourceRecordId === record.sourceRecordId
            );
            if (existingIndex !== -1) {
                // Update-by-id: replace the matching record so generationStatus
                // and content can advance (fallback -> generated).
                const updated = [...records];
                updated[existingIndex] = record;
                console.log(`Battle report history updated in place: ${record.sourceRecordId}`);
                return updated;
            }
            return [...records, record];
        }
    );
    console.log(`Battle report history saved: ${filePath}`);
}

export interface BuildBattleReportHistoryRecordInput {
    battleData: BattleReportData;
    gameData: GameData | undefined;
    identity: CampaignPlayerIdentity;
    /** Timeline anchor of the current context; nodeId must be non-empty. */
    timeline: { nodeId: string; parentId?: string; checkpointEpoch: number };
    content: string;
    generationStatus: 'fallback' | 'generated';
    /** Deterministic battle signature; doubles as the idempotency key. */
    sourceRecordId: string;
}

const NOTABLE_ROLE_BY_TYPE: Record<string, HistoryCharacterRole> = {
    slain_loser_side: 'battle_notable_slain_loser_side',
    slain_winner_side: 'battle_notable_slain_winner_side',
    captured_loser_side: 'battle_notable_captured_loser_side'
};

/**
 * Maps the generator's parsed battle block to a validator-passing
 * `BattleReportHistoryRecordV1`. Battle log references are captured as
 * `reference_allowed` snapshots (full snapshot when the character is present
 * in the current GameData, id/name reference otherwise).
 */
export function buildBattleReportHistoryRecord(input: BuildBattleReportHistoryRecordInput): BattleReportHistoryRecordV1 {
    const { battleData, gameData, identity, timeline, content, generationStatus, sourceRecordId } = input;
    const gameDate = resolveBattleReportGameDate(battleData.date, gameData?.gameDate);
    if (!gameDate) {
        throw new Error('battle report history record requires a resolvable gameDate');
    }

    const capturedAt = new Date().toISOString();
    const lookup = (id: string) => gameData?.characters.get(Number(id)) ?? null;
    const characters = captureHistoryCharacterSnapshots([
        {
            characterId: battleData.playerId || null,
            displayName: lookup(battleData.playerId)?.shortName ?? (battleData.playerId ? `character_${battleData.playerId}` : 'unknown player'),
            roles: ['player'],
            character: lookup(battleData.playerId),
            capturedAt,
            capturedGameDate: gameDate,
            completeness: 'reference_allowed'
        },
        {
            characterId: battleData.winnerId || null,
            displayName: lookup(battleData.winnerId)?.shortName ?? battleData.winnerName ?? 'unknown',
            roles: ['battle_winner'],
            character: lookup(battleData.winnerId),
            capturedAt,
            capturedGameDate: gameDate,
            completeness: 'reference_allowed'
        },
        {
            characterId: battleData.loserId || null,
            displayName: lookup(battleData.loserId)?.shortName ?? battleData.loserName ?? 'unknown',
            roles: ['battle_loser'],
            character: lookup(battleData.loserId),
            capturedAt,
            capturedGameDate: gameDate,
            completeness: 'reference_allowed'
        },
        ...battleData.commanders.map(commander => ({
            characterId: commander.id || null,
            displayName: lookup(commander.id)?.shortName ?? commander.name ?? 'unknown',
            roles: [commander.side === 'winner' ? 'battle_commander_winner' : 'battle_commander_loser'] as HistoryCharacterRole[],
            character: lookup(commander.id),
            capturedAt,
            capturedGameDate: gameDate,
            completeness: 'reference_allowed' as const
        })),
        ...battleData.notableCharacters.map(notable => ({
            characterId: notable.id || null,
            displayName: lookup(notable.id)?.shortName ?? notable.name ?? 'unknown',
            roles: [NOTABLE_ROLE_BY_TYPE[notable.type] ?? 'battle_notable_slain_loser_side'] as HistoryCharacterRole[],
            character: lookup(notable.id),
            capturedAt,
            capturedGameDate: gameDate,
            completeness: 'reference_allowed' as const
        }))
    ]);

    const anchor = {
        campaignId: identity.campaignId,
        playerId: identity.playerId,
        votcCheckpointEpoch: timeline.checkpointEpoch,
        votcTimelineNodeId: timeline.nodeId,
        ...(timeline.parentId ? { votcTimelineParentId: timeline.parentId } : {})
    };

    return {
        schemaVersion: 1,
        sourceRecordId,
        kind: 'battle_report',
        createdAt: capturedAt,
        gameDate,
        displayDate: gameDate.display || battleData.date || '',
        anchor,
        characters,
        votcCheckpointEpoch: anchor.votcCheckpointEpoch,
        votcTimelineNodeId: anchor.votcTimelineNodeId,
        ...(anchor.votcTimelineParentId ? { votcTimelineParentId: anchor.votcTimelineParentId } : {}),
        id: sourceRecordId,
        dedupKey: sourceRecordId,
        location: battleData.location || 'unknown',
        ...(battleData.terrain ? { terrain: battleData.terrain } : {}),
        ...(battleData.winter ? { winter: battleData.winter } : {}),
        ...(battleData.result ? { result: battleData.result } : {}),
        ...(battleData.winningSide ? { winningSide: battleData.winningSide } : {}),
        winnerId: battleData.winnerId || 'unknown',
        winnerName: battleData.winnerName || 'unknown',
        loserId: battleData.loserId || 'unknown',
        loserName: battleData.loserName || 'unknown',
        sideResults: [],
        commanders: battleData.commanders.map(commander => ({ side: commander.side, id: commander.id || 'unknown', name: commander.name || 'unknown' })),
        notableCharacters: battleData.notableCharacters.map(notable => ({ type: notable.type, id: notable.id || 'unknown', name: notable.name || 'unknown' })),
        tags: Array.from(battleData.tags),
        content,
        generationStatus
    };
}

/**
 * Union of every player id that has dispatch data (whispers or battle
 * reports) across the whisper dir scan, the legacy flat battle report store,
 * and the campaign-scoped stores. Used by the get-whisper-players handler so
 * the Dispatches & Whispers tab lists players that only have battle reports.
 */
export function getDispatchPlayerIds(userDataDir: string = app.getPath('userData')): { id: string }[] {
    const seen = new Set<string>();
    const result: { id: string }[] = [];
    const push = (id: string) => {
        if (id && !seen.has(id)) {
            seen.add(id);
            result.push({ id });
        }
    };

    const votcDataDir = path.join(userDataDir, 'votc_data');

    const whispersDir = path.join(votcDataDir, 'whisper_history');
    if (fs.existsSync(whispersDir)) {
        for (const entry of fs.readdirSync(whispersDir, { withFileTypes: true })) {
            if (entry.isDirectory()) push(entry.name);
        }
    }

    const legacyDir = path.join(votcDataDir, 'battle_report_history');
    if (fs.existsSync(legacyDir)) {
        for (const file of fs.readdirSync(legacyDir)) {
            const match = file.match(/^player_(.+)\.json$/);
            if (match) push(match[1]);
        }
    }

    const campaignsDir = path.join(votcDataDir, 'campaigns');
    if (fs.existsSync(campaignsDir)) {
        for (const campaign of fs.readdirSync(campaignsDir, { withFileTypes: true })) {
            if (!campaign.isDirectory()) continue;
            const playersDir = path.join(campaignsDir, campaign.name, 'players');
            if (!fs.existsSync(playersDir)) continue;
            for (const player of fs.readdirSync(playersDir, { withFileTypes: true })) {
                if (!player.isDirectory()) continue;
                if (fs.existsSync(path.join(playersDir, player.name, 'battle_report_history.json'))) {
                    push(player.name);
                }
            }
        }
    }

    return result;
}
