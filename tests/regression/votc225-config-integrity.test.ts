/**
 * VOTC-225 - Section 10.7 / TC-062: Config integrity regression tests.
 *
 * qa_tester found default_config.json shipped with DUPLICATE
 * embeddingApiConnectionConfig keys (JSON.parse silently keeps the last one,
 * so one block was dropped) and with required sibling fields removed
 * (actionsUseTextGenApi / summarizationUseTextGenApi / quickModelApiConnectionConfig).
 *
 * These tests pin:
 *   - default_config.json parses with NO duplicate top-level keys (a raw-text
 *     scan, because JSON.parse silently hides duplicates)
 *   - the local embedding block resolves to 384 via getEffectiveEmbeddingDimension
 *   - required sibling fields are present so consumers don't crash/mislead
 *   - a consumer config WITHOUT those fields still loads safely (field-removal
 *     tolerance, matching Config.ts's constructor fallbacks)
 *   - Config load/save round-trip never duplicates or drops the embedding block
 *   - the apiSelector 'local' preset saves the dimension fields (TC-081 root-cause
 *     guard: without them getEffectiveEmbeddingDimension falls back to 1536 and
 *     re-index at the local model's 384 dims throws SqliteError)
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

const DEFAULT_CONFIG_PATH = path.join(__dirname, '..', '..', 'default_userdata', 'configs', 'default_config.json');

/** Parse while detecting duplicate keys the way JSON.parse silently hides them. */
function parseWithDuplicateTracking(raw: string): { obj: any; duplicateKeys: string[] } {
    const duplicateKeys: string[] = [];
    const seen = new Set<string>();
    // Match "key": at EXACTLY one indent level inside the root object.
    // The indent unit differs by writer: default_config.json uses 2 spaces,
    // Config.export() uses one tab. Matching "at least 2 whitespace" would also
    // catch nested keys and report false duplicates.
    for (const m of raw.matchAll(/^(?: {2}|\t)"([A-Za-z0-9_]+)"\s*:/gm)) {
        if (seen.has(m[1])) duplicateKeys.push(m[1]);
        seen.add(m[1]);
    }
    return { obj: JSON.parse(raw), duplicateKeys };
}

function readDefaultConfig(): { obj: any; duplicateKeys: string[]; raw: string } {
    const raw = fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8');
    const { obj, duplicateKeys } = parseWithDuplicateTracking(raw);
    return { obj, duplicateKeys, raw };
}

