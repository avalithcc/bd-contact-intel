/**
 * Unit tests for src/lib/outreach/quotedReply.ts.
 *
 * The two failure directions are NOT symmetric, and this file is weighted accordingly. Cutting too little costs
 * nothing: the prompt keeps behaving as it did. Cutting too much deletes what the contact wrote, silently, inside a
 * prompt that is then paraphrased into an email and SENT. So most of these pin REFUSALS, and every refusal case below
 * is a shape a first version of this function actually mangled.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stripQuotedReply, quotedTailStart } from "@/lib/outreach/quotedReply";

const REPLY = "Hola Cristian,\n\nGracias por escribir. Ahora no es buen momento, pero retomemos en marzo.";

describe("cuts, but only when every line below the marker is quoted", () => {
  it("drops a Gmail Spanish header and the quoted block under it", () => {
    const body = `${REPLY}\n\nEl mar, 3 feb 2026 a las 10:12, Cristian <c@x.test> escribió:\n> Hola Ana, te escribo porque...\n> Saludos`;
    assert.equal(stripQuotedReply(body), REPLY);
  });

  it("drops a Gmail English header and the quoted block under it", () => {
    const body = `${REPLY}\n\nOn Mon, 3 Feb 2026 at 10:12, Cristian <c@x.test> wrote:\n> Hi Ana, I am writing because...`;
    assert.equal(stripQuotedReply(body), REPLY);
  });

  it("drops a bare '>' block with no header line", () => {
    assert.equal(stripQuotedReply(`${REPLY}\n\n> Hola Ana, te escribo porque...\n> Saludos`), REPLY);
  });

  it("drops a stacked thread, where the nested headers are themselves quoted", () => {
    // Real nesting: every line of the older message, header included, carries a ">".
    const body = `${REPLY}\n\nOn Mon, 3 Feb 2026, Cristian <c@x.test> wrote:\n> first\n>\n> El lun, 2 feb 2026, Ana <a@x.test> escribió:\n>> older`;
    assert.equal(stripQuotedReply(body), REPLY);
  });

  it("tolerates a '--' signature delimiter inside the quoted tail", () => {
    assert.equal(stripQuotedReply(`${REPLY}\n\n> old text\n--\n> signature`), REPLY);
  });
});

describe("refuses whenever the contact's own words could be below the cut", () => {
  it("keeps interleaved answers whole", () => {
    // The worst case: the answers live BETWEEN the quoted questions. Cutting at the first marker returns "Hola Ana,"
    // and deletes every answer.
    const body = "Hola Ana,\n\n> ¿Cuántos devs necesitan?\n3 seniors.\n> ¿Desde cuándo?\nDesde marzo.";
    assert.equal(stripQuotedReply(body), body);
  });

  it("keeps a greeting plus a bottom-posted answer whole", () => {
    const body = "Hola,\n\nEl lun, 2 feb 2026, Ana <a@x.test> escribió:\n> ¿Podemos hablar?\n\nSí, el jueves a las 10 me viene bien.";
    assert.equal(stripQuotedReply(body), body);
  });

  it("keeps a purely bottom-posted reply whole, where nothing sits above the quote", () => {
    const body = "On Mon, 3 Feb 2026, Cristian <c@x.test> wrote:\n> Hola Ana...\n\nSí, me interesa. Hablemos el jueves.";
    assert.equal(stripQuotedReply(body), body);
  });

  it("keeps prose that merely starts a line with '>'", () => {
    const margin = "Gracias.\n> 20% de margen es lo que pedimos, no menos.";
    assert.equal(stripQuotedReply(margin), margin);
    const list = "Hola,\nvalores:\n>10 devs\n>5 pm\nHablamos.";
    assert.equal(stripQuotedReply(list), list);
  });

  it("keeps a forwarded block pasted as plain text, which often carries the substance", () => {
    // A referral: the phone number is INSIDE the forwarded block.
    const body = "Te paso con quien ve esto:\n\nDe: Juan Pérez <j@x.test>\nEnviado: lunes\nPara: yo\nTel directo 555-9999";
    assert.equal(stripQuotedReply(body), body);
  });

  it("keeps an Outlook separator followed by plain text", () => {
    const body = `${REPLY}\n\n----- Mensaje original -----\nAsunto: algo que todavía importa`;
    assert.equal(stripQuotedReply(body), body);
  });

  it("keeps a body whose quote marker is the very first character", () => {
    const body = "> solo texto citado, sin nada propio";
    assert.equal(stripQuotedReply(body), body);
  });

  it("never returns an empty string", () => {
    for (const body of ["> a", "On Mon, 3 Feb 2026, C <c@x.test> wrote:\n> a", "   \n> a"]) {
      assert.notEqual(stripQuotedReply(body).trim(), "");
    }
  });
});

describe("the markers themselves do not fire on prose", () => {
  it("a dated header needs a date or an address: 'El gerente escribió:' is someone's boss", () => {
    const body = "Hola,\nEl gerente escribió:\n'necesitamos 3 devs en marzo'\nTe confirmo el lunes.";
    assert.equal(quotedTailStart(body), -1);
    assert.equal(stripQuotedReply(body), body);
  });

  it("'On Friday Ana wrote:' is prose too, with no date or address in it", () => {
    const body = "Hi,\nOn Friday Ana wrote:\nwe need three seniors.\nLet me know.";
    assert.equal(quotedTailStart(body), -1);
  });

  it("a real dated header IS matched, so the rule above did not disable the marker", () => {
    assert.notEqual(quotedTailStart("x\nEl mar, 3 feb 2026 a las 10:12, C <c@x.test> escribió:"), -1);
    assert.notEqual(quotedTailStart("x\nOn Mon, 3 Feb 2026 at 10:12, C <c@x.test> wrote:"), -1);
  });

  it("a header must own its line: the same words mid-line are not a marker", () => {
    assert.equal(quotedTailStart("Te copio: On Mon, 3 Feb 2026, C <c@x.test> wrote: nada importante."), -1);
  });

  it("a '>' inside a sentence does not start a quote", () => {
    assert.equal(quotedTailStart("El margen es > 20% segun lo que vimos, asi que avancemos."), -1);
  });
});

/**
 * Real mail arrives with CRLF. Before `normalizeNewlines` the Outlook "From:/Sent:" marker matched NOTHING against a
 * "\r\n" body and the Gmail header only appeared to work because the "> " block below it matched instead — a marker
 * silently doing nothing, invisible to every fixture above because they are hand-written with "\n".
 */
describe("CRLF bodies, which is what actually arrives", () => {
  const reply = "Hola Cristian,\r\n\r\nGracias, hablemos el jueves.";
  const expected = "Hola Cristian,\n\nGracias, hablemos el jueves.";

  it("cuts a Gmail English header written with CRLF", () => {
    assert.equal(stripQuotedReply(`${reply}\r\n\r\nOn Mon, 3 Feb 2026 at 10:12, C <c@x.test> wrote:\r\n> old`), expected);
  });

  it("cuts a Gmail Spanish header written with CRLF", () => {
    assert.equal(stripQuotedReply(`${reply}\r\n\r\nEl mar, 3 feb 2026, C <c@x.test> escribió:\r\n> viejo`), expected);
  });

  it("finds a CRLF Outlook From:/Sent: block, which matched nothing before normalisation", () => {
    // It REFUSES to cut here (the block is plain text), but the marker must still be found, or the pattern is dead.
    assert.notEqual(quotedTailStart("Hola\r\n\r\nFrom: C <c@x.test>\r\nSent: Monday\r\nTo: Ana"), -1);
  });
});
