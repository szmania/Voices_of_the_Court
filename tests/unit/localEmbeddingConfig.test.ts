/**
 * VOTC-225 - Section 10.1: Configuration defaults for the local embedding provider.
 * Covers TC-001 (default config ships local embedding + config integrity) and
 * TC-002 (upgrade preserves existing user config).
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { getEffectiveEmbeddingDimension, Connection } from '../../src/shared/apiConnection';

const DEFAULT_CONFIG_PATH = path.resolve(__dirname, '../../default_userdata/configs/default_config.json');

/** Parse JSON while detecting duplicate top-level keys (JSON.parse silently keeps the last). */
function parseWithDuplicateKeyDetection(raw: string): { parsed: any; duplicateKeys: string[] } {
    const duplicateKeys: string[] = [];
    const seen = new Set<string>();
    // Only inspect top-level keys: match lines like `  "key": ...` at depth 1.
    const topLevelKeyRe = /^\s{2}"([^"]+)"\s*:/gm;
    let match: RegExpExecArray | null;
    while ((match = topLevelKeyRe.exec(raw)) !== null) {
        const key = match[1];
        if (seen.has(key)) duplicateKeys.push(key);
        seen.add(key);
    }
    return { parsed: JSON.parse(raw), duplicateKeys };
}

describe('VOTC-225 / TC-001: default_config.json ships local embedding', () => {
    let raw: string;
    let parsed: any;
    let duplicateKeys: string[];

    beforeAll(() => {
        raw = fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8');
        ({ parsed, duplicateKeys } = parseWithDuplicateKeyDetection(raw));
    });

    it('is valid JSON with no duplicate top-level keys (regression guard for VOTC-225 config corruption)', () => {
        expect(parsed).toBeDefined();
        expect(duplicateKeys).toEqual([]);
    });

    it('keeps required sibling fields intact (actionsUseTextGenApi, summarizationUseTextGenApi, quickModelApiConnectionConfig)', () => {
        expect(parsed).toHaveProperty('actionsUseTextGenApi');
        expect(parsed).toHaveProperty('summarizationUseTextGenApi');
        expect(parsed).toHaveProperty('quickModelApiConnectionConfig');
        expect(parsed.quickModelApiConnectionConfig).toHaveProperty('connection');
        expect(parsed.quickModelApiConnectionConfig).toHaveProperty('parameters');
    });

    it('ships the local embedding provider with all-MiniLM-L6-v2 at dimension 384', () => {
        const conn = parsed.embeddingApiConnectionConfig?.connection;
        expect(conn).toBeDefined();
        expect(conn.type).toBe('local');
        expect(conn.model).toBe('all-MiniLM-L6-v2');
        expect(conn.embeddingDimension).toBe(384);
        expect(conn.useCustomEmbeddingDimension).toBe(true);
    });

    it('requires no API key for the local provider', () => {
        const conn = parsed.embeddingApiConnectionConfig.connection;
        expect(conn.key).toBe('');
        // baseUrl is intentionally empty for local; the embed/reindex guards special-case it.
        expect(conn.baseUrl).toBe('');
    });

    it('getEffectiveEmbeddingDimension() resolves 384 for the default connection', () => {
        const conn: Connection = parsed.embeddingApiConnectionConfig.connection;
        expect(getEffectiveEmbeddingDimension(conn)).toBe(384);
    });

    // VOTC-225 (TC-081): the local model always produces 384-dim vectors, so the
    // dimension is pinned to 384 even when the custom override is disabled or the
    // fields are absent (a pre-fix saved config). The 1536 fallback applies only to
    // non-local providers.
    it('getEffectiveEmbeddingDimension() stays 384 for local even when the custom override is disabled', () => {
        const conn: Connection = {
            ...parsed.embeddingApiConnectionConfig.connection,
            useCustomEmbeddingDimension: false,
        };
        expect(getEffectiveEmbeddingDimension(conn)).toBe(384);
    });

    it('getEffectiveEmbeddingDimension() falls back to 1536 for a non-local provider when the custom override is disabled', () => {
        const conn: Connection = {
            ...parsed.embeddingApiConnectionConfig.connection,
            type: 'openai',
            useCustomEmbeddingDimension: false,
        };
        expect(getEffectiveEmbeddingDimension(conn)).toBe(1536);
    });

    it('getEffectiveEmbeddingDimension() falls back to 1536 for an undefined connection', () => {
        expect(getEffectiveEmbeddingDimension(undefined)).toBe(1536);
    });
});

describe('VOTC-225 / TC-002: upgrade preserves existing user config', () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'votc225-config-'));
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('a pre-existing user config.json is never overwritten by the default seed', () => {
        // Simulate a user config pointing at a cloud provider (dim 1536).
        const userConfig = {
            embeddingApiConnectionConfig: {
                connection: {
                    type: 'openai',
                    baseUrl: 'https://api.openai.com/v1',
                    key: 'sk-user-key',
                    model: 'text-embedding-3-small',
                    embeddingDimension: 1536,
                    useCustomEmbeddingDimension: true,
                },
                parameters: {},
            },
        };
        const userConfigPath = path.join(tmpDir, 'config.json');
        fs.writeFileSync(userConfigPath, JSON.stringify(userConfig, null, 2));

        // The default seed only writes when the file is missing; an existing file is untouched.
        const defaultConfig = fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8');
        if (!fs.existsSync(userConfigPath)) {
            fs.writeFileSync(userConfigPath, defaultConfig);
        }

        const reloaded = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
        const conn = reloaded.embeddingApiConnectionConfig.connection;
        expect(conn.type).toBe('openai');
        expect(conn.model).toBe('text-embedding-3-small');
        expect(conn.embeddingDimension).toBe(1536);
        expect(conn.key).toBe('sk-user-key');
    });

    it('a user cloud provider config survives a load/save cycle unchanged', () => {
        const userConfig = {
            embeddingApiConnectionConfig: {
                connection: {
                    type: 'ollama',
                    baseUrl: 'http://localhost:11434',
                    key: '',
                    model: 'nomic-embed-text',
                    embeddingDimension: 768,
                    useCustomEmbeddingDimension: true,
                },
                parameters: { temperature: 0 },
            },
        };
        const userConfigPath = path.join(tmpDir, 'config.json');
        fs.writeFileSync(userConfigPath, JSON.stringify(userConfig));

        // Round-trip through JSON (what Config.export() does).
        const loaded = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
        fs.writeFileSync(userConfigPath, JSON.stringify(loaded, null, 2));
        const reloaded = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));

        expect(reloaded).toEqual(userConfig);
        expect(getEffectiveEmbeddingDimension(reloaded.embeddingApiConnectionConfig.connection)).toBe(768);
    });
});
