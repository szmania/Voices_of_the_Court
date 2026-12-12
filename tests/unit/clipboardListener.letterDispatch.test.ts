/**
 * Unit tests for the VOTC:LETTER clipboard keyword dispatch (votc-230).
 *
 * Commit 767f6190 inserted `case "BATTLE_REPORT":` between `case "LETTER":`
 * and its emit line, so every player-letter clipboard token fell through and
 * was re-emitted as VOTC:BATTLE_REPORT. The main.ts VOTC:LETTER handler never
 * ran and player letters were silently lost. These tests pin the corrected
 * routing: LETTER emits VOTC:LETTER (and nothing else); BATTLE_REPORT keeps
 * its own case and still emits VOTC:BATTLE_REPORT.
 */
import { ClipboardListener } from '../../src/main/ClipboardListener';

const readText = jest.fn();
const writeText = jest.fn();

jest.mock('electron', () => ({
    clipboard: {
        get readText() { return readText; },
        get writeText() { return writeText; }
    }
}));

describe('ClipboardListener: VOTC:LETTER dispatch (votc-230 fall-through fix)', () => {
    beforeEach(() => {
        readText.mockReset();
        writeText.mockReset();
        readText.mockReturnValue('');
    });

    test('emits VOTC:LETTER — and not VOTC:BATTLE_REPORT — for the LETTER token', () => {
        readText
            .mockReturnValueOnce('') // constructor read
            .mockReturnValueOnce('VOTC:LETTER'); // readClipboard read

        const listener = new ClipboardListener();
        const letterHandler = jest.fn();
        const battleHandler = jest.fn();
        listener.on('VOTC:LETTER', letterHandler);
        listener.on('VOTC:BATTLE_REPORT', battleHandler);

        listener.readClipboard();

        expect(letterHandler).toHaveBeenCalledTimes(1);
        expect(battleHandler).not.toHaveBeenCalled();
        // Token consumed: the previous clipboard content is restored.
        expect(writeText).toHaveBeenCalledWith('');
    });

    test('emits VOTC:BATTLE_REPORT for the BATTLE_REPORT token (regression guard for 767f6190 intent)', () => {
        readText
            .mockReturnValueOnce('') // constructor read
            .mockReturnValueOnce('VOTC:BATTLE_REPORT'); // readClipboard read

        const listener = new ClipboardListener();
        const letterHandler = jest.fn();
        const battleHandler = jest.fn();
        listener.on('VOTC:LETTER', letterHandler);
        listener.on('VOTC:BATTLE_REPORT', battleHandler);

        listener.readClipboard();

        expect(battleHandler).toHaveBeenCalledTimes(1);
        expect(letterHandler).not.toHaveBeenCalled();
    });
});
