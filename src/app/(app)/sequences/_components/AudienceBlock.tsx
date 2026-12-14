import { Fragment } from "react";
import Link from "next/link";
import { DropdownMenu } from "@/components/DropdownMenu";
import { ChevronDownIcon, WarningIcon } from "@/components/icons";
import { fixMenuItems, formatColleagueBreakdown, holdKind, languagePick, memberLanguage, memberRegister, preferredStamp, registerClick, showsRegisterControl } from "@/lib/sequences/audienceCard";
import type { AudienceLanguage } from "@/lib/sequences/complianceAudience";
import { resolveCountry } from "@/lib/sequences/countryNames";
import { VOSEO_ISO } from "@/lib/sequences/spanishRegister";
import type { SpanishRegister } from "@/lib/outreach/spanishRegisterRule";
import type { MemberAudience } from "@/lib/sequences/audienceView";
import { countryNameEs, flagEmoji } from "@/lib/sequences/countryDisplay";
import type { DetailMember } from "@/lib/sequences/detailQueries";
import { fill, type SequenceLabels } from "@/lib/sequences/viewText";
import { stampLabel } from "@/lib/scheduledEmail/view";
import { fillStrong } from "@/lib/sequences/fillStrong";
import type { OnAction } from "./actions";

/** The "corregir" menu: links to the existing contact and company records, where the country is already editable. */
function FixMenu({ m, a, name, first, l }: { m: DetailMember; a: MemberAudience; name: string; first: string; l: SequenceLabels }) {
  const t = l.audience;
  return (
    <DropdownMenu trigger={<>{t.fix}<ChevronDownIcon className="icon" /></>} triggerClassName="btn btn-ghost btn-sm" ariaLabel={fill(t.fixAria, { name })}>
      <div className="menu-label">{t.fixMenuLabel}</div>
      {fixMenuItems(a, Boolean(m.companyKey && m.company)).map((item, i, all) => {
        if (item === "person") return <Link key={item} role="menuitem" className="menu-item" href={`/contacts/${m.personId}`}>{fill(t.fixPerson, { name: first })}</Link>;
        if (item === "company") return <Link key={item} role="menuitem" className="menu-item" href={`/companies/${encodeURIComponent(m.companyKey!)}`}>{fill(t.fixCompany, { company: m.company! })}</Link>;
        if (item === "phone") return <Link key={item} role="menuitem" className="menu-item" href={`/contacts/${m.personId}`}>{t.fixPhone}</Link>;
        // The company record lists only a few of its contacts; the Contacts list filtered by company shows every colleague.
        // Set apart from the fixes by a separator once there are three or more items (approved mockup).
        return (
          <Fragment key={item}>
            {all.length > 2 && <div className="menu-sep" />}
            <Link role="menuitem" className="menu-item" href={`/contacts?company=${encodeURIComponent(m.company!)}`}>{fill(t.rosterViewColleagues, { company: m.company! })}</Link>
          </Fragment>
        );
      })}
    </DropdownMenu>
  );
}

/** Why the audience resolved as it did: the same sentence the card and the language dialog show, so they cannot disagree. */
export function AudienceWhy({ m, name, l }: { m: DetailMember; name: string; l: SequenceLabels }) {
  const a = m.audience;
  if (!a?.audience) return null;
  const t = l.audience;
  const first = m.firstName?.trim() || name;
  const company = m.company ?? "";
  if (a.reason === "person_country") return <>{t.byPersonCountry} <strong>{first}</strong> ({a.evidence})</>;
  if (a.reason === "roster_consensus") {
    const agree = a.colleagues?.agree ?? 0;
    return <>{t.rosterBy} <strong>{fill(t.rosterColleagues, { n: agree })}</strong>{company.trim() && <> {fill(t.rosterAt, { company })}</>} ({a.isoName})<br />{fill(t.rosterNote, { name: first, k: agree, total: a.colleagues?.of ?? 0 })}{a.companyIgnored && <><br />{fill(t.rosterCompanyIgnored, { filed: a.companyIgnored })}</>}</>;
  }
  if (a.reason === "company_country") return <>{t.byCompanyCountry} <strong>{company}</strong> ({a.evidence})<br />{fill(t.noOwnCountry, { name: first })}{!a.colleaguesDisagree && a.colleaguesKnown > 0 && <><br />{t.companyUncontradicted}</>}</>;
  if (a.reason === "posting_markets") return <>{t.byPostings} <strong>{t.postingsStrong}</strong> {fill(t.postingsOf, { company })} ({a.evidence === "latam" ? t.zoneLatam : t.zoneUs})<br />{fill(t.postingsNote, { name: first })}</>;
  return <>{t.byPhone} <span className="badge badge-outline">{a.evidence}</span></>;
}

