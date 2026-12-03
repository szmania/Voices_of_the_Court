/**
 * Unit tests for the battle-report prompt plumbing (plan items 1.1 / 1.4 / 10.4).
 *
 * Verifies that adding 'battleReportPrompt' to promptKeys automatically wires
 * the Prompts tab machinery (per-box token count, preset save/load, Restore
 * Defaults) with NO renderer code changes, and that the default prompt text
 * ships in every locale prompt file with a consistent English baseline.
 */
import * as fs from 'fs';
import * as path from 'path';

import { promptKeys, isPromptKey } from '../../../src/shared/promptKeys';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const promptsDir = path.join(repoRoot, 'default_userdata', 'configs', 'prompts');
const localesDir = path.join(repoRoot, 'public', 'locales');

const EXPECTED_PROMPT_LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'zh'];
const EXPECTED_UI_LOCALES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'zh'];

// The English baseline text every locale prompt file must carry (plan 1.3:
// "English baseline; instruct 2-3 short paragraphs separated by blank lines,
// no headings/bullets/quotes, no invented facts").
const ENGLISH_BASELINE = 'Write a battle report in {{language}} based on the battle data provided above. Use 2-3 short paragraphs separated by blank lines. Do not use headings, bullet points, or quotation marks. Do not invent facts not present in the data. Write the report directly, without any preamble or explanation.';

function readJson(filePath: string): any {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

describe('battleReportPrompt key plumbing', () => {
    it("includes 'battleReportPrompt' in promptKeys immediately after 'whisperPrompt'", () => {
        const index = promptKeys.indexOf('battleReportPrompt' as any);
        expect(index).toBeGreaterThan(-1);
        expect(promptKeys[index - 1]).toBe('whisperPrompt');
    });

    it("classifies 'battleReportPrompt' as a prompt key via isPromptKey", () => {
        expect(isPromptKey('battleReportPrompt')).toBe(true);
    });

    it('keeps the config-change guard behavior for non-prompt keys', () => {
        expect(isPromptKey('notARealPromptKey')).toBe(false);
    });

    it('exposes every prompt key the Prompts tab textareas reference', () => {
        // prompts.html declares one <config-textarea confID="..."> per prompt.
        // promptKeys drives promptTextareas lookup, token counting, preset
        // save/load and Restore Defaults, so every confID in the HTML must be
        // a prompt key (otherwise the box silently stops working).
        const html = fs.readFileSync(
            path.join(repoRoot, 'public', 'configWindow', 'prompts.html'), 'utf8'
        );
        const confIds = [...html.matchAll(/<config-textarea[^>]*confID="([^"]+)"/g)]
            .map(m => m[1]);
        expect(confIds.length).toBeGreaterThan(0);
        for (const confId of confIds) {
            expect(isPromptKey(confId)).toBe(true);
        }
        expect(confIds).toContain('battleReportPrompt');
    });

    it('renders the Battle Report box directly below the Whisper Prompt box', () => {
        const html = fs.readFileSync(
            path.join(repoRoot, 'public', 'configWindow', 'prompts.html'), 'utf8'
        );
        const whisperIdx = html.indexOf('confID="whisperPrompt"');
        const battleIdx = html.indexOf('confID="battleReportPrompt"');
        expect(whisperIdx).toBeGreaterThan(-1);
        expect(battleIdx).toBeGreaterThan(whisperIdx);
    });

    it('provides the per-box token-count span and i18n hooks for the new box', () => {
        const html = fs.readFileSync(
            path.join(repoRoot, 'public', 'configWindow', 'prompts.html'), 'utf8'
        );
        expect(html).toContain('id="battleReportPrompt-token-count"');
        expect(html).toContain('data-i18n="prompts.battleReportPrompt"');
        expect(html).toContain('data-i18n="prompts.battleReportPrompt_tooltip"');
    });
});

describe('battleReportPrompt default prompt files', () => {
    it.each(EXPECTED_PROMPT_LOCALES)('ships battleReportPrompt in %s.json', (lang) => {
        const data = readJson(path.join(promptsDir, `${lang}.json`));
        expect(typeof data.prompts.battleReportPrompt).toBe('string');
        expect(data.prompts.battleReportPrompt.length).toBeGreaterThan(0);
    });

    it('uses the consistent English baseline text in every locale prompt file', () => {
        for (const lang of EXPECTED_PROMPT_LOCALES) {
            const data = readJson(path.join(promptsDir, `${lang}.json`));
            expect(data.prompts.battleReportPrompt).toBe(ENGLISH_BASELINE);
        }
    });

    it('instructs paragraph formatting and forbids invented facts in the baseline', () => {
        expect(ENGLISH_BASELINE).toContain('2-3 short paragraphs');
        expect(ENGLISH_BASELINE).toContain('blank lines');
        expect(ENGLISH_BASELINE).toContain('Do not use headings, bullet points, or quotation marks');
        expect(ENGLISH_BASELINE).toContain('Do not invent facts');
    });

    it('keeps the {{language}} template variable the generator relies on', () => {
        for (const lang of EXPECTED_PROMPT_LOCALES) {
            const data = readJson(path.join(promptsDir, `${lang}.json`));
            expect(data.prompts.battleReportPrompt).toContain('{{language}}');
        }
    });

    it('parses all 11 prompt JSON files without error', () => {
        for (const lang of EXPECTED_PROMPT_LOCALES) {
            expect(() => readJson(path.join(promptsDir, `${lang}.json`))).not.toThrow();
        }
    });
});

describe('battle report UI locale keys', () => {
    it.each(EXPECTED_UI_LOCALES)('exposes prompts.battleReportPrompt in %s.json', (lang) => {
        const data = readJson(path.join(localesDir, `${lang}.json`));
        expect(typeof data.prompts.battleReportPrompt).toBe('string');
        expect(data.prompts.battleReportPrompt.length).toBeGreaterThan(0);
    });

    it.each(EXPECTED_UI_LOCALES)('exposes prompts.battleReportPrompt_tooltip in %s.json', (lang) => {
        const data = readJson(path.join(localesDir, `${lang}.json`));
        expect(typeof data.prompts.battleReportPrompt_tooltip).toBe('string');
        expect(data.prompts.battleReportPrompt_tooltip.length).toBeGreaterThan(0);
    });

    it('parses all 11 UI locale JSON files without error', () => {
        for (const lang of EXPECTED_UI_LOCALES) {
            expect(() => readJson(path.join(localesDir, `${lang}.json`))).not.toThrow();
        }
    });
});
