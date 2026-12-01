/**
 * Read-only: how much of the prompt's per-message history budget is eaten by
 * QUOTED text the contact never wrote?
 *
 * The prompt keeps the first MAX_HISTORY_MESSAGE_CHARS (600) of each history
 * message (messagePrompt.ts) and `emailRowsToHistory` passes the body through
 * untouched. A reply composed in Gmail or Outlook very often opens with the
 * quoted previous mail ("On ... wrote:", "El ... escribió:", "> ..."), so the
 * model can spend its whole window on words we already sent before reaching
 * the one sentence the contact actually typed.
 *
 * Now that Sequences feed history too, this is worth a number rather than a
 * hunch: the step 2 reminder path reads the BD's OWN outbound mail, which is
 * never quoted, so the question is specifically about the INBOUND replies the
 * contact-record generator reads.
 *
 * GUARD SCOPE (README rule 1): the guard covers the one connection it is set
 * on, not the pool; every read here is sequential and issues no write.
 *
 * Usage: npx tsx --env-file=.env scripts/measure/history-quote-waste.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";

const BUDGET = 600;

/** Where the quoted block starts, or -1. Deliberately conservative: only unambiguous markers. */
function quoteStart(body: string): number {
  const patterns = [
    /^\s*>/m,
    /\n\s*El .{3,60} escribi[óo]:/,
    /\n\s*On .{3,80} wrote:/,
    /\n-{2,}\s*Mensaje original\s*-{2,}/i,
    /\n-{2,}\s*Original Message\s*-{2,}/i,
    /\n\s*De:\s.+\nEnviado:/,
    /\n\s*From:\s.+\nSent:/,
  ];
  let best = -1;
  for (const p of patterns) {
    const m = body.match(p);
    if (m?.index !== undefined && (best === -1 || m.index < best)) best = m.index;
  }
  return best;
}

async function main() {
  await db.execute(sql`set session characteristics as transaction read only`);

  const rows = [
    ...(await db.execute<{ body_text: string | null; direction: string }>(sql`
      select m.body_text, m.direction
      from email_message m
      where m.direction <> 'outbound' and m.is_automatic = false and m.body_text is not null
      order by m.sent_at desc
      limit 500
    `)),
  ];

  let quoted = 0;
  let starvedNow = 0;
  let savedBy = 0;
  for (const r of rows) {
    const body = (r.body_text ?? "").trim();
    const at = quoteStart(body);
    if (at < 0) continue;
    quoted++;
    const real = body.slice(0, at).trim();
    // "Starved" = today the 600-char window does not even reach the end of
    // what the contact wrote, because the quote pushed it out.
    if (body.length > BUDGET && real.length < body.length) savedBy += Math.min(body.length, 2000) - real.length;
    if (at < BUDGET && body.length > BUDGET) starvedNow++;
  }

  console.log(`=== inbound, non-automatic messages sampled (newest first): ${rows.length} ===`);
  console.log(`  carry a quoted block            : ${quoted} (${rows.length ? ((quoted / rows.length) * 100).toFixed(1) : "0"}%)`);
  console.log(`  of those, longer than the ${BUDGET}-char window: ${starvedNow}`);
  console.log(`  average characters the strip would free, per quoted message: ${quoted ? Math.round(savedBy / quoted) : 0}`);
  console.log(
    starvedNow === 0
      ? `\n  Nothing is being starved today: stripping quotes would change no prompt. Leave it.`
      : `\n  ${starvedNow} messages spend part of their window on text we already sent.`,
  );

  process.exit(0);
}

void main();
