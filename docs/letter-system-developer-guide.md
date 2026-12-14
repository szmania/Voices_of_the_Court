# Letter System Developer Guide

## Overview

The Voices of the Court (VOTC) letter system enables player-initiated and NPC-initiated letter correspondence between characters in Crusader Kings III. This guide documents the clipboard routing architecture, key components, and troubleshooting procedures for developers working on the letter system.

## Architecture

### Clipboard Routing Flow

The letter system uses CK3's clipboard mechanism to communicate between the mod and the desktop application:

1. **Mod emits clipboard token**: The CK3 mod writes `VOTC:LETTER` to the clipboard when a player writes a letter
2. **ClipboardListener intercepts**: `src/main/ClipboardListener.ts` reads clipboard events and dispatches them
3. **main.ts handler**: `src/main/main.ts` handles `VOTC:LETTER` events and triggers letter reply generation
4. **LetterReplyGenerator**: `src/main/letter/LetterReplyGenerator.ts` generates AI replies via LLM
5. **Letter delivery**: `src/main/letter/LetterManager.ts` writes run files for CK3 to execute

### Key Components

| File | Responsibility |
|------|---------------|
| `src/main/ClipboardListener.ts` | Intercepts clipboard tokens and dispatches VOTC events |
| `src/main/main.ts` | Main application entry point; handles VOTC:LETTER events |
| `src/main/letter/LetterReplyGenerator.ts` | Generates AI letter replies and manages timeline transitions |
| `src/main/letter/IncomingLetterGenerator.ts` | Generates NPC-initiated incoming letters |
| `src/main/letter/LetterManager.ts` | Manages letter history, delivery, and run files |
| `src/main/letter/Letter.ts` | Letter data model class |
| `src/main/letter/letterInterfaces.ts` | TypeScript interfaces for letter data structures |
| `src/main/letter/LetterActionTrigger.ts` | Executes letter-triggered game actions |
| `src/main/letter/LetterApprovalQueue.ts` | Queues letter actions for non-active players |
| `src/main/letter/letterDeliveryGate.ts` | Campaign-scoped delivery gate for fail-closed routing |
| `src/main/letter/letterRunGuard.ts` | Guards letter run payloads with campaign/player identity |
| `src/main/letter/npcLetterSession.ts` | Shared NPC-letter session skeleton |
| `src/main/letter/parseLogForLetters.ts` | Parses letters from CK3 debug.log |
| `src/main/letter/letterHistoryRecord.ts` | Builds campaign-scoped history records |
| `src/main/letter/summaryTimelineContext.ts` | Resolves summary timeline context for branch-aware saves |
| `src/main/letter/incomingLetterPromptsLoader.ts` | Loads per-locale incoming letter prompt data |

## The ClipboardListener Fall-Through Bug (votc-230)

### Root Cause

Commit `767f6190` introduced a fall-through bug in `ClipboardListener.ts`. The `case "LETTER":` block was missing its `break;` statement, causing execution to fall through to `case "BATTLE_REPORT":`. This meant every `VOTC:LETTER` clipboard token was emitted as `VOTC:BATTLE_REPORT` instead.

### Impact

- Player-initiated letters were never processed by the main.ts VOTC:LETTER handler
- No pending letters, no completed letters, nothing registered
- NPC letter sending and conversations continued to work (different code path)
- The 4x "VOTC:LETTER_ACCEPTED received, but no letter was pending game confirmation" messages were a downstream symptom

### Fix

Restored the `break;` statement in `case "LETTER":` so it properly emits `VOTC:LETTER` and breaks before `case "BATTLE_REPORT":`.

**Before (buggy):**
```typescript
case "LETTER":
    this.emit('VOTC:LETTER');
    // Missing break; - falls through to BATTLE_REPORT
case "BATTLE_REPORT":
    this.emit('VOTC:BATTLE_REPORT');
    break;
```

**After (fixed):**
```typescript
case "LETTER":
    this.emit('VOTC:LETTER');
    break;
case "BATTLE_REPORT":
    this.emit('VOTC:BATTLE_REPORT');
    break;
```

### Verification

Check that `src/main/ClipboardListener.ts` has:
- `case "LETTER":` with its own `break;` statement
- `case "BATTLE_REPORT":` as a separate case with its own `break;`

## Letter Delivery Pipeline

### Player-Initiated Letters

1. Player writes letter in CK3
2. Mod emits `VOTC:LETTER` clipboard token
3. ClipboardListener dispatches to main.ts handler
4. main.ts imports letters from log via `LetterManager.importLettersFromLog()`
5. `LetterReplyGenerator.generateLetterReply()` creates AI reply
6. Reply is stored in `storedLetters` map with expected delivery day
7. `checkAndDeliverLetters()` delivers reply when in-game date reaches expected day
8. Run file written to `run/votc_ce_letters.txt` for CK3 to execute

### NPC-Initiated Letters (npcltr)

1. Mod emits letter-session init with `scene='letter'`
2. VOTC:IN handler detects letter session and routes to `handleNpcLetterInitiation()`
3. `LetterReplyGenerator.generateNpcInitiationLetter()` creates NPC opening letter
4. Letter queued on dedicated `run/votc_ce_npcltr.txt` channel
5. Player's response goes through normal `letter_N` flow and links via `replyToId`

