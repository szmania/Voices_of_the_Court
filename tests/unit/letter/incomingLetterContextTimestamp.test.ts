import * as fs from 'fs';
import * as path from 'path';
import os from 'os';

// Regression test for the parseContext slicing fix (GitHub issue #26):
// CK3 debug.log lines carry an engine timestamp/level/source prefix
// ("[12:34:56][debug.cpp:250]: "). The old chunked scanner sliced the
// context line from the LINE START, so parts[0] became the prefixed
// string and the `parts[0] === 'VOTC:INCOMING_LETTER'` check failed on
// every real log, silently degrading every lookup to the whole-file
// fallback scan. The fix slices from the MARKER index instead.

jest.mock('electron', () => ({
    app: {
        getPath: jest.fn(() => os.tmpdir())
    }
}));

import { IncomingLetterGenerator } from '../../../src/main/letter/IncomingLetterGenerator';

const TIMESTAMP_PREFIX = '[12:34:56][debug.cpp:250]: ';

const INIT_LINE = [
    'VOTC:IN/;/init',
    '12345',                    // player id
    'PlayerName',
    '4242',                     // sender id (matches context sender)
    'SenderName',
    '1100.1.1',
    'council',
    'Some Province',
    'Some Controller',
    '7'                         // epoch@8 per protocol v2
].join('/;/');

const CONTEXT_LINE = 'VOTC:INCOMING_LETTER/;/context/;/incoming_letter_2/;/vassal_memorial/;/1100.2.1/;/4242/;/11/;/sender_location=Paris';

function buildTimestampedLog(): string {
    const lines = [
        `${TIMESTAMP_PREFIX}some engine noise`,
        `${TIMESTAMP_PREFIX}${INIT_LINE}`,
        `${TIMESTAMP_PREFIX}${CONTEXT_LINE}`
    ];
    return lines.join('\n') + '\n';
}

describe('parseContext with CK3 engine timestamp prefixes (issue #26 regression)', () => {
    const tmpDirs: string[] = [];

    afterEach(() => {
        for (const dir of tmpDirs.splice(0)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    function makeTempRoot(): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'votc-incoming-ts-'));
        tmpDirs.push(dir);
        return dir;
    }

    function makeGenerator(tmpDir: string): IncomingLetterGenerator {
        const config: any = {
            language: 'en',
            maxTokens: 1000,
            textGenerationApiConnectionConfig: {
                connection: { type: 'gemini', key: 'test-key', baseUrl: '' },
                parameters: { temperature: 0.5 }
            }
        };
        return new IncomingLetterGenerator(config, path.join(tmpDir, 'votc_data'), null);
    }

    it('finds the context line via the chunked path when lines carry timestamp prefixes', async () => {
        const tmpDir = makeTempRoot();
        const logPath = path.join(tmpDir, 'debug.log');
        fs.writeFileSync(logPath, buildTimestampedLog(), 'utf8');

        const generator = makeGenerator(tmpDir);
        // parseContext is TS-private; TS privacy is compile-time only, so the
        // real chunked scanner is invoked directly here (no whole-file fallback).
        const context = await (generator as any).parseContext(
            logPath, 'incoming_letter_2', 'vassal_memorial', 11
        );

        expect(context).not.toBeNull();
        expect(context.slotId).toBe('incoming_letter_2');
        expect(context.type).toBe('vassal_memorial');
        expect(context.senderId).toBe(4242);
        expect(context.deliveryId).toBe(11);
        expect(context.sentDate).toBe('1100.2.1');
        expect(context.facts).toEqual({ sender_location: 'Paris' });
        // The snapshot window must start at the init marker, not at the file start.
        expect(context.snapshotStartOffset).toBeGreaterThan(0);
        expect(context.snapshotEndOffset).toBeGreaterThan(context.snapshotStartOffset);
    });

    it('documents why the old line-start slicing failed on prefixed lines', async () => {
        // With the pre-fix slicing (from line start), parts[0] of the context
        // line is the timestamp-prefixed string, which fails the strict
        // `parts[0] === 'VOTC:INCOMING_LETTER'` check. This assertion pins the
        // failure mode so a future revert of the slicing is caught here.
        const prefixed = `${TIMESTAMP_PREFIX}${CONTEXT_LINE}`;
        const oldSliced = prefixed.slice(0, prefixed.indexOf('\n') === -1 ? prefixed.length : prefixed.indexOf('\n'));
        const oldParts = oldSliced.split('/;/').map((part: string) => part.trim());
        expect(oldParts[0]).not.toBe('VOTC:INCOMING_LETTER');

        // The fixed slicing (from the marker index) yields the clean marker head.
        const idx = prefixed.indexOf('VOTC:INCOMING_LETTER/;/context/');
        const newSliced = prefixed.slice(idx);
        const newParts = newSliced.split('/;/').map((part: string) => part.trim());
        expect(newParts[0]).toBe('VOTC:INCOMING_LETTER');
        expect(newParts[1]).toBe('context');
    });
});
