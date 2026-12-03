/**
 * Pure text helpers for battle report formatting and CK3 script escaping.
 * Extracted from BattleReportGenerator so they can be unit-tested in isolation.
 */

/**
 * Normalize an LLM-generated battle report for display and CK3 delivery.
 *
 * - Strips surrounding quotes (straight and curly).
 * - Preserves paragraph breaks: two or more consecutive newlines (real or
 *   literal `\n`) become a single `\n\n` (blank line) so the report renders
 *   as paragraphs.
 * - Collapses single newlines (real or literal `\n`) to spaces.
 * - Collapses runs of spaces/tabs (but NOT newlines) to a single space.
 */
export function normalizeBattleReportText(text: string): string {
    // Sentinel protecting paragraph breaks from the single-newline collapse
    // below. A control char that will never appear in LLM output.
    const PARAGRAPH = "\u0000";
    return text.trim()
        .replace(/^["“”]+/, "")
        .replace(/["“”]+$/, "")
        // Map literal \n\n (and longer runs) to a real paragraph break.
        .replace(/(?:\\n\s*){2,}/g, "\n\n")
        // Map real multi-newline runs to a single paragraph break.
        .replace(/\r?\n(?:\s*\r?\n)+/g, "\n\n")
        // Protect paragraph breaks, collapse remaining single newlines
        // (real or literal) to spaces, then restore the breaks.
        .replace(/\n\n/g, PARAGRAPH)
        .replace(/\\n|\/n|\r?\n/g, " ")
        .replace(/\u0000/g, "\n\n")
        // Collapse runs of spaces/tabs, but leave newlines intact.
        .replace(/[ \t]{2,}/g, " ");
}

/**
 * Escape text for embedding inside a CK3 quoted script string.
 *
 * - Backslashes (except the `\n` sequence) become forward slashes.
 * - Double quotes alternate between opening and closing curly quotes so a
 *   quoted phrase keeps its shape (`"hi"` -> `“hi”`). CK3 treats both as
 *   ordinary text, so this is safe inside the script string.
 * - Single quotes become curly apostrophes.
 * - `#` becomes the full-width variant (CK3 comment marker).
 * - Real newlines become the literal `\n` escape sequence CK3 understands.
 */
export function escapeForCk3ScriptText(text: string): string {
    let openQuote = true;
    return text
        .replace(/\\(?!n)/g, "/")
        .replace(/"/g, () => (openQuote = !openQuote) ? "”" : "“")
        .replace(/'/g, "’")
        .replace(/#/g, "＃")
        .replace(/\r?\n/g, "\\n");
}
