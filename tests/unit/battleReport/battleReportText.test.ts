/**
 * Unit tests for the pure battle-report text helpers.
 *
 * Covers plan items 10.1 / 11.1 / 11.2:
 *  - Paragraph breaks (real and literal) survive normalization.
 *  - Single newlines collapse to spaces (legacy single-paragraph behavior).
 *  - CK3 escaping emits literal \n\n for paragraph breaks and never leaves
 *    raw newlines inside the quoted script string.
 */
import {
    normalizeBattleReportText,
    escapeForCk3ScriptText
} from '../../../src/main/battleReport/battleReportText';

describe('normalizeBattleReportText', () => {
    it('preserves a real paragraph break as exactly one \\n\\n', () => {
        const input = 'First paragraph.\n\nSecond paragraph.';
        const result = normalizeBattleReportText(input);
        expect(result).toBe('First paragraph.\n\nSecond paragraph.');
        expect(result.match(/\n\n/g)).toHaveLength(1);
    });

    it('maps a literal \\\\n\\\\n sequence to a real paragraph break', () => {
        const input = 'First paragraph.\\n\\nSecond paragraph.';
        const result = normalizeBattleReportText(input);
        expect(result).toBe('First paragraph.\n\nSecond paragraph.');
    });

    it('collapses a single real newline to a space', () => {
        const input = 'Line one\nLine two';
        expect(normalizeBattleReportText(input)).toBe('Line one Line two');
    });

    it('collapses a single literal \\\\n to a space', () => {
        const input = 'Line one\\nLine two';
        expect(normalizeBattleReportText(input)).toBe('Line one Line two');
    });

    it('collapses a single /n to a space', () => {
        const input = 'Line one/nLine two';
        expect(normalizeBattleReportText(input)).toBe('Line one Line two');
    });

    it('leaves single-paragraph output unchanged (no stray blank lines)', () => {
        const input = 'A single paragraph report with no breaks.';
        const result = normalizeBattleReportText(input);
        expect(result).toBe(input);
        expect(result).not.toContain('\n');
    });

    it('collapses runs of spaces/tabs but not newlines', () => {
        const input = 'Para one.\n\nPara   two\t\twith   spacing.';
        const result = normalizeBattleReportText(input);
        expect(result).toBe('Para one.\n\nPara two with spacing.');
    });

    it('strips surrounding straight and curly quotes', () => {
        expect(normalizeBattleReportText('"Quoted report."')).toBe('Quoted report.');
        expect(normalizeBattleReportText('“Curly report.”')).toBe('Curly report.');
    });

    it('normalizes a longer multi-newline run to a single paragraph break', () => {
        const input = 'One.\n\n\nTwo.';
        expect(normalizeBattleReportText(input)).toBe('One.\n\nTwo.');
    });
});

describe('escapeForCk3ScriptText', () => {
    it('emits literal \\\\n\\\\n for a paragraph break and no raw newlines', () => {
        const normalized = normalizeBattleReportText('First.\n\nSecond.');
        const escaped = escapeForCk3ScriptText(normalized);
        expect(escaped).toContain('\\n\\n');
        expect(escaped).not.toMatch(/\r?\n/);
    });

    it('escapes double quotes, single quotes and hash', () => {
        const escaped = escapeForCk3ScriptText('He said "hi" and it\'s #1');
        expect(escaped).toBe('He said “hi” and it’s ＃1');
    });

    it('replaces backslashes (except the \\n sequence) with forward slashes', () => {
        const escaped = escapeForCk3ScriptText('path\\to\\file');
        expect(escaped).toBe('path/to/file');
    });

    it('round-trips a two-paragraph report into CK3 form', () => {
        const llmOutput = '"Para one.\n\nPara two."';
        const normalized = normalizeBattleReportText(llmOutput);
        const escaped = escapeForCk3ScriptText(normalized);
        expect(escaped).toBe('Para one.\\n\\nPara two.');
    });
});