### Incoming Letters

1. Mod emits `VOTC:INCOMING_LETTER` with slotId, type, deliveryId
2. `IncomingLetterGenerator.generateIncomingLetter()` parses context from debug.log
3. Creates timeline child node for delivery
4. Generates letter content via LLM
5. Writes final run file to `run/votc_ce_incomingletter_v2_N.txt`
6. Saves history and summary records

## Run File Channels

| File | Purpose | Notes |
|------|---------|-------|
| `run/votc_ce_letters.txt` | Player letter replies | Whole-file-overwrite channel, ~2s poll rate |
| `run/votc_ce_npcltr.txt` | NPC-initiated letters | Dedicated channel, no acceptance receipt |
| `run/votc_ce_letter_actions.txt` | Letter action effects | Triggered via message_event.363 |
| `run/votc_ce_incomingletter_v2_N.txt` | Incoming letter deliveries | 8 slots (1-8) |

## Timeline System (VOTC-194)

The letter system uses a campaign-scoped timeline system for branch-aware saves:

- Each letter reply allocates a timeline child node
- The node's script is applied at delivery time only if the save still sits on the branch point
- Rollback to a sibling branch hides the letter (like conversations)
- Registry head is a last-resort fallback when no snapshot evidence exists

## Testing

### Unit Tests

- `tests/unit/clipboardListener.letterDispatch.test.ts` - LETTER emits VOTC:LETTER, not BATTLE_REPORT
- `tests/unit/clipboardListener.incomingLetter.test.ts` - Incoming letter handling
- `tests/unit/clipboardListenerLetterEffect.test.ts` - Letter effect handling

### Manual Testing Checklist

- [ ] Player can send letters from game start
- [ ] Letters appear in outbox with correct status
- [ ] Replies are properly generated and linked
- [ ] All letter types work (vassal_memorial, siege_report, etc.)
- [ ] No regression in NPC letter sending
- [ ] No regression in conversations
- [ ] BATTLE_REPORT routing still works after fix
- [ ] Save/reload cycles preserve letter state

## Troubleshooting

### Letters Not Being Sent

1. Check `ClipboardListener.ts` for the fall-through bug
2. Verify `case "LETTER":` has its own `break;`
3. Check app logs for "VOTC command detected: LETTER" followed by "VOTC:BATTLE_REPORT event detected"
4. Verify main.ts VOTC:LETTER handler is registered

### NPC Letters Not Delivering

1. Check `run/votc_ce_npcltr.txt` exists and has content
2. Verify letter thread count (max 9 per character)
3. Confirm expected delivery day has passed in-game
4. Check `lastNpcltrSentToGame` timeout (60 seconds)

### Letter Actions Not Executing

1. Verify `manualLetterActionApproval` config setting
2. Check actions are approved in Letters tab
3. Confirm letter reached recipient (stage 1 of journey)
4. Verify action module exists in `scripts/actions/standard/` or `scripts/actions/custom/`

## Fresh Campaign Letter Status Reset (VOTC-233)

### Root Cause
In fresh campaigns (or before any conversation has occurred), a player-sent letter triggers generation, but the mod-side `letters_runner` relies on write-letter interactions to execute `run/votc_ce_letters.txt`. Because there was no second interaction yet, the file sat unexecuted. Previously, `checkAndDeliverLetters()` deleted replies from `storedLetters` immediately on WRITE. When the 60s timeout expired without `VOTC:LETTER_ACCEPTED`, `clearLettersFile()` erased the run file and permanently lost the reply, leaving the UI stuck showing the original letter as "Sent".

### Fix Contract (Retain-Until-Confirmed & Retry)
1. **Retain Until Confirmed**: Replies for the letters channel are kept in `storedLetters` on write and only deleted upon receiving `VOTC:LETTER_ACCEPTED` after `markAsDelivered`. (The `npcltr` channel retains its fire-and-forget behavior since it has no receipt).
2. **Retry on Timeout**: If `VOTC:LETTER_ACCEPTED` is not received within the 60s window, `checkAndDeliverLetters()` re-delivers the reply up to `LETTER_DELIVERY_MAX_ATTEMPTS = 3` times.
3. **Failure Exhaustion**: Upon reaching max attempts, the original letter is updated to status `'failed'` in storage, and the channel is cleared.

### Testing & Verification
- **Unit Test**: `tests/unit/compat/pendingReplyDelivery.test.ts` (12/12 passing) verifies retain-until-confirmed and retry-on-timeout behavior.
- **TypeScript**: `npx tsc --noEmit` is clean (0 errors).

## Related Documentation

- [README.md](../README.md) - Project overview and user-facing troubleshooting
- [.cecli.plans.md](../.cecli.plans.md) - Project plan for votc-230 letter sending fix
- [CK3 Mod Development](../docs/ck3-mod-development.md) - General CK3 modding information

---

---

*Last updated: 2026-12-14*
*Author: technical_writer*
*Jira: votc-230, votc-233*