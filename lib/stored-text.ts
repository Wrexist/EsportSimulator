/**
 * Display-time translation for English text that older code wrote into the
 * save: weekly report labels and causes, ledger lines, injury names. The save
 * keeps the English so reports and ledgers stay stable across languages; this
 * maps it to the active language when it is shown.
 *
 * Lookup order for each " · " segment:
 *  1. an exact entry in locales/en/stored.ts (svd.*),
 *  2. any other interface string with exactly the same English text
 *     (attribute names, archetypes, focus labels...),
 *  3. a known pattern ("Recovered from X", "Drill: X", "Leader +10%"),
 *     whose parts are translated the same way,
 *  4. the English as written.
 */

import { EN } from "@/locales/en"
import { formatDecimal, getLocale, intlLocale, liveTextRef, ordinalLabel, setStoredTextResolver, t, tn, tRef } from "@/lib/i18n"
import { divisionName, stageName } from "@/lib/display-names"
import { currentEventName } from "@/lib/tournament-instances"

type Rule = [RegExp, (m: RegExpMatchArray) => string]

/** English archetype label → its key ("Professional" → arch.PROFESSIONAL.label), from the English table. */
const ARCHETYPE_BY_LABEL = new Map(Object.entries(EN as Record<string, string>).filter(([k]) => /^arch\.[A-Z]+\.label$/.test(k)).map(([k, v]) => [v, k]))
// The labels are plain words ("Professional", "Hothead"): no regex characters to escape.
const ARCHETYPE_FACTOR = new RegExp(`^(${[...ARCHETYPE_BY_LABEL.keys()].join("|")}) ([+−-]\\d+%)$`)

let reverse: Map<string, string> | null = null

function reverseIndex(): Map<string, string> {
    if (reverse) return reverse
    const map = new Map<string, string>()
    const entries = Object.entries(EN as Record<string, string>)
    // svd.* first so the stored-text table wins over a same-text key elsewhere.
    for (const [k, v] of entries) if (k.startsWith("svd.") && !k.startsWith("svd.p.")) map.set(v, k)
    for (const [k, v] of entries) {
        if (map.has(v) || v.includes("{{") || /\.(one|few|many|other)$/.test(k) || k.startsWith("svd.p.")) continue
        map.set(v, k)
    }
    reverse = map
    return map
}

const plural = (n: number, key: string, params: Record<string, string | number> = {}) => tn(key, n, params)

