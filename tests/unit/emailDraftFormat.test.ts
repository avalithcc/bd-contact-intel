/**
 * Unit tests for src/lib/outreach/emailDraftFormat.ts — the UI-facing
 * "Asunto: X\n\n<body>" combined-draft format used by
 * GenerateOutreachMessageResult.message for the email channel (see
 * generateMessage.ts) and split back apart by the "Usar en correo" action
 * on the record page (QuickActions.tsx), which may run over a draft the
 * BD has since edited by hand in the "Borrador" textarea.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { emailDraftBody, formatEmailDraft, splitEmailDraft } from "@/lib/outreach/emailDraftFormat";

test("formatEmailDraft combines subject and body with a blank line", () => {
  assert.equal(formatEmailDraft("Hola", "Cuerpo"), "Asunto: Hola\n\nCuerpo");
});

test("splitEmailDraft is the inverse of formatEmailDraft", () => {
  const draft = formatEmailDraft("Squads nearshore", "Hola Valentina,\n\nGracias por tu tiempo.");
  assert.deepEqual(splitEmailDraft(draft), {
    subject: "Squads nearshore",
    body: "Hola Valentina,\n\nGracias por tu tiempo.",
  });
});

test("splitEmailDraft trims subject and body", () => {
  assert.deepEqual(splitEmailDraft("Asunto:   Hola   \n\n  Cuerpo  "), { subject: "Hola", body: "Cuerpo" });
});

test("splitEmailDraft falls back to an empty subject when the text has no Asunto: prefix (edited/linkedin draft)", () => {
  assert.deepEqual(splitEmailDraft("Hola, esto no tiene formato de asunto"), {
    subject: "",
    body: "Hola, esto no tiene formato de asunto",
  });
});

test("emailDraftBody prefers the generator's own body field", () => {
  assert.equal(
    emailDraftBody({ message: formatEmailDraft("Squads nearshore", "Hola Valentina,"), body: "Hola Valentina," }),
    "Hola Valentina,",
  );
});

test("emailDraftBody strips the subject line when only the combined message is present", () => {
  assert.equal(
    emailDraftBody({ message: formatEmailDraft("Squads nearshore", "Hola Valentina,\n\nTe escribo de nuevo.") }),
    "Hola Valentina,\n\nTe escribo de nuevo.",
  );
});

test("emailDraftBody never leaks a generated subject into a reply body", () => {
  // The reply composer writes this straight into the textarea it sends. If the
  // "Asunto: …" line survived, the mail would open with a subject the server
  // then re-derives anyway — the exact lie the inline panel exists to remove.
  const body = emailDraftBody({ message: "Asunto: Re: Ingeniería en Flybondi\n\nHola María Belén," });
  assert.equal(body.includes("Asunto:"), false);
  assert.equal(body, "Hola María Belén,");
});

test("emailDraftBody keeps an unformatted draft whole (hand-edited or linkedin text)", () => {
  assert.equal(emailDraftBody({ message: "Hola, sin formato de asunto" }), "Hola, sin formato de asunto");
});