/**
 * The language control of the card: a two-option `segmented` (es / en; pt never reaches a sequence, see AudienceLanguage), no popup.
 * A click sets THIS member's choice, or clears it when the click names the language the system resolves anyway (languagePick), through
 * the same chooseDraftLanguage / clearDraftLanguage writes as before. It never regenerates: an existing draft keeps its text and the
 * mismatch alert says so. Disabled for a read-only viewer. The dialog asked at generate time is a separate, untouched question.
 */
function LanguageSegmented({ m, name, current, lockTitle, onAction, l }: { m: DetailMember; name: string; current: AudienceLanguage; lockTitle?: string; onAction?: OnAction; l: SequenceLabels }) {
  const t = l.audience;
  const options: [AudienceLanguage, string][] = [["es", t.languageEsOption], ["en", t.languageEnOption]];
  return (
    <span className="segmented" role="group" aria-label={`${t.languageGroupAria}: ${name}`}>
      {options.map(([language, label]) => (
        <button key={language} type="button" className={language === current ? "on" : undefined} aria-pressed={language === current} disabled={!onAction || lockTitle !== undefined} title={lockTitle}
          onClick={() => {
            const pick = languagePick(m, language);
            if (pick.kind === "set") void onAction?.({ type: "setLanguage", memberId: m.memberId, language: pick.language });
            else if (pick.kind === "reset") void onAction?.({ type: "resetLanguage", memberId: m.memberId });
          }}>{label}</button>
      ))}
    </span>
  );
}

/**
 * The register control of the card, a second `segmented` right after the language one (approved mockup registro-voseo.html, states 1-4).
 * Same contract as LanguageSegmented: a click sets THIS member's choice, or clears it when the click names what the system resolves anyway
 * (registerPick, through registerClick); a click on what is already in force does nothing; it never regenerates; disabled for a read-only
 * viewer. The CALLER decides whether it exists: for an English draft it is absent, not disabled (showsRegisterControl).
 */
function RegisterSegmented({ m, name, current, lockTitle, onAction, l }: { m: DetailMember; name: string; current: SpanishRegister; lockTitle?: string; onAction?: OnAction; l: SequenceLabels }) {
  const t = l.audience;
  const options: [SpanishRegister, string][] = [["neutral", t.registerNeutralOption], ["voseo", t.registerVoseoOption]];
  return (
    <span className="segmented" role="group" aria-label={`${t.registerGroupAria}: ${name}`}>
      {options.map(([register, label]) => (
        <button key={register} type="button" className={register === current ? "on" : undefined} aria-pressed={register === current} disabled={!onAction || lockTitle !== undefined} title={lockTitle}
          onClick={() => {
            const pick = registerClick(m, register);
            if (pick.kind === "set") void onAction?.({ type: "setRegister", memberId: m.memberId, register: pick.register });
            else if (pick.kind === "reset") void onAction?.({ type: "resetRegister", memberId: m.memberId });
          }}>{label}</button>
      ))}
    </span>
  );
}