const RULES: Rule[] = [
    [/^Recovered from (.+)$/, m => t("svd.p.recovered", { injury: segment(m[1]) })],
    [/^Contract extended to week (\d+)$/, m => t("svd.p.extended", { week: m[1] })],
    [/^Contract now ends week (\d+)$/, m => t("svd.p.endsWeek", { week: m[1] })],
    [/^If you don't answer by [Ww]eek (\d+), the club (.+)\.$/, m => t("dl.note", { week: m[1], consequence: segment(m[2]) })],
    [/^If you don't answer by [Ww]eek (\d+), you (.+)\.$/, m => t("dl.noteYou", { week: m[1], consequence: segment(m[2]) })],
    [/^Unanswered: (.+)$/, m => t("svd.p.unanswered", { what: segment(m[1]) })],
    [/^Staff answered: (.+)$/, m => t("svd.p.staffAnswered", { what: segment(m[1]) })],
    [/^Drill: (.+)$/, m => t("svd.p.drill", { drill: segment(m[1]) })],
    [/^Match vs (.+)$/, m => t("svd.p.matchVs", { opp: m[1] })],
    [/^Forfeit win vs (.+)$/, m => t("svd.p.forfeitWin", { opp: m[1] })],
    [/^Forfeit loss vs (.+)$/, m => t("svd.p.forfeitLoss", { opp: m[1] })],
    [/^Beat (.+) (\d+[–-]\d+)$/, m => t("svd.p.beat", { opp: m[1], score: m[2] })],
    [/^Lost to (.+) (\d+[–-]\d+)$/, m => t("svd.p.lostTo", { opp: m[1], score: m[2] })],
    [/^(\d+) rest days?$/, m => plural(Number(m[1]), "svd.p.restDays")],
    // I18N-13: the factor with the language's decimal mark ("×1,15").
    [/^coach ×([\d.]+)$/, m => t("svd.p.coach", { x: formatDecimal(Number(m[1]), 2) })],
    [/^training facility L(\d+)$/, m => t("svd.p.trainingFacility", { level: m[1] })],
    [/^recovery room L(\d+)$/, m => t("svd.p.recoveryRoom", { level: m[1] })],
    [/^mentored ([+−-]\d+%)$/, m => t("svd.p.mentored", { pct: m[1] })],
    [/^(.+)'s contract ends in (\d+) weeks?$/, m => plural(Number(m[2]), "svd.p.contractEnds", { name: m[1] })],
    [/^(.+): (.+), (\d+) weeks? out$/, m => plural(Number(m[3]), "svd.p.injuredOut", { name: m[1], injury: segment(m[2]) })],
    [/^(.+) left the club \((.+)\)$/, m => t("svd.p.leftClub", { name: m[1], cause: segment(m[2].charAt(0).toUpperCase() + m[2].slice(1)) })],
    [/^Finances: (.+)$/, m => t("svd.p.finances", { state: t(`svd.fin.${m[1].toUpperCase()}`) })],
    // SMOKE-B-03: the live-match split adds " this week" (engine/ranking-report.ts).
    [/^Other clubs' results this week(.*)$/, m => t("svd.p.otherResultsWeek") + (m[1] ? others(m[1]) : "")],
    [/^Other clubs' results(.*)$/, m => t("svd.p.otherResults") + (m[1] ? others(m[1]) : "")],
    // SMOKE-B-02: unanswered job offers and bids saved before they carried keys
    [/^Job offer from (.+)$/, m => t("svd.p.jobOfferFrom", { club: m[1] })],
    [/^Bid for (.+)$/, m => t("svd.p.bidFor", { name: m[1] })],
    // SMOKE-B-01: a pro's default answer to a club offer
    [/^Stay at (.+)$/, m => t("pcr.offer.stay", { club: m[1] })],
    // SMOKE-B-04: event titles named as a week cause before causes carried keys
    [/^Happy birthday, (.+)!$/, m => t("rnd.birthday.t", { name: m[1] })],
    [/^Interview request: (.+)$/, m => t("rnd.interview.t", { outlet: m[1] })],
    [/^Fan milestone: (.+) followers!$/, m => t("rnd.fans.t", { count: m[1] })],
    [/^Rivalry heats up: (.+)$/, m => t("rnd.rivalry.t", { club: m[1] })],
    [/^(.+) equipment deal$/, m => t("rnd.gear.t", { brand: m[1] })],
    [/^Coaching offer: (.+)$/, m => t("leg.coach.t", { legend: m[1] })],
    [/^Injury report: (.+)$/, m => t("ev.injury.t", { name: m[1] })],
    [/^(.+)'s workload is high$/, m => t("ev.workload.t", { name: m[1] })],
    [/^(.+) has a knock: (.+)$/, m => t("ev.knock.t", { name: m[1], injury: segment(m[2]) })],
    // Ledger lines
    [/^Transfer Fee: (.+)$/, m => t("svd.p.transferFee", { name: m[1] })],
    [/^Signing Bonus: (.+)$/, m => t("svd.p.signingBonus", { name: m[1] })],
    [/^Transfer Received: (.+)$/, m => t("svd.p.transferReceived", { name: m[1] })],
    [/^Sell-on owed: (.+)$/, m => t("svd.p.sellOnOwed", { name: m[1] })],
    // I18N-06 (2026-11-28): another club paid a release clause (engine/ai/transfer-market.ts).
    [/^Release clause: (.+)$/, m => t("svd.p.releaseClause", { name: m[1] })],
    [/^Sell-on: (.+)$/, m => t("svd.p.sellOn", { name: m[1] })],
    [/^Contract settlement: (.+) \((\d+) weeks\)$/, m => t("svd.p.settlement", { name: m[1], weeks: m[2] })],
    [/^Specialist treatment for (.+)$/, m => t("svd.p.treatment", { name: m[1] })],
    [/^Hired (.+) \((\w+)\) - Sign-on Fee$/, m => t("svd.p.hired", { name: m[1], role: known(`staffRole.${m[2].toLowerCase()}`, m[2]) })],
    [/^Staff severance: (.+)$/, m => t("svd.p.staffSeverance", { name: m[1] })],
    [/^Legend coach signing — (.+)$/, m => t("svd.p.legendCoach", { name: m[1] })],
    [/^Manager signing bonus - (.+)$/, m => t("svd.p.managerBonus", { club: m[1] })],
    [/^Merch Store Upgrade to Level (\d+)$/, m => t("svd.p.merchUpgrade", { level: m[1] })],
    [/^Youth Academy — Upgrade to Level (\d+)$/, m => t("svd.p.academyUpgrade", { level: m[1] })],
    [/^(\w+) Facility — Upgrade to Level (\d+)$/, m => t("svd.p.facilityUpgrade", { facility: known(`fac.${m[1]}.name`, m[1]), level: m[2] })],
    [/^(\w+) Facility — Construction$/, m => t("svd.p.facilityBuild", { facility: known(`fac.${m[1]}.name`, m[1]) })],
    // SQUAD-26: rows since then keep the English the key gives ("Performance Centre: construction").
    [/^(.+): upgrade to level (\d+)$/, m => t("svd.p.facilityUpgrade", { facility: segment(m[1]), level: m[2] })],
    [/^(.+): construction$/, m => t("svd.p.facilityBuild", { facility: segment(m[1]) })],
    [/^Activity income: (.+)$/, m => t("svd.p.activityIncome", { name: segment(m[1]) })],
    [/^Activity: (.+)$/, m => t("svd.p.activity", { name: segment(m[1]) })],
    [/^Booked: (.+)$/, m => t("svd.p.booked", { name: segment(m[1]) })],
    [/^Goal Reached: (.+)$/, m => t("svd.p.goalReached", { goal: segment(m[1]) })],
    [/^Match win contract bonus: (.+)$/, m => t("svd.p.winBonus", { name: m[1] })],
    [/^MVP contract bonus: (.+)$/, m => t("svd.p.mvpBonus", { name: m[1] })],
    [/^Appearance contract bonus: (.+)$/, m => t("svd.p.appearanceBonus", { name: m[1] })],
    [/^Title contract bonus \((.+)\): (.+)$/, m => t("svd.p.titleBonus", { tournament: m[1], name: m[2] })],
    [/^Board backing — exceptional season$/, () => t("svd.p.boardBackingExceptional")],
    [/^Board backing — successful season$/, () => t("svd.p.boardBackingSuccessful")],
    [/^Role training: (.+) → (.+)$/, m => t("svd.p.roleTraining", { name: m[1], role: known(`market.role.${m[2]}`, known(`tr.role.${m[2]}`, segment(m[2]))) })],
    [/^Role training cancelled — refund: (.+)$/, m => t("svd.p.roleTrainingRefund", { name: m[1] })],
    [/^Equipment purchase: (.+)$/, m => t("svd.p.equipment", { item: known(`gear.item.${m[1]}`, segment(m[1])) })],
    [/^Weapon drill: (.+) \((.+)\)$/, m => t("svd.p.weaponDrill", { drill: segment(m[1]), name: m[2] })],
    [/^(.+) - (\d+)(?:st|nd|rd|th) Place$/, m => t("svd.p.placement", { tournament: m[1], place: ordinalLabel(Number(m[2])) })],
    [/^(.+) split (\S+) prize: (\d+)(?:st|nd|rd|th) place$/, m => t("svd.p.splitPrize", { division: m[1], split: m[2], place: ordinalLabel(Number(m[3])) })],
    // Board confidence causes (engine/board-expectations.ts) and objectives
    [/^Results: (\d+) won, (\d+) lost$/, m => t("svd.p.results", { w: m[1], l: m[2] })],
    [/^(On track|Behind target|League objective met|League objective missed): (\d+)\w* in (.+) \(target (\d+)\w*\)$/, m => t(`svd.p.league.${LEAGUE_STATE[m[1]]}`, { pos: ordinalLabel(Number(m[2])), division: divisionName(m[3]), target: ordinalLabel(Number(m[4])) })],
    [/^Finances at risk: (\d+) weeks? of runway$/, m => plural(Number(m[1]), "svd.p.runwayRisk")],
    [/^Financial crisis: (\d+) weeks? of runway$/, m => plural(Number(m[1]), "svd.p.runwayCrisis")],
    [/^Trophy ambition (met|missed): (\d+) won \(target (\d+)\)$/, m => t(`svd.p.trophies.${m[1]}`, { won: m[2], target: m[3] })],
    [/^Budget discipline (on track|missed): (\S+) in the bank \(target (\S+)\)$/, m => t(`svd.p.budget.${m[1] === "missed" ? "missed" : "ok"}`, { amount: m[2], target: m[3] })],
    [/^Season ranking (met|missed): #(\d+)(?:, (\d+) troph(?:y|ies))? \(target #(\d+)\)$/, m => t(`svd.p.rank.${m[1]}`, { rank: m[2], trophies: m[3] ? plural(Number(m[3]), "svd.p.rankTrophies") : "", target: m[4] })],
    [/^Season (\d+) board review: expectations (exceeded|met|missed|failed)$/, m => t("svd.p.seasonReview", { season: m[1], verdict: t(`svd.verdict.${m[2]}`) })],
    [/^Win promotion from (.+) \(top (\d+)\)$/, m => t("brd.obj.promotion", { division: divisionName(m[1]), n: Number(m[2]) })],
    [/^Avoid relegation from (.+) \((\d+)\w* or better\)$/, m => t("brd.obj.avoid", { division: divisionName(m[1]), position: ordinalLabel(Number(m[2])) })],
    [/^Finish (\d+)\w* or better in (.+)$/, m => t("brd.obj.finish", { position: ordinalLabel(Number(m[1])), division: divisionName(m[2]) })],
    [/^Win (.+ Division \d+)$/, m => t("brd.obj.winDivision", { division: divisionName(m[1]) })],
    [/^Finish the season ranked #(\d+) or better$/, m => t("brd.obj.ranking", { rank: m[1] })],
    [/^Budget discipline: end the season with at least (\S+) in the bank$/, m => t("brd.obj.finance", { amount: m[1] })],
    [/^Ambition: lift a trophy this season$/, () => tn("brd.obj.trophies", 1)],
    [/^Ambition: lift (\d+) trophies this season$/, m => tn("brd.obj.trophies", Number(m[1]))],
    [/^Dismissed by (.+)$/, m => t("svd.p.dismissedBy", { club: m[1] })],
    [/^Beat (.+)$/, m => t("svd.p.beatTeam", { opp: m[1] })],
    [/^Lost to (.+)$/, m => t("svd.p.lostToTeam", { opp: m[1] })],
    [/^Won (.+)$/, m => t("svd.p.wonEvent", { event: m[1] })],
    // Career milestones, eliminations and manager levels saved before they carried translation keys
    [/^(\d+) career wins!$/, m => tn("evn.ms.wins", Number(m[1]))],
    [/^(\d+) trophies in the cabinet!$/, m => tn("evn.ms.trophies", Number(m[1]))],
    [/^([\d,]+) team kills!$/, m => countLine("evn.ms.kills", Number(m[1].replace(/,/g, "")))],
    [/^([\d.]+)(k|M) followers reached!$/, m => countLine("evn.ms.followers", Math.round(Number(m[1]) * (m[2] === "M" ? 1_000_000 : 1_000)))],
    [/^(\d+)-match win streak!$/, m => tn("evn.ms.streak", Number(m[1]))],
    [/^Tournament Elimination$/, () => t("evn.elim.t")],
    [/^Your team has been eliminated from (.+?)\.?$/, m => t("evn.elim.m", { event: m[1] })],
    [/^Manager leveled up to Level (\d+)!$/, m => t("evn.mgrLevel.m", { level: m[1] })],
    // Ledger: the league payment names its division; ranking causes name the competition and its weight
    [/^League central payment \((.+)\)$/, m => t("svd.p.leaguePayment", { division: divisionName(m[1]) })],
    [/^(.+) \((League|Qualifier|([SABC])-Tier)( playoffs)?\)$/, m => {
        const kind = m[3] ? t(`common.tier.${m[3]}_TIER`) : m[2] === "League" ? t("svd.league") : t("svd.cmp.qualifier")
        return `${segment(m[1])} (${m[4] ? t("svd.cmp.playoffs", { tier: kind }) : kind})`
    }],
    // Swiss rounds carry their record in brackets: the stage name, not the generic bracket rule (I18N-05).
    [/^Swiss Round \d+ \([^)]+\)$/, m => stageName(m[0])],
    // Week causes the engine and store write in English (I18N-02, I18N-04)
    [/^Natural growth \(age (\d+)\)$/, m => t("svd.p.naturalGrowthAge", { age: m[1] })],
    [/^Age decline \(age (\d+)\)$/, m => t("svd.p.ageDeclineAge", { age: m[1] })],
    [/^Released (.+)$/, m => t("svd.p.released", { name: m[1] })],
    [/^Paid less than (.+)$/, m => t("svd.p.paidLessThan", { name: m[1] })],
    [/^Benched (\d+) match(?:es)?$/, m => plural(Number(m[1]), "svd.p.benched")],
    [/^Mastered (\w+) as secondary role$/, m => t("moment.roleMastered", { role: known(`tr.role.${m[1].toLowerCase()}`, known(`market.role.${m[1]}`, m[1])) })],
    [/^You told the press, "(.+)"$/, m => t("sl.toldPress", { answer: segment(m[1]) })],
    [/^Press conference: "(.+)"$/, m => t("svd.p.pressAnswer", { answer: segment(m[1]) })],
    [/^Your team forfeited against (.+): only (\d) ?\/5 players were available\.$/, m => t("evn.forfeit.lost", { team: m[1], n: m[2] })],
    [/^(.+) forfeited your match — win by default!$/, m => t("evn.forfeit.won", { team: m[1] })],
    // Legend achievement lines (engine/legendary-players-data.ts, I18N-07); one-offs are exact svd.legend.* entries
    [/^(?:(\d+)x )?Major [Cc]hampion$/, m => tn("moment.major", Number(m[1] ?? 1))],
    [/^(\d+)x Player of the Year$/, m => plural(Number(m[1]), "svd.p.legend.poty")],
    [/^(\d+)x Major MVP$/, m => plural(Number(m[1]), "svd.p.legend.majorMvp")],
    [/^Major [Cc]hampion (\d{4})$/, m => t("svd.p.legend.majorYear", { year: m[1] })],
    [/^Best Player (\d{4}(?:-\d{4})?)$/, m => t("svd.p.legend.bestPlayer", { year: m[1] })],
    [/^Best AWPER (\d{4})$/, m => t("svd.p.legend.bestAwper", { year: m[1] })],
    // Budget warnings saved before they carried translation keys (I18N-03)
    [/^Budget is getting tight\. You have (\d+) weeks? of runway remaining\. Consider reducing expenses\.$/, m => plural(Number(m[1]), "evn.budget.TIGHT")],
    [/^Financial warning! Only (\d+) weeks? of runway left\. Cut costs or find new income sources urgently\.$/, m => plural(Number(m[1]), "evn.budget.RISK")],
    [/^CRITICAL: Team finances in crisis! (\d+) weeks? until insolvency\. Players are losing morale\.$/, m => plural(Number(m[1]), "evn.budget.CRISIS")],
    [/^Team is INSOLVENT\. This is week (\d+) of 8 consecutive insolvent settlements before the club disbands\. Restore a positive balance by a weekly settlement to reset this counter\.$/, m => t("evn.budget.INSOLVENT", { week: m[1] })],
    // "Unhappy player (ace)": a label with a name in brackets.
    [/^(.+) \(([^()]+)\)$/, m => `${segment(m[1])} (${m[2]})`],
    // I18N-13: a training cause's archetype factor ("Professional +20%") is the archetype, not a club tier of the same English.
    [ARCHETYPE_FACTOR, m => `${t(ARCHETYPE_BY_LABEL.get(m[1])!)} ${localNumber(m[2])}`],
    // "AWP +0.3", "Leader +10%": a label with a signed number.
    [/^(.+?) ([+−-][\d.]+%?)$/, m => `${segment(m[1])} ${localNumber(m[2])}`],
]

/**
 * SMOKE-B-01: answers older builds wrote into the save as English (the
 * report's "Unanswered" outcome, effects already cut off), by their key.
 */
const LEGACY_CHOICES: Record<string, string> = {
    "One-on-One Talk": "rnd.c.talk",
    "Performance Bonus": "rnd.c.bonus",
    "Ignore": "rnd.c.ignore",
    "Team Dinner": "rnd.c.dinner",
    "Stay Focused": "rnd.c.focus",
    "Crisis Meeting": "rnd.c.crisis",
    "Roster Shakeup Warning": "rnd.c.shakeup",
    // Deadline consequence written before "roster" became "squad" (I18N-14).
    "issues the standard roster shakeup warning": "dl.c.losing_run",
    // Ledger lines written before the British spelling (I18N-15): "Performance Center: construction".
    "Performance Center": "fac.TRAINING.name",
    // Stored English the engine writes, reworded on screen since (I18N-14, I18N-15).
    "Player is already on the main roster": "svd.msg.onMain",
    "Player is not on the source team roster": "svd.msg.notOnSource",
    "Player is not on the source team's roster.": "svd.msg.notOnSource2",
    "You can only release players on your own senior roster.": "svd.msg.releaseOwn",
    "You need 5 starters assigned in the roster tab to play matches": "svd.msg.need5Starters",
    "Your organization has been dissolved.": "svd.msg.dissolved",
    "Roster News": "svd.evt.rosterNews",
    "Settled roster": "svd.settledRoster",
    "Roster Architect": "svd.legend.rosterArchitect",
    "Founded three top-10 rosters": "svd.legend.threeRosters",
    "Host Fan Meetup": "rnd.c.fanMeet",
    "Social Media Campaign": "rnd.c.social",
    "Focus purely on practice": "rnd.c.practice",
    "Negotiate Performance Bonus": "rnd.c.negotiateBonus",
    "Standard Progress Report": "rnd.c.report",
    "Accept Interview": "rnd.c.acceptInterview",
    "Decline Politely": "rnd.c.declinePolitely",
    "Throw a Party": "rnd.c.party",
    "Send a Gift": "rnd.c.gift",
    "Send Wishes": "rnd.c.wishes",
    "Accept Deal": "rnd.c.acceptDeal",
    "Counter-Offer": "rnd.c.counter",
    "Decline": "rnd.c.decline",
}

const LEAGUE_STATE: Record<string, string> = { "On track": "onTrack", "Behind target": "behind", "League objective met": "met", "League objective missed": "missed" }

/** ": passed by X; Y dropped behind" after "Other clubs' results". */
function others(rest: string): string {
    const body = rest.replace(/^: /, "")
    if (body === rest) return rest
    return ": " + body.split("; ").map(bit => {
        const passed = bit.match(/^passed by (.+)$/)
        if (passed) return t("svd.p.passedBy", { names: passed[1] })
        const behind = bit.match(/^(.+) dropped behind$/)
        if (behind) return t("svd.p.droppedBehind", { names: behind[1] })
        return bit
    }).join("; ")
}

/** "+0.2" with the active language's decimal separator ("+0,2"). */
function localNumber(signed: string): string {
    return signed.replace(/\d+\.\d+/, d => formatDecimal(Number(d), d.split(".")[1].length))
}

/** A plural line whose {{n}} is the count with the language's digit grouping. */
function countLine(key: string, n: number): string {
    return tn(key, n, { n: n.toLocaleString(intlLocale()) })
}

/** A key's text when the key exists, else the fallback. */
function known(key: string, fallback: string): string {
    return key in (EN as Record<string, string>) ? t(key) : fallback
}

function segment(s: string): string {
    const text = s.trim()
    if (!text) return s
    const key = reverseIndex().get(text) ?? LEGACY_CHOICES[text]
    if (key) return t(key)
    for (const [re, fn] of RULES) {
        const m = text.match(re)
        if (m) return fn(m)
    }
    // Match stages ("Quarter-final 2", "Round of 16") and division names; anything else as stored.
    return stageName(text)
}

/**
 * The stored English label in the active language. MARKET-13 (2026-11-28):
 * English runs the same table, so old engine wording ("Transfer Fee: X",
 * "Hired X (scout) - Sign-on Fee") reads as the polished English keys do;
 * text no entry or pattern knows stays as stored.
 */
export function storedText(s: string | null | undefined): string {
    if (!s) return s ?? ""
    const live = liveTextRef(s)
    if (live) return tRef(live)
    // Owner decision B10: an event renamed since the line was saved shows its current name.
    s = currentEventName(s)
    // English keeps a segment exactly as stored (spacing included) unless an entry or pattern rewords it.
    if (getLocale() === "en") return s.split(" · ").map(part => { const out = segment(part); return out === part.trim() ? part : out }).join(" · ")
    return s.split(" · ").map(segment).join(" · ")
}

// Lets a stored-English value nested in a translation key (STORED_REF) show in the active language.
setStoredTextResolver(storedText)