describe('VOTC-225 / TC-062: default_config.json integrity', () => {
    it('parses as valid JSON with NO duplicate top-level keys', () => {
        const { obj, duplicateKeys } = readDefaultConfig();
        expect(obj).toBeDefined();
        // A duplicated embeddingApiConnectionConfig silently drops one block.
        expect(duplicateKeys).toEqual([]);
    });

    it('ships the local embedding default resolving to 384 dimensions', () => {
        const { getEffectiveEmbeddingDimension } = require('../../src/shared/apiConnection');
        const { obj } = readDefaultConfig();
        const conn = obj.embeddingApiConnectionConfig?.connection;
        expect(conn.type).toBe('local');
        expect(conn.model).toBe('all-MiniLM-L6-v2');
        expect(conn.embeddingDimension).toBe(384);
        expect(conn.useCustomEmbeddingDimension).toBe(true);
        // No API key required for the local provider.
        expect(conn.key === '' || conn.key === undefined).toBe(true);
        expect(getEffectiveEmbeddingDimension(conn)).toBe(384);
    });

    it('keeps the required sibling fields consumers read (VOTC-225 blocker regression)', () => {
        const { obj } = readDefaultConfig();
        // Removed fields would crash or silently mislead these consumers.
        expect(typeof obj.actionsUseTextGenApi).toBe('boolean');
        expect(typeof obj.summarizationUseTextGenApi).toBe('boolean');
        expect(obj.quickModelApiConnectionConfig).toBeDefined();
        expect(obj.quickModelApiConnectionConfig.connection).toBeDefined();
        expect(typeof obj.quickModelApiConnectionConfig.connection.type).toBe('string');
    });

    it('loads a consumer config WITHOUT the removed fields without crashing (field-removal tolerance)', () => {
        // Consumers read these via Config; simulate an old config that never had them.
        const configWithoutFields: any = {
            language: 'en',
            embeddingApiConnectionConfig: {
                connection: { type: 'local', baseUrl: '', key: '', model: 'all-MiniLM-L6-v2', embeddingDimension: 384, useCustomEmbeddingDimension: true },
                parameters: {},
            },
        };
        expect(configWithoutFields.actionsUseTextGenApi).toBeUndefined();
        expect(configWithoutFields.quickModelApiConnectionConfig).toBeUndefined();
        // The embedding consumer must still resolve correctly in their absence.
        const { getEffectiveEmbeddingDimension } = require('../../src/shared/apiConnection');
        expect(getEffectiveEmbeddingDimension(configWithoutFields.embeddingApiConnectionConfig.connection)).toBe(384);
        // JSON round-trip keeps everything intact.
        const roundTripped = JSON.parse(JSON.stringify(configWithoutFields));
        expect(getEffectiveEmbeddingDimension(roundTripped.embeddingApiConnectionConfig.connection)).toBe(384);
    });

    it('the apiSelector local preset carries the dimension fields (TC-081 root-cause guard)', () => {
        // TC-081: apiSelector.ts's 'local' preset saved a connection WITHOUT
        // embeddingDimension/useCustomEmbeddingDimension, so re-index targeted
        // 1536 and crashed on 384-dim vectors. The preset text must set them.
        const selectorSource = fs.readFileSync(
            path.join(__dirname, '..', '..', 'src', 'configWindow', 'components', 'apiSelector.ts'),
            'utf8'
        );
        // Scan the send payloads for the 'local' preset: it must appear with the
        // dimension fields directly inside the SAME config-change-nested payload
        // (the openai_chatgpt preset also sends config-change-nested, so anchor on
        // type:'local' ... useCustomEmbeddingDimension within one payload).
        const payloadStarts = [...selectorSource.matchAll(/config-change-nested/g)].map(m => m.index!);
        const localPayload = payloadStarts
            .map(i => selectorSource.slice(i, i + 600))
            .find(chunk => /type:\s*'local'/.test(chunk));
        const preset = localPayload || '';
        // A null match (regression re-appeared) must FAIL with a clear signal,
        // not silently pass on an empty string.
        expect(preset).not.toBe('');
        expect(preset).toContain('embeddingDimension');
        expect(preset).toMatch(/embeddingDimension:\s*384/);
        expect(preset).toMatch(/useCustomEmbeddingDimension:\s*true/);
    });
});
describe('VOTC-225 / TC-081: local embedding dimension resolution guard', () => {
    it('resolves 384 for a LEGACY local config saved without the dimension fields (TC-081 root cause)', () => {
        // Users who selected 'local' while the apiSelector preset was broken saved a
        // connection with NO embeddingDimension/useCustomEmbeddingDimension. Re-index
        // for them must still target the local model's native 384 - never the 1536
        // fallback that built a FLOAT[1536] vec0 index and crashed on 384-dim inserts.
        const { getEffectiveEmbeddingDimension } = require('../../src/shared/apiConnection');
        const legacyLocalConfig: any = { type: 'local', baseUrl: '', key: '', model: 'all-MiniLM-L6-v2' };
        expect(getEffectiveEmbeddingDimension(legacyLocalConfig)).toBe(384);
    });

    it('local type wins over stale fields; cloud custom-dimension behavior is unchanged', () => {
        const { getEffectiveEmbeddingDimension } = require('../../src/shared/apiConnection');
        // Stale/contradictory fields on a local config must not reintroduce 1536.
        expect(getEffectiveEmbeddingDimension({ type: 'local', embeddingDimension: 1536, useCustomEmbeddingDimension: false } as any)).toBe(384);
        expect(getEffectiveEmbeddingDimension({ type: 'local', embeddingDimension: 999, useCustomEmbeddingDimension: true } as any)).toBe(384);
        // Cloud providers keep the pre-VOTC-225 contract: custom override honored, default 1536.
        expect(getEffectiveEmbeddingDimension({ type: 'openai', embeddingDimension: 3072, useCustomEmbeddingDimension: true } as any)).toBe(3072);
        expect(getEffectiveEmbeddingDimension({ type: 'openai' } as any)).toBe(1536);
    });
});


