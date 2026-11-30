/**
 * Unit tests proving the battle-report generator consumes the new
 * 'battleReportPrompt' key through the existing prompt-resolution machinery
 * (plan item 1.4: "battle generation uses the edited prompt").
 *
 * getEffectivePrompts merges the locale default prompts with the active custom
 * preset, so a user edit saved via the preset system must reach the generator
 * without any renderer code change.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('electron', () => ({ app: { getPath: jest.fn(() => os.tmpdir()) } }));

import { getEffectivePrompts } from '../../../src/main/conversation/promptBuilder';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const defaultPromptsDir = path.join(repoRoot, 'default_userdata', 'configs', 'prompts');

let votcDataPath: string;

function writeUserPrompts(lang: string, prompts: Record<string, string>): void {
    const dir = path.join(votcDataPath, 'configs', 'prompts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${lang}.json`), JSON.stringify({ prompts }), 'utf8');
}

function writeUserPresets(presets: Record<string, Record<string, Record<string, string>>>): void {
    const dir = path.join(votcDataPath, 'configs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'prompt_presets.json'), JSON.stringify(presets), 'utf8');
}

beforeEach(() => {
    votcDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'votc-battle-prompt-'));
});

afterEach(() => {
    fs.rmSync(votcDataPath, { recursive: true, force: true });
});

describe('battleReportPrompt resolution', () => {
    it('resolves the shipped default battleReportPrompt for the active language', () => {
        // Mirror checkUserData(): copy the shipped defaults into user data.
        fs.cpSync(defaultPromptsDir, path.join(votcDataPath, 'configs', 'prompts'), { recursive: true });

        const prompts = getEffectivePrompts(
            { language: 'en', activePromptPreset: 'Default' } as any,
            votcDataPath,
            { playerID: 1 } as any
        );

        expect(typeof prompts.battleReportPrompt).toBe('string');
        expect(prompts.battleReportPrompt).toContain('battle report');
    });

    it('resolves a user-edited battleReportPrompt saved through the preset system', () => {
        writeUserPrompts('en', { battleReportPrompt: 'DEFAULT BATTLE TEXT' });
        writeUserPresets({
            global: { MyPreset: { battleReportPrompt: 'EDITED BATTLE TEXT' } }
        });

        const prompts = getEffectivePrompts(
            { language: 'en', activePromptPreset: 'MyPreset' } as any,
            votcDataPath,
            { playerID: 1 } as any
        );

        expect(prompts.battleReportPrompt).toBe('EDITED BATTLE TEXT');
    });

    it('falls back to the locale default when the active preset omits the key', () => {
        writeUserPrompts('en', { battleReportPrompt: 'DEFAULT BATTLE TEXT' });
        writeUserPresets({ global: { MyPreset: { mainPrompt: 'OTHER' } } });

        const prompts = getEffectivePrompts(
            { language: 'en', activePromptPreset: 'MyPreset' } as any,
            votcDataPath,
            { playerID: 1 } as any
        );

        expect(prompts.battleReportPrompt).toBe('DEFAULT BATTLE TEXT');
    });

    it('resolves a character-scoped preset override for the played character', () => {
        writeUserPrompts('en', { battleReportPrompt: 'DEFAULT BATTLE TEXT' });
        writeUserPresets({
            '7': { CharPreset: { battleReportPrompt: 'CHARACTER SCOPED TEXT' } }
        });

        const prompts = getEffectivePrompts(
            { language: 'en', activePromptPreset: 'CharPreset' } as any,
            votcDataPath,
            { playerID: 7 } as any
        );

        expect(prompts.battleReportPrompt).toBe('CHARACTER SCOPED TEXT');
    });
});
