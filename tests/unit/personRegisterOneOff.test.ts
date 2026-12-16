/** The register on the one-off doors (record dialog, reply dialog, bulk): read strictly at the boundary, defaulted from the person's OWN country. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { REGISTER_FIELD, parsePersonMessageForm, readRegisterChoice } from "@/lib/outreach/personMessageForm";
import { personRegisterDefault } from "@/lib/outreach/personRegister";
import { buildPersonMessageInput } from "@/lib/outreach/personMessageInput";

const form = (entries: Record<string, string | Blob>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};

test("only the exact values voseo and neutral read as a choice; everything else is unset", () => {
  assert.equal(readRegisterChoice(form({ [REGISTER_FIELD]: "voseo" })), "voseo");
  assert.equal(readRegisterChoice(form({ [REGISTER_FIELD]: "neutral" })), "neutral");
  for (const bad of ["", "VOSEO", " voseo", "vos", "tu", "true", "on"]) assert.equal(readRegisterChoice(form({ [REGISTER_FIELD]: bad })), null, bad);
  assert.equal(readRegisterChoice(form({ [REGISTER_FIELD]: new Blob(["voseo"]) })), null, "a File is not a choice");
  assert.equal(readRegisterChoice(new FormData()), null);
  // Mutation caught: trusting the raw string (a forged value would reach the prompt) or a case-insensitive match.
});

test("the parsed request carries the register only when the form had a valid one", () => {
  assert.equal(parsePersonMessageForm(form({ [REGISTER_FIELD]: "voseo" }), "es").register, "voseo");
  assert.equal("register" in parsePersonMessageForm(form({ [REGISTER_FIELD]: "junk" }), "es"), false, "absent, not undefined");
});

test("the default is the person's OWN country: Argentina is voseo, the rest and the unknown are neutral", () => {
  for (const ar of ["Argentina", "argentina", " Argentina "]) assert.equal(personRegisterDefault(ar), "voseo", ar);
  for (const other of ["Mexico", "Uruguay", "United States", "", "  ", null, undefined]) assert.equal(personRegisterDefault(other), "neutral", String(other));
  // Mutation caught: widening the rule to Uruguay/Paraguay (owner scoped it to Argentina) or reading the company.
});

test("the generator falls back to the person's own country only when the request carries no register", () => {
  const src = readFileSync("src/lib/outreach/generatePersonMessage.ts", "utf8");
  assert.match(src, /register: request\.register \?\? personRegisterDefault\(row\.country\)/);
  assert.ok(!/personRegisterDefault\(row\.company/.test(src), "never the company's country");
});

test("an absent register leaves the person input without the key; a set one rides through", () => {
  const base = { person: { firstName: "A", lastName: "B", jobTitle: null, roleGroup: null, industry: null, companyKey: null, company: null }, connection: null, signalBodies: [], company: null, senderName: "C", language: "es" as const, channel: "email" as const };
  assert.equal("register" in buildPersonMessageInput(base), false);
  assert.equal(buildPersonMessageInput({ ...base, register: "voseo" }).register, "voseo");
});