describe('VOTC-225 / TC-062: Config round-trip integrity', () => {
    it('Config load + export never duplicates or drops the embedding block', () => {
        const electron = require('electron');
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-cfg-'));
        const votcData = path.join(tmpRoot, 'votc_data');
        const configsDir = path.join(votcData, 'configs');
        fs.mkdirSync(configsDir, { recursive: true });
        (electron.app.getPath as jest.Mock).mockReturnValue(tmpRoot);

        // Seed with the shipped default (as app.on('ready') does on first run).
        const { obj: defaults } = readDefaultConfig();
        const configPath = path.join(configsDir, 'config.json');
        fs.writeFileSync(configPath, JSON.stringify(defaults, null, '\t'));

        const { Config } = require('../../src/shared/Config');
        const config = new Config(configPath);
        config.export();

        const { obj: reloaded, duplicateKeys } = parseWithDuplicateTracking(fs.readFileSync(configPath, 'utf8'));
        expect(duplicateKeys).toEqual([]);
        expect(reloaded.embeddingApiConnectionConfig.connection.type).toBe('local');
        expect(reloaded.embeddingApiConnectionConfig.connection.embeddingDimension).toBe(384);
        // Sibling fields survive the round-trip.
        expect(typeof reloaded.actionsUseTextGenApi).toBe('boolean');
        expect(reloaded.quickModelApiConnectionConfig).toBeDefined();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    });
});

/**
 * TC-062 consumer exercises (qa_engineer supplement): the describes above pin
 * field PRESENCE in default_config.json; these pin that the REAL consumers
 * (chronicle summarization, letter actions, and Conversation.loadConfig wiring
 * for summarization/actions/quick-model) behave correctly both WITH the fields
 * (shipped default) and WITHOUT them (a legacy config that never had them) —
 * no crashes, no incorrect fallbacks.
 */