/** Language and legal address the draft will use, and WHY: the same chain as the draft itself (audienceView.ts). */
export function AudienceBlock({ m, name, l, onAction, lockTitle }: { m: DetailMember; name: string; l: SequenceLabels; onAction?: OnAction; lockTitle?: string }) {
  const a = m.audience;
  if (!a) return null;
  const t = l.audience;
  const first = m.firstName?.trim() || name;
  // "corregir" survives only on a HOLD, where the roster and phone links have no other home; with an audience the country line replaces it.
  const fix = a.audience ? null : <FixMenu m={m} a={a} name={name} first={first} l={l} />;

  if (!a.audience) {
    const kind = holdKind(a, m.company);
    const text =
      kind === "splitRoster" ? fill(t.holdSplitRoster, { company: m.company!, k: a.colleagueCountries.length, breakdown: formatColleagueBreakdown(a.colleagueCountries, t.rosterListAnd), name: first })
      : kind === "noSignal" ? t.holdNoSignal
      : fill(kind === "sanctioned" ? t.holdSanctioned : t.holdUnrecognised, { value: a.reason === "roster_consensus" ? (a.isoName ?? "") : (a.evidence ?? "") });
    return (
      <div className="alert alert-danger" role="alert">
        <WarningIcon className="icon" />
        <div className="grow"><strong>{fill(t.holdTitle, { name })}</strong> {text}{m.preferredLanguage && <> {fill(t.holdPreferredNote, { lang: m.preferredLanguage.language === "es" ? t.langEs : t.langEn })}</>}</div>
        {fix}
      </div>
    );
  }

  const company = m.company ?? "";
  const choice = m.languageChoice ?? null;
  const preferred = m.preferredLanguage ?? null;
  const { language, source, baseline } = memberLanguage(m)!;
  const word = (lang: string) => (lang === "es" ? t.langEs : t.langEn);
  const lc = l.languageChoice;
  const why = <AudienceWhy m={m} name={name} l={l} />;
  // The register exists only for a Spanish draft (state 5 of the mockup): `register` is null for English and the control, badge and sentence all vanish.
  const register = showsRegisterControl(m) ? memberRegister(m) : null;
  const registerChoice = m.registerChoice ?? null;
  const registerWord = (r: SpanishRegister) => (r === "voseo" ? t.registerVoseoOption : t.registerNeutralOption);
  // Why the register is what it is. The company is named only when it was NOT used and differs (state 2): a filed country that is also
  // Argentina has nothing to explain.
  const filedCompanyCountry = m.companyCountry?.trim() || null;
  const registerWhy = register && (
    register.source === "chosen"
      ? fillStrong(t.registerChosenBy, { by: registerChoice?.byName ?? "?", when: registerChoice?.at ? stampLabel(registerChoice.at) : "", resolved: registerWord(register.baseline) }, ["by", "resolved"])
      : register.register === "voseo"
        ? <>{fillStrong(t.registerWhyVoseo, { form: t.registerFormVoseo }, ["form"])}{company.trim() && filedCompanyCountry && resolveCountry(filedCompanyCountry) !== VOSEO_ISO && <><br />{fill(t.registerCompanyNotLooked, { company, filed: filedCompanyCountry })}</>}</>
        : fillStrong(a.reason === "company_country" ? t.registerWhyCompanyCountry : t.registerWhyNeutral, { form: t.registerFormNeutral }, ["form"])
  );
  // The language reason and the address reason are independent: with a preference deciding, the reason names who set it and what
  // the system would have resolved without it, and the address keeps its own line (addressNote) with its own reason.
  // No "cargado por" when there is no history row to quote, and no "sin esa preferencia" when the audience would have said the same.
  const stamp = preferred ? preferredStamp(preferred) : null;
  const preferredNote = source === "preferred" && preferred && <>{fillStrong(t.preferredBy, { name: first }, ["name"])}{stamp && <> {fillStrong(lc.preferredStamp, stamp, ["by"])}</>}.{a.audience.language !== language && <> {fill(t.preferredWithout, { resolved: word(a.audience.language) })}</>}<br />{lc.addressNote} {why}</>;
  return (
    <div className="stack-sm" aria-label={t.label}>
      <div className="row wrap" style={{ gap: ".5rem" }}>
        <span aria-hidden="true">{source !== "audience" ? flagEmoji(language === "es" ? "AR" : "US") : a.iso ? flagEmoji(a.iso) : "🌐"}</span>
        <LanguageSegmented m={m} name={name} current={language} lockTitle={lockTitle} onAction={onAction} l={l} />
        {choice && <span className="badge badge-info">{lc.chosenBadge}</span>}
        {choice && onAction && <button type="button" className="btn btn-ghost btn-sm" disabled={lockTitle !== undefined} title={lockTitle} onClick={() => void onAction({ type: "resetLanguage", memberId: m.memberId })}>{fill(lc.menuReset, { resolved: word(baseline) })}</button>}
        {source === "preferred" && <span className="badge badge-info">{lc.badgePreferred}</span>}
        {register && <RegisterSegmented m={m} name={name} current={register.register} lockTitle={lockTitle} onAction={onAction} l={l} />}
        {register && registerChoice && <span className="badge badge-info">{t.registerChosenBadge}</span>}
        {register && registerChoice && onAction && <button type="button" className="btn btn-ghost btn-sm" disabled={lockTitle !== undefined} title={lockTitle} onClick={() => void onAction({ type: "resetRegister", memberId: m.memberId })}>{fill(t.registerReset, { resolved: registerWord(register.baseline) })}</button>}
        <span className="meta">·</span>
        {/* Labelled because unlabelled it reads as a fact about the CONTACT. The owner, who commissioned this screen,
            saw "Chile ... Miami" and asked whether Miami was where she lives. It is ours: the postal address CAN-SPAM
            puts in the footer. Reuses the dialog's own `addressLabel` ("Dirección legal") rather than inventing a
            second word for one thing. */}
        <span className="meta">{lc.addressLabel}:</span>
        <strong title={lc.addressCardTitle}>{a.audience.address === "mdp" ? t.addrMdp : t.addrMiami}</strong>
      </div>
      <div className="meta">↳ {choice ? <>{lc.chosenBy} <strong>{choice.byName ?? "?"}</strong> {fill(lc.chosenOn, { when: choice.at ? stampLabel(choice.at) : "", resolved: word(baseline) })}<br />{lc.addressNote} {why}</> : preferredNote || why}{registerWhy && <><br />{registerWhy}</>}</div>
      {company.trim() && a.colleaguesDisagree && a.reason === "company_country" && (
        <div className="alert alert-warn" style={{ padding: "var(--space-sm) var(--space-md)" }}>
          <div>{fill(t.companyDespiteSplit, { company, filed: a.evidence ?? "", breakdown: formatColleagueBreakdown(a.colleagueCountries, t.rosterListAnd) })}</div>
        </div>
      )}
      {company.trim() && a.colleaguesDisagree && a.reason !== "company_country" && (
        <div className="alert alert-warn" style={{ padding: "var(--space-sm) var(--space-md)" }}>
          <div>
            <strong>{fill(t.rosterSplitTitle, { company, k: a.colleagueCountries.length })}</strong>{" "}
            {fill(t.rosterSplitBody, { breakdown: formatColleagueBreakdown(a.colleagueCountries, t.rosterListAnd) })}
            {a.reason === "phone" && <> <span className="meta">{fill(t.rosterSplitToPhone, { name: first })}</span></>}
          </div>
        </div>
      )}
      {a.unusedPhone && (
        <div className="meta">
          {t.unusedPhoneBefore} <span className="badge badge-outline">{a.unusedPhone.number}</span> {fill(t.unusedPhoneAfter, { country: countryNameEs(a.unusedPhone.iso) })}{" "}
          {a.reason === "company_country" ? t.unusedPhoneByCompany : t.unusedPhoneByPostings}
        </div>
      )}
    </div>
  );
}
