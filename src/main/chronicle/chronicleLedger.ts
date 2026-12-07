import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import { parseCampaignId, buildIdentityFromParts, CampaignIdentityError } from '../../shared/gameData/CampaignIdentity.js';

/**
 * Read-only ledger projection of chronicle entries into the Whispers/Reports
 * tab's card shape. Mirrors the battle-report dir-scan pattern
 * (battleReportHistory.ts): enumerate every campaign dir holding the player's
 * chronicle store and merge the results.
 *
 * Deliberately a thin entries.json reader rather than ChronicleStore:
 * queryVisibleEntries' branch-visibility check hides entries that carry a
 * timeline node when no registry/currentNodeId is available (the dir scan has
 * no live game context), which would blank the ledger. The ledger view shows
 * all stored entries; branch-aware filtering remains a ChronicleWindow
 * capability.
 */

/** Whisper-card-compatible projection of a chronicle entry. */
export interface ChronicleWhisperRecord {
    id: string;
    playerId: string;
    section: 'CHRONICLE';
    sectionLabel: string;
    cadenceDays: number;
    gameDateTotalDays: number;
    gameDate: string;
    realDate: string;
    text: string;
}

/**
 * Union of every player id that has chronicle data across all campaign-scoped
 * stores. Used by the get-whisper-players handler so players that only have
 * chronicle entries still appear in the Dispatches & Whispers tab.
 */
export function getChroniclePlayerIds(userDataDir: string = app.getPath('userData')): { id: string }[] {
    const seen = new Set<string>();
    const result: { id: string }[] = [];
    const campaignsDir = path.join(userDataDir, 'votc_data', 'campaigns');
    if (!fs.existsSync(campaignsDir)) return result;

    try {
        for (const campaign of fs.readdirSync(campaignsDir, { withFileTypes: true })) {
            if (!campaign.isDirectory()) continue;
            // A malformed campaign dir name is not a campaign store; skip it so
            // a stray directory never pollutes the player dropdown.
            try {
                parseCampaignId(campaign.name);
            } catch (e) {
                console.warn(`Skipping non-campaign directory "${campaign.name}" in chronicle player scan: ${e instanceof Error ? e.message : e}`);
                continue;
            }
            const playersDir = path.join(campaignsDir, campaign.name, 'players');
            if (!fs.existsSync(playersDir)) continue;
            for (const player of fs.readdirSync(playersDir, { withFileTypes: true })) {
                if (!player.isDirectory()) continue;
                if (fs.existsSync(path.join(playersDir, player.name, 'chronicle', 'entries.json'))) {
                    if (!seen.has(player.name)) {
                        seen.add(player.name);
                        result.push({ id: player.name });
                    }
                }
            }
        }
    } catch (e) {
        console.error('Error scanning campaigns for chronicle player ids:', e);
    }

    return result;
}

/**
 * Maps a raw chronicle entry to the whisper-card shape. Returns null for
 * invalid input. Pure function so it can be unit-tested in isolation.
 */
export function mapChronicleEntryToWhisperRecord(
    entry: any,
    campaignId: string,
    playerId: string
): ChronicleWhisperRecord | null {
    if (!entry || typeof entry !== 'object') return null;
    if (typeof entry.id !== 'string' || entry.id.length === 0) return null;

    const periodEnd = entry.periodEnd as { totalDays?: unknown; display?: unknown } | undefined;
    // The thin reader reads unvalidated JSON, so the date fields are re-checked
    // here: an entry without a usable periodEnd cannot be placed on the ledger.
    if (!periodEnd || typeof periodEnd !== 'object'
        || typeof periodEnd.totalDays !== 'number' || !Number.isFinite(periodEnd.totalDays)
        || typeof periodEnd.display !== 'string') {
        return null;
    }

    return {
        id: `${campaignId}:${entry.id}`,
        playerId: String(playerId),
        section: 'CHRONICLE',
        sectionLabel: 'Court Chronicle',
        cadenceDays: 0,
        gameDateTotalDays: periodEnd.totalDays,
        gameDate: periodEnd.display,
        realDate: typeof entry.generatedAt === 'string' ? entry.generatedAt : '',
        // Empty-status entries carry no narrative content; the title is the fallback text.
        text: (typeof entry.content === 'string' && entry.content) || (typeof entry.title === 'string' ? entry.title : '')
    };
}

/**
 * Loads all chronicle entries for a given player from every campaign-scoped
 * store, mapped to the whisper-card shape. Fail-soft per campaign: a corrupt
 * store or malformed campaign dir name skips that campaign and never breaks
 * the whole IPC response.
 */
export function getChronicleEntriesForPlayer(
    playerId: string,
    userDataDir: string = app.getPath('userData')
): ChronicleWhisperRecord[] {
    const records: ChronicleWhisperRecord[] = [];
    const seenIds = new Set<string>();
    const campaignsDir = path.join(userDataDir, 'votc_data', 'campaigns');
    if (!fs.existsSync(campaignsDir)) return records;

    try {
        for (const campaign of fs.readdirSync(campaignsDir, { withFileTypes: true })) {
            if (!campaign.isDirectory()) continue;
            const entriesPath = path.join(campaignsDir, campaign.name, 'players', playerId, 'chronicle', 'entries.json');
            if (!fs.existsSync(entriesPath)) continue;
            try {
                // Validate the campaign dir name so the identity is consistent
                // with the rest of the campaign-scoped stores.
                const parts = parseCampaignId(campaign.name);
                buildIdentityFromParts(parts, playerId);

                const parsed = JSON.parse(fs.readFileSync(entriesPath, 'utf-8'));
                const entries = (parsed as { entries?: unknown })?.entries;
                if (!Array.isArray(entries)) continue;
                for (const raw of entries) {
                    const mapped = mapChronicleEntryToWhisperRecord(raw, campaign.name, playerId);
                    if (!mapped || seenIds.has(mapped.id)) continue;
                    seenIds.add(mapped.id);
                    records.push(mapped);
                }
            } catch (e) {
                // CampaignIdentityError (malformed dir name) or a corrupt store:
                // skip this campaign, keep the rest of the ledger.
                if (e instanceof CampaignIdentityError) {
                    console.warn(`Skipping chronicle store with malformed campaign dir "${campaign.name}": ${e.message}`);
                } else {
                    console.error(`Error reading chronicle entries at ${entriesPath}:`, e);
                }
            }
        }
    } catch (e) {
        console.error('Error scanning campaigns for chronicle entries:', e);
    }

    return records;
}
