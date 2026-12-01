/**
 * Unit tests for src/lib/outreach/generatedDraftUndo.ts — which body the reply
 * dialog's inline generator keeps for "Deshacer" before it overwrites one.
 *
 * The rule has two halves and they fail in opposite directions: keeping too
 * little silently destroys something the BD wrote, and keeping too much puts a
 * "Deshacer" button on screen after every single generation, offering to
 * restore an empty field or a draft the panel itself produced.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextUndoable, undoableBody } from "@/lib/outreach/generatedDraftUndo";

describe("undoableBody", () => {
  it("keeps what the BD typed before the first generation", () => {
    // The loss that motivated this: an empty dialog, a reply written by hand,
    // then Generar.
    assert.equal(undoableBody("Hola Federico, te escribo porque...", null), "Hola Federico, te escribo porque...");
  });

  it("keeps hand-edits made to a generated draft, so Regenerar does not eat them", () => {
    const seeded = "Hola Federico,\n\nTe escribí hace dos semanas.";
    const edited = `${seeded}\n\nPD: me comentaron que arrancaron con el equipo nuevo.`;
    assert.equal(undoableBody(edited, seeded), edited);
  });

  it("keeps nothing when the body is still exactly what the panel wrote", () => {
    // Regenerating over an untouched draft loses nothing. A button here would
    // appear on every generation and mean nothing.
    const seeded = "Hola Federico,\n\nTe escribí hace dos semanas.";
    assert.equal(undoableBody(seeded, seeded), null);
  });

  it("keeps nothing when the body is empty", () => {
    assert.equal(undoableBody("", null), null);
    assert.equal(undoableBody("   \n  ", null), null);
  });

  it("a trailing-newline difference still counts as an edit; trim only decides emptiness", () => {
    // `trim` decides EMPTINESS only; the comparison itself is exact, so a body
    // that differs by a trailing newline is still a difference the BD made.
    const seeded = "Hola Federico,";
    assert.equal(undoableBody(`${seeded}\n`, seeded), `${seeded}\n`);
  });

  it("never returns an empty string, so the caller can treat null as 'nothing to undo'", () => {
    for (const current of ["", " ", "\n\t "]) {
      assert.equal(undoableBody(current, "anything"), null);
    }
  });
});

describe("nextUndoable", () => {
  // The sequence that was broken: the component called setUndoable with the
  // one-shot answer, so a second generation stored its null and threw the BD's
  // own text away. These walk the panel's state the way the dialog does.
  it("a second generation over an untouched draft keeps the FIRST undo", () => {
    let undoable: string | null = null;
    // Type "A", press Generar -> the panel seeds "B".
    undoable = nextUndoable(undoable, "A", null);
    assert.equal(undoable, "A");
    // Press Regenerar without touching "B" -> the panel seeds "C".
    undoable = nextUndoable(undoable, "B", "B");
    assert.equal(undoable, "A", "the BD's own text must survive a regeneration it did not touch");
  });

  it("stays on the BD's text across many regenerations", () => {
    let undoable = nextUndoable(null, "A", null);
    for (const seeded of ["B", "C", "D", "E"]) {
      undoable = nextUndoable(undoable, seeded, seeded);
    }
    assert.equal(undoable, "A");
  });

  it("a hand-edit before regenerating becomes the new undo, one level deep", () => {
    // After the edit the panel clears the stored value itself, so `previous` is
    // null here — the newer edit is what this generation destroys.
    const undoable = nextUndoable(null, "B2", "B");
    assert.equal(undoable, "B2");
  });

  it("a newer loss wins over an older one", () => {
    assert.equal(nextUndoable("A", "B2", "B"), "B2");
  });

  it("nothing to keep and nothing kept stays null, so no button appears", () => {
    assert.equal(nextUndoable(null, "", null), null);
    assert.equal(nextUndoable(null, "B", "B"), null);
  });
});