describe('VOTC-225 / TC-062: real consumers exercise the config with and without the removed fields', () => {
    const MODEL_TEXTGEN = 'votc-tc062-textgen';
    const MODEL_SUMM = 'votc-tc062-summ';
    const MODEL_ACTIONS = 'votc-tc062-actions';
    const MODEL_QUICK = 'votc-tc062-quick';

    const player2Conn = (model: string): any => ({
        type: 'player2', baseUrl: '', key: '', model,
        forceInstruct: false, overwriteContext: false, customContext: 12000,
    });

    /** Write the shipped default (with a distinct model per block so it is
     *  observable WHICH connection each consumer picked) to a temp file,
     *  optionally deleting the three TC-062 fields to simulate a legacy config. */
    function writeConfigFile(removeFields: boolean): { dir: string; configPath: string } {
        const { obj: defaults } = readDefaultConfig();
        defaults.textGenerationApiConnectionConfig.connection.model = MODEL_TEXTGEN;
        defaults.summarizationApiConnectionConfig.connection.model = MODEL_SUMM;
        defaults.actionsApiConnectionConfig.connection.model = MODEL_ACTIONS;
        defaults.quickModelApiConnectionConfig.connection.model = MODEL_QUICK;
        if (removeFields) {
            delete defaults.summarizationUseTextGenApi;
            delete defaults.actionsUseTextGenApi;
            delete defaults.quickModelApiConnectionConfig;
        }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-tc062-'));
        fs.mkdirSync(path.join(dir, 'configs'), { recursive: true });
        const configPath = path.join(dir, 'configs', 'config.json');
        fs.writeFileSync(configPath, JSON.stringify(defaults, null, '\t'));
        return { dir, configPath };
    }

    it('chronicle summarization consumer: field present -> text-gen connection; field absent -> dedicated summarization connection (legacy fallback, no crash)', () => {
        const { createChronicleSummarizationConnection } = require('../../src/main/chronicle/ChronicleGenerator');
        const base = { chroniclePrompt: '', chronicleOutputMaxTokens: 1000, summarizationParameters: { temperature: 0.5 } };
        // WITH the field (shipped default: true) -> shares the text-generation connection.
        const withField = createChronicleSummarizationConnection({
            ...base,
            summarizationUseTextGenApi: true,
            textGenerationApiConnectionConfig: { connection: player2Conn(MODEL_TEXTGEN), parameters: {} },
            summarizationApiConnectionConfig: { connection: player2Conn(MODEL_SUMM), parameters: {} },
        } as any);
        expect(withField.model).toBe(MODEL_TEXTGEN);
        // WITHOUT the field (old config that never had it) -> the dedicated
        // summarization connection (pre-VOTC-225 behavior). No crash, no misdirection.
        const withoutField = createChronicleSummarizationConnection({
            ...base,
            summarizationApiConnectionConfig: { connection: player2Conn(MODEL_SUMM), parameters: {} },
        } as any);
        expect(withoutField.model).toBe(MODEL_SUMM);
    });

    it('letter actions consumer: field present -> text-gen connection; field absent -> dedicated actions connection (no crash)', () => {
        const { LetterReplyGenerator } = require('../../src/main/letter/LetterReplyGenerator');
        const makeConfig = (actionsUseTextGenApi?: boolean): any => ({
            textGenerationApiConnectionConfig: { connection: player2Conn(MODEL_TEXTGEN), parameters: { temperature: 0.8 } },
            actionsApiConnectionConfig: { connection: player2Conn(MODEL_ACTIONS), parameters: { temperature: 0.5 } },
            ...(actionsUseTextGenApi === undefined ? {} : { actionsUseTextGenApi }),
        });
        const withField: any = new LetterReplyGenerator(makeConfig(true), 'unused-path', null);
        expect(withField.actionsApiConnection.model).toBe(MODEL_TEXTGEN);
        const withoutField: any = new LetterReplyGenerator(makeConfig(), 'unused-path', null);
        expect(withoutField.actionsApiConnection.model).toBe(MODEL_ACTIONS);
    });

    it('conversation loadConfig WITH the fields: summarization/actions/quick-model all share the text-generation connection', async () => {
        const { Conversation } = require('../../src/main/conversation/Conversation');
        const { Config } = require('../../src/shared/Config');
        const { dir, configPath } = writeConfigFile(false);
        try {
            const config = new Config(configPath);
            // Exercise the real loadConfig() wiring without the heavy constructor:
            // loadConfig only reads config/votcDataPath/encoder off `this`.
            const conv: any = Object.create(Conversation.prototype);
            conv.config = config;
            conv.votcDataPath = dir;
            conv.encoder = null;
            await conv.loadConfig();
            // Shipped default has all three flags true -> every shared consumer
            // must target the text-generation connection.
            expect(conv.summarizationApiConnection.model).toBe(MODEL_TEXTGEN);
            expect(conv.actionsApiConnection.model).toBe(MODEL_TEXTGEN);
            expect(conv.quickModelApiConnection.model).toBe(MODEL_TEXTGEN);
            expect(conv.embeddingApiConnection).toBeDefined();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('conversation loadConfig WITHOUT the fields: dedicated summarization/actions connections, graceful quick-model fallback, no crash', async () => {
        const { Conversation } = require('../../src/main/conversation/Conversation');
        const { Config } = require('../../src/shared/Config');
        const { dir, configPath } = writeConfigFile(true);
        try {
            const config = new Config(configPath);
            expect(config.summarizationUseTextGenApi).toBeUndefined();
            expect(config.actionsUseTextGenApi).toBeUndefined();
            expect(config.quickModelApiConnectionConfig).toBeUndefined();
            const conv: any = Object.create(Conversation.prototype);
            conv.config = config;
            conv.votcDataPath = dir;
            conv.encoder = null;
            await conv.loadConfig();
            // Legacy behavior: with the flags absent the dedicated connections are used.
            expect(conv.summarizationApiConnection.model).toBe(MODEL_SUMM);
            expect(conv.actionsApiConnection.model).toBe(MODEL_ACTIONS);
            // quickModelUseTextGenApi is NOT one of the removed fields and stays true:
            // the quick model shares the text-generation connection, and loadConfig
            // auto-creates the missing quickModelApiConnectionConfig block (no crash).
            expect(conv.quickModelApiConnection.model).toBe(MODEL_TEXTGEN);
            expect(config.quickModelApiConnectionConfig).toBeDefined();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
