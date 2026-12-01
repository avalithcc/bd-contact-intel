/**
 * "Deshacer" for the reply dialog's inline generator.
 *
 * WHY IT EXISTS. Generating writes straight into the body the BD is looking at
 * — that directness is the whole point of the inline panel (it replaced a
 * second modal and a "Usar en correo" step). The cost is that a BD who typed a
 * reply by hand and then pressed Generar loses it with no way back, and
 * "Regenerar" after hand-editing a draft loses the edits the same way.
 *
 * The fix is NOT a confirmation dialog: the owner's complaint that produced
 * this panel was too many modals, and a confirm would reintroduce one on the
 * hot path. Instead the button always does what it says, and what it replaced
 * stays recoverable for one click.
 *
 * WHAT IS WORTH KEEPING. Only text the BD wrote. A draft this panel itself put
 * there is not a loss — regenerating over an untouched generated draft is
 * exactly what the BD asked for, and offering to undo it would be noise on
 * every single generation. So the previous body is kept only when it is
 * non-empty AND different from the last text the panel seeded.
 *
 * Pure and separate from the component so this rule is testable: ReplyDialog
 * imports `@/components/*` and cannot be imported by the unit suite.
 */

/**
 * The body to keep for "Deshacer" before a generation overwrites it, or null
 * when nothing would be lost.
 *
 * @param current      the body as it stands, about to be replaced
 * @param lastSeeded   the text this panel last wrote into the body; null before the first generation
 */
export function undoableBody(current: string, lastSeeded: string | null): string | null {
  if (current.trim() === "") return null;
  return current === lastSeeded ? null : current;
}

/**
 * What "Deshacer" should hold AFTER a generation lands — the value the panel stores, as opposed to the one-shot
 * question `undoableBody` answers.
 *
 * It MERGES rather than replaces, and that is the whole reason it exists. Written as a plain
 * `setUndoable(undoableBody(...))` the panel had this bug: type "A", press Generar (undo holds "A"), then press
 * Regenerar without touching the draft. The second generation overwrote only the generator's own text, so
 * `undoableBody` correctly answered null — and storing that null threw "A" away. The button vanished and the BD's own
 * words were gone after two clicks, in exactly the situation the feature is for: generate a few times, then decide the
 * draft is worse than what you wrote.
 *
 * Keeping `previous` is safe because it can only be non-null while the body has NOT been hand-edited since the last
 * seed or undo — any keystroke clears it through the panel's own edit handler. So the stored text is still the BD's,
 * still unrestored, and still the right thing to go back to. A newer non-null answer wins, because that newer edit is
 * what this generation is destroying; undo stays one level deep on purpose.
 */
export function nextUndoable(previous: string | null, current: string, lastSeeded: string | null): string | null {
  return undoableBody(current, lastSeeded) ?? previous;
}
