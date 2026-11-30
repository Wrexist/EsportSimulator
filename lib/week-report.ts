/**
 * Weekly report (Phase 4 stream 4.1): every change of the week with its cause.
 *
 * A week is covered in three segments, all diff based (lib/week-changes.ts):
 *  1. In-week: from the week's baseline snapshot to the moment the manager
 *     advances. Matches and known decisions record their own entries as they
 *     happen; whatever they don't explain is "Your decisions this week" (or,
 *     for ranking, other clubs' results).
 *  2. The tick: pre-tick steps in the store plus every step of the week
 *     processor (training, recovery, finance, matches, events...).
 *  3. Post-tick store steps (academy).
 *
 * Only the last WEEK_REPORT_HISTORY reports are kept, compacted, in the save.
 */

import {
    diffClubs, mergeChanges, residualChanges, sideScore,
    type ChangeCause, type ChangeEntry, type ClubSnapshot,
} from "./week-changes"
import type { StoryArc } from "@/engine/storylines/types"
import { STORY_KIND_LABEL, leadingBeat } from "@/engine/storylines/view"
import type { StoryArcKind } from "@/engine/storylines/types"
import { getLocale, intlLocale, isTextRef, listJoin, t, tn, tRef } from "@/lib/i18n"
import { storedText } from "@/lib/stored-text"
import { storyKindName } from "@/lib/story-names"
import { lineText } from "@/lib/news-text"
import { buildWeekProgress, sanitizeProgress, sanitizeProgressSnapshot, type ReportProgress } from "./week-progress"
import type { GameSave, ManagerDetails } from "@/engine/save-types"

export const WEEK_REPORT_HISTORY = 4
/** Busy weeks keep the most important entries (club, injuries, contracts, attributes, then the biggest condition swings). */
export const WEEK_REPORT_MAX_ENTRIES = 120
const TRACKER_MAX_ENTRIES = 200

export interface WeekTracker {
    week: number
    teamId: string
    baseline: ClubSnapshot
    /** In-week changes already attributed (matches, decisions). */
    changes: ChangeEntry[]
    /** Baseline was taken after the week began (career loaded mid-week). */
    partial?: boolean
}

export interface ReportMatch {
    id: string
    opponentId: string
    opponentName: string
    won: boolean
    /** From the managed club's side. */
    score: string
    competition: string
    forfeit?: boolean
}

export interface ReportWarning {
    kind: "injury" | "contract" | "finance" | "roster"
    subjectId?: string
    label: string
    href?: string
}

/** A decision the manager left unanswered; the club applied its stated default (Phase 4.9). */
export interface ReportUnanswered {
    /** "Fan meetup request", "Unhappy player (ace)". */
    label: string
    /** The default applied, as the choice reads ("Focus purely on practice (Morale +2)"), or "Lapsed". */
    outcome: string
    /** SMOKE-B-01/02: the same label and answer as translation keys (reports from older builds have none). */
    labelRef?: import("@/lib/i18n").TextRef
    outcomeRef?: import("@/lib/i18n").TextRef
}

export interface ReportKpis {
    budget: [number, number]
    rank: [number | null, number | null]
    elo: [number, number]
    board: [number | null, number | null]
    chemistry: [number, number]
    morale: [number | null, number | null]
    reputation: [number, number]
}

export interface WeekReport {
    v: 1
    /** The week that was played. */
    week: number
    teamId: string
    headline: string
    changes: ChangeEntry[]
    matches: ReportMatch[]
    warnings: ReportWarning[]
    kpis: ReportKpis
    /** subjectId → display name at report time (players may leave). */
    names: Record<string, string>
    /** Decisions settled by their default this week; their effects carry the cause "Unanswered: …". */
    unanswered?: ReportUnanswered[]
    /** Phase 5.3: the week's most important storyline beat (it leads the headline). */
    story?: { kind: string; label: string; text: string; ref?: import("@/lib/i18n").TextRef }
    partial?: boolean
    /** Audit 17 MODES-05: a Draft Cup week: no money to manage, so the headline names none. */
    moneyless?: true
    /** Progression update B5: what grew this week (absent in a quiet week and in reports from older builds). */
    progress?: ReportProgress
}

export interface WeekReportsState {
    tracker: WeekTracker | null
    history: WeekReport[]
}

// ---------- in-week tracker ----------

/** Cause for in-week movement no recorder explained. */
export function inWeekResidualCause(e: Pick<ChangeEntry, "kind" | "label">): ChangeCause {
    if (e.kind === "ranking") return { type: "world", label: "Other results this week" }
    if (e.kind === "money") return { type: "other", label: "Unitemized" }
    return { type: "decision", label: "Your decisions this week" }
}

export function newTracker(baseline: ClubSnapshot, partial = false): WeekTracker {
    return { week: baseline.week, teamId: baseline.teamId, baseline, changes: [], ...(partial ? { partial: true } : {}) }
}

export function appendTrackerChanges(tracker: WeekTracker, entries: ChangeEntry[]): void {
    if (entries.length === 0) return
    tracker.changes = mergeChanges([...tracker.changes, ...entries]).slice(0, TRACKER_MAX_ENTRIES)
}

// ---------- building ----------

interface MatchLike {
    id: string
    week: number
    homeTeamId: string
    awayTeamId: string
    isScrim?: boolean
    stage?: string | null
    tournamentId?: string | null
    result?: { winnerId?: string | null; homeScore: number; awayScore: number; maps?: unknown[] }
}

export interface ReportStateSource {
    currentWeek: number
    teams: Array<{ id: string; name: string; rosterIds: string[]; financialState?: string }>
    players: Array<{ id: string; nickname?: string; injury?: { name?: string; weeksRemaining?: number } | null }>
    contracts: Array<{ playerId: string; teamId: string; endWeek: number }>
    completedMatches: MatchLike[]
    tournaments?: Array<{ id: string; name?: string; shortName?: string }>
    /** Read for decisions the tick settled by default (`data.unanswered`). */
    eventsLog?: Array<{ id: string; data?: unknown }>
    /** Phase 5.3: storyline arcs (the headline leads with the week's most important beat). */
    storylines?: StoryArc[]
    /** Earlier reports: the beat that led the previous one does not lead again (HOME-14). */
    weekReports?: { history?: Array<Pick<WeekReport, "week" | "teamId" | "story">> } | null
    /** Set while a Draft Cup runs (the report then talks no money). */
    draftCup?: unknown
    /** MODES-02: an active pro career; the staff run the money, so the report talks none. */
    proCareer?: { retiredWeek?: number | null } | null
    /** Progress block: manager XP log and club goals (absent in fixtures gives no such line). */
    managerDetails?: Pick<ManagerDetails, "level" | "xp" | "xpLog"> | null
    clubGoals?: GameSave["clubGoals"]
}

export interface BuildReportInput {
    week: number
    teamId: string
    tracker: WeekTracker | null
    /** Club just before the tick (end of the in-week segment). */
    preAdvance: ClubSnapshot | null
    /** Pre-tick, processor and post-tick entries, already attributed. */
    tickChanges: ChangeEntry[]
    /** Club after the tick and post steps. */
    final: ClubSnapshot | null
    state: ReportStateSource
}

const CONDITION_KINDS = new Set(["morale", "form", "fatigue", "energy"])
const CLUB_KINDS = new Set(["money", "ranking", "board", "chemistry", "reputation"])

function importance(e: ChangeEntry): number {
    if (e.kind === "injury" || e.kind === "contract") return 1e9
    if (CLUB_KINDS.has(e.kind)) return 1e8 + Math.abs(e.delta)
    if (e.kind === "attribute") return 1e4 + Math.abs(e.delta) * 100
    return Math.abs(e.delta)
}

/** Compact for the save: drop float dust, keep the most important entries. */
export function compactChanges(entries: ChangeEntry[], max = WEEK_REPORT_MAX_ENTRIES): ChangeEntry[] {
    const kept = entries.filter(e => !(CONDITION_KINDS.has(e.kind) && Math.abs(e.delta) < 0.05) && !(e.kind === "attribute" && Math.abs(e.delta) < 0.005))
    if (kept.length <= max) return kept
    return [...kept].sort((a, b) => importance(b) - importance(a)).slice(0, max)
}

function scoreFor(m: MatchLike, teamId: string): string {
    return m.result ? sideScore(m.result, m.homeTeamId === teamId) : "–"
}

const avg = (xs: number[]): number | null => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null)

export function buildWeekReport(input: BuildReportInput): WeekReport {
    const { week, teamId, tracker, preAdvance, final, state } = input

    // 1. In-week segment.
    const inWeek: ChangeEntry[] = []
    const trackerValid = !!tracker && tracker.teamId === teamId && tracker.week === week && !!preAdvance
    if (trackerValid && tracker && preAdvance) {
        const total = diffClubs(tracker.baseline, preAdvance, inWeekResidualCause)
        inWeek.push(...tracker.changes, ...residualChanges(total, tracker.changes))
    }

    const changes = compactChanges(mergeChanges([...inWeek, ...input.tickChanges]))

    // 2. Matches of the played week.
    const teamName = (id: string) => state.teams.find(t => t.id === id)?.name ?? "Unknown"
    const competition = (m: MatchLike) => m.isScrim ? "Scrim"
        : (m.tournamentId && state.tournaments?.find(t => t.id === m.tournamentId)?.name) || m.stage || "Match"
    const matches: ReportMatch[] = state.completedMatches
        .filter(m => m.week === week && (m.homeTeamId === teamId || m.awayTeamId === teamId) && m.result)
        .map(m => {
            const oppId = m.homeTeamId === teamId ? m.awayTeamId : m.homeTeamId
            return {
                id: m.id,
                opponentId: oppId,
                opponentName: teamName(oppId),
                won: m.result?.winnerId === teamId,
                score: scoreFor(m, teamId),
                competition: competition(m),
                ...(m.result && !(m.result.maps?.length) ? { forfeit: true } : {}),
            }
        })

    // 3. KPIs: week start (baseline, else pre-advance) vs now.
    const start = (trackerValid && tracker ? tracker.baseline : preAdvance) ?? final
    const end = final ?? start
    const kpis: ReportKpis = {
        budget: [start?.budget ?? 0, end?.budget ?? 0],
        rank: [start?.worldRanking ?? null, end?.worldRanking ?? null],
        elo: [Math.round(start?.elo ?? 0), Math.round(end?.elo ?? 0)],
        board: [start?.board ?? null, end?.board ?? null],
        chemistry: [Math.round((start?.chemistry ?? 0) * 10) / 10, Math.round((end?.chemistry ?? 0) * 10) / 10],
        morale: [avg(start?.players.map(p => p.morale) ?? []), avg(end?.players.map(p => p.morale) ?? [])],
        reputation: [Math.round((start?.reputation ?? 0) * 10) / 10, Math.round((end?.reputation ?? 0) * 10) / 10],
    }

    // 4. Names for every player subject.
    const names: Record<string, string> = {}
    for (const snap of [tracker?.baseline, preAdvance, final]) for (const p of snap?.players ?? []) names[p.id] = p.name
    for (const e of changes) {
        if (names[e.subjectId] || e.subjectId === teamId) continue
        const p = state.players.find(x => x.id === e.subjectId)
        if (p) names[e.subjectId] = p.nickname || p.id
    }

    // 5. Warnings from the state the manager now faces.
    const warnings: ReportWarning[] = []
    const team = state.teams.find(t => t.id === teamId)
    const rosterIds = new Set(team?.rosterIds ?? [])
    for (const p of state.players) {
        if (!rosterIds.has(p.id) || !p.injury) continue
        const weeks = p.injury.weeksRemaining ?? 0
        warnings.push({ kind: "injury", subjectId: p.id, label: `${p.nickname || p.id}: ${p.injury.name || "injured"}, ${weeks} week${weeks === 1 ? "" : "s"} out`, href: `/player/${p.id}` })
    }
    for (const c of state.contracts) {
        if (c.teamId !== teamId || !rosterIds.has(c.playerId)) continue
        const left = c.endWeek - state.currentWeek
        if (left > 0 && left <= 4) {
            const name = state.players.find(p => p.id === c.playerId)?.nickname || c.playerId
            warnings.push({ kind: "contract", subjectId: c.playerId, label: `${name}'s contract ends in ${left} week${left === 1 ? "" : "s"}`, href: `/player/${c.playerId}` })
        }
    }
    for (const e of changes) {
        if (e.kind === "contract" && e.label === "Left the club") warnings.push({ kind: "roster", subjectId: e.subjectId, label: `${names[e.subjectId] ?? "A player"} left the club (${e.cause.label.toLowerCase()})` })
    }
    const fs = team?.financialState
    if (fs && fs !== "STABLE") warnings.push({ kind: "finance", label: `Finances: ${fs.toLowerCase()}`, href: "/finances" })

    // 6. Decisions left unanswered: the tick applied their stated defaults.
    const unanswered = unansweredThisTick(state)

    // 7. Phase 5.3: the most important storyline beat of the played week or
    // the tick that closed it.
    const previous = state.weekReports?.history?.find(r => r.teamId === teamId && r.week === week - 1)
    const beat = leadingBeat(state.storylines, teamId, week, state.currentWeek, previous?.story?.text)
    const story = beat ? { kind: beat.arc.kind, label: STORY_KIND_LABEL[beat.arc.kind], text: beat.text, ...(beat.ref ? { ref: beat.ref } : {}) } : undefined

    // 8. Progress: what grew between the week's start and now (B5).
    const progress = buildWeekProgress({ start, end, state })
    for (const step of progress?.ovr ?? []) if (!names[step.id]) names[step.id] = state.players.find(x => x.id === step.id)?.nickname || step.id

    const report: WeekReport = {
        v: 1, week, teamId, headline: "", changes, matches, warnings, kpis, names,
        ...(unanswered.length ? { unanswered } : {}),
        ...(story ? { story } : {}),
        ...(tracker?.partial || !trackerValid ? { partial: true } : {}),
        ...(state.draftCup || (state.proCareer && state.proCareer.retiredWeek == null) ? { moneyless: true as const } : {}),
        ...(progress ? { progress } : {}),
    }
    report.headline = weekHeadline(report)
    return report
}

function unansweredThisTick(state: ReportStateSource): ReportUnanswered[] {
    const out: ReportUnanswered[] = []
    for (const e of state.eventsLog ?? []) {
        const u = (e.data as { unanswered?: { week?: unknown; label?: unknown; outcome?: unknown; labelRef?: unknown; outcomeRef?: unknown } } | undefined)?.unanswered
        if (!u || u.week !== state.currentWeek || typeof u.label !== "string") continue
        out.push({
            label: u.label, outcome: typeof u.outcome === "string" ? u.outcome : "Lapsed",
            ...(isTextRef(u.labelRef) ? { labelRef: u.labelRef } : {}),
            ...(isTextRef(u.outcomeRef) ? { outcomeRef: u.outcomeRef } : {}),
        })
    }
    return out
}

// ---------- headline ----------

export function formatMoney(n: number, signed = false): string {
    const sign = n < 0 ? "−" : signed && n > 0 ? "+" : ""
    const a = Math.abs(n)
    const body = a >= 1_000_000 ? `$${(a / 1_000_000).toFixed(a >= 10_000_000 ? 0 : 1)}M`
        : a >= 10_000 ? `$${Math.round(a / 1000)}k`
            : a >= 1_000 ? `$${(a / 1000).toFixed(1)}k`
                : `$${Math.round(a)}`
    return `${sign}${body}`
}

export function moneyNet(report: Pick<WeekReport, "changes">): number {
    return report.changes.filter(e => e.kind === "money").reduce((s, e) => s + e.delta, 0)
}

/** Smallest attribute gain the headline names (HOME-09). */
export const HEADLINE_MIN_GROWTH = 1
/** Money causes that are news on their own, unlike the weekly settlement (HOME-09). */
const ONE_OFF_MONEY = new Set(["prize", "transfer", "board"])
/** English words that start a beat and are not names, so they read lower case after "Label:" (HOME-14). */
const PLAIN_FIRST_WORD = /^(You|The|A|An|His|Her|Their|No|Your)\b/
/** SMOKEA-10: a beat that ends a storyline with a turnaround leads without the story's label ("Fr0sh is back in form …", not "Slump: Fr0sh is back in form …"). */
const UNLABELLED_BEATS = new Set(["sl.slump.recovered"])
export function storyBeatUnlabelled(story: Pick<NonNullable<WeekReport["story"]>, "text" | "ref">): boolean {
    // Older reports stored the English line only.
    return story.ref ? UNLABELLED_BEATS.has(story.ref.key) : / is back in form, rated /.test(story.text)
}

/** A weekly loss the headline names: at least this much and this share of the funds (HOME-01). */
export const HEADLINE_MIN_LOSS = 1000
export const HEADLINE_LOSS_SHARE = 0.02

/** Report matches that are not scrims (scrims are stored with the competition "Scrim"). */
export function officialMatches<M extends Pick<ReportMatch, "competition">>(report: { matches: M[] }): M[] {
    return report.matches.filter(m => m.competition !== "Scrim")
}

/** One sentence built from the week's biggest real changes, in the active language. */
export function weekHeadline(report: Omit<WeekReport, "headline">): string {
    const en = getLocale() === "en"
    const clauses: string[] = []
    // HOME-04 / NEWPLAYER-08: scrims are practice, like on Home's season record;
    // the Matches list still shows them with their tag.
    const matches = officialMatches(report)
    if (matches.length === 1) {
        const m = matches[0]
        clauses.push(m.forfeit
            ? t(m.won ? "wr.h.forfeitWon" : "wr.h.forfeitLost", { opp: m.opponentName })
            // HOME-03: word joiners keep "11–13" on one line (the en dash is a break opportunity).
            : t(m.won ? "wr.h.beat" : "wr.h.lostTo", { opp: m.opponentName, score: m.score.replace("–", "\u2060–\u2060") }))
    } else if (matches.length > 1) {
        const w = matches.filter(m => m.won).length
        clauses.push(t("wr.h.wonOf", { w, n: matches.length }))
    }

    const [r0, r1] = report.kpis.rank
    if (r0 != null && r1 != null && r0 !== r1) {
        const move = tn(r1 < r0 ? "wr.h.climbed" : "wr.h.dropped", Math.abs(r1 - r0), { rank: r1 })
        clauses.push(matches.length ? move : t("wr.h.theClub", { clause: move }))
    }

    const injuries = report.changes.filter(e => e.kind === "injury" && e.delta > 0 && !e.label.startsWith("Recovered"))
    for (const inj of injuries.slice(0, 1)) clauses.push(tn("wr.h.injured", inj.delta, { name: report.names[inj.subjectId] ?? t("wr.aPlayer") }))

    // B5: a starter whose OVR stepped up a whole number is the growth news;
    // otherwise the biggest single attribute gain with its cause. HOME-09:
    // only a gain of a whole point is headline news; the weekly +0.2 from
    // the regimen is not.
    const ovrUp = report.progress?.ovr?.find(s => s.starter && s.to > s.from)
    const growth = report.changes.filter(e => e.kind === "attribute" && e.delta >= HEADLINE_MIN_GROWTH).sort((a, b) => b.delta - a.delta)[0]
    if (ovrUp && clauses.length < 3) {
        clauses.push(t("wr.h.ovrUp", { name: report.names[ovrUp.id] ?? t("wr.aPlayer"), ovr: ovrUp.to }))
    } else if (growth && clauses.length < 3) {
        const cause = isTextRef(growth.cause.ref) ? tRef(growth.cause.ref) : storedText(growth.cause.label.split(" · ")[0])
        // SMOKE-B-19: only the first letter reads lower case mid-sentence ("drill: VOD review"), never the whole cause.
        clauses.push(t("wr.h.growth", { name: report.names[growth.subjectId] ?? t("wr.aPlayer"), attr: storedText(growth.label), n: fmtDelta(growth.delta), cause: en ? cause.charAt(0).toLowerCase() + cause.slice(1) : cause }))
    }

    // HOME-09: the same weekly settlement is not news; a loss or a one-off
    // (prize money, a transfer, a board grant) is.
    const net = moneyNet(report)
    const oneOff = report.changes.some(e => e.kind === "money" && ONE_OFF_MONEY.has(e.cause.type))
    // HOME-01: a loss is news only when it matters (the usual −$114 settlement on $110k is not).
    const bigLoss = net < 0 && Math.abs(net) >= Math.max(HEADLINE_MIN_LOSS, HEADLINE_LOSS_SHARE * Math.abs(report.kpis.budget[1]))
    // SMOKE-B-21: a word joiner keeps the sign on the amount's line ("−" and "$" are both break opportunities).
    if (!report.moneyless && clauses.length < 3 && Math.abs(net) >= 1 && (bigLoss || oneOff)) clauses.push(t("wr.h.finances", { amount: formatMoney(net, true).replace(/^([+−])/, "$1\u2060") }))
    // SMOKEB-07: a week whose Progress block shows something (XP, a level, a club goal) is not quiet.
    if (clauses.length === 0 && !report.story && Object.keys(report.progress ?? {}).length > 0) return t("wr.kpi.trainingWeek")

    const join = listJoin
    const lowerFirst = (x: string) => x.charAt(0).toLowerCase() + x.slice(1)
    // Phase 5.3: a storyline beat leads ("Slump: …"), then the week's top clause.
    if (report.story) {
        // HOME-14: after "Label:" a plain first word reads lower case ("Rising star: you promised …"); a name keeps its case.
        const beat = lineText(report.story).replace(/[.。]$/, "")
        const story = storyBeatUnlabelled(report.story) ? beat
            : t("wr.h.story", { label: storyKindName(report.story.kind as StoryArcKind), text: en && PLAIN_FIRST_WORD.test(beat) ? lowerFirst(beat) : beat })
        // LANG-01 (smoke 2026-11-30): a rivalry beat that already tells this
        // week's only match ("Rivalry: X beat Y 13–2, …") is not followed by
        // the same result again.
        const rest = matches.length === 1 && storyTellsMatch(report.story, matches[0].opponentName) ? clauses.slice(1) : clauses
        const first = rest[0] && matches.length > 0 && en ? lowerFirst(rest[0]) : rest[0]
        return first ? t("wr.h.storyAnd", { story, clause: first }) : t("wr.h.storyOnly", { story })
    }
    // SMOKEC-03: "nothing changed" only when nothing did (no entry, no match or scrim);
    // a week of small changes is a training week.
    if (clauses.length === 0) return report.changes.length === 0 && report.matches.length === 0 ? t("wr.h.quiet") : t("wr.kpi.trainingWeek")
    // Without a match the sentence leads with the week type, so a player's
    // nickname is never re-capitalized as the first word.
    if (matches.length === 0) return t("wr.h.trainingWeek", { clauses: join(clauses) })
    const sentence = join(clauses)
    return t("wr.h.sentence", { sentence: `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}` })
}

/** Rivalry result lines (engine/storylines/arcs/rivalry.ts) that already name the match. */
const RIVALRY_RESULT_BEATS = /^sl\.riv\.(line(Won|Lost)(Mvp)?|forfeit)$/
function storyTellsMatch(story: NonNullable<WeekReport["story"]>, opponent: string): boolean {
    if (story.kind !== "RIVALRY") return false
    // Older reports stored the English line only.
    return story.ref ? RIVALRY_RESULT_BEATS.test(story.ref.key) : !!opponent && story.text.includes(opponent)
}

/** Delta text: one decimal under 10, whole numbers above, with the language's decimal mark ("0,2" in German). */
export function fmtDelta(d: number): string {
    const a = Math.abs(d)
    const shown = a >= 10 ? Math.round(a) : a >= 1 ? Math.round(a * 10) / 10 : (Math.round(a * 10) / 10 || Math.round(a * 100) / 100)
    return shown.toLocaleString(intlLocale(), { maximumFractionDigits: 2, useGrouping: false })
}

export function signedDelta(d: number): string {
    return `${d < 0 ? "−" : "+"}${fmtDelta(d)}`
}

// ---------- persistence ----------

export function pushWeekReport(state: WeekReportsState | null | undefined, report: WeekReport, nextTracker: WeekTracker | null): WeekReportsState {
    const history = [report, ...(state?.history ?? []).filter(r => r.week !== report.week || r.teamId !== report.teamId)].slice(0, WEEK_REPORT_HISTORY)
    return { tracker: nextTracker, history }
}

/** A change's cause in the active language: its translation key when it has one, else the stored English. */
export function causeText(cause: ChangeCause): string {
    return isTextRef(cause.ref) ? tRef(cause.ref) : storedText(cause.label)
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

function validEntry(e: unknown): e is ChangeEntry {
    return isObj(e) && typeof e.kind === "string" && typeof e.subjectId === "string" && typeof e.label === "string"
        && typeof e.delta === "number" && Number.isFinite(e.delta) && isObj(e.cause) && typeof e.cause.type === "string" && typeof e.cause.label === "string"
}

function validSnapshot(s: unknown): s is ClubSnapshot {
    return isObj(s) && typeof s.teamId === "string" && typeof s.week === "number" && Array.isArray(s.players) && Array.isArray(s.ledger) && isObj(s.contracts)
}

/** The baseline with its B5 Progress values checked (a baseline from an older build has none). */
function sanitizeBaseline(s: ClubSnapshot): ClubSnapshot {
    const { progress: raw, ...rest } = s
    const progress = sanitizeProgressSnapshot(raw)
    return { ...rest, ...(progress ? { progress } : {}) }
}

/** Shape-check a loaded value; anything malformed is dropped rather than trusted. */
export function sanitizeWeekReports(raw: unknown): WeekReportsState | null {
    if (!isObj(raw)) return null
    const tracker = isObj(raw.tracker) && typeof raw.tracker.week === "number" && typeof raw.tracker.teamId === "string" && validSnapshot(raw.tracker.baseline)
        ? { ...(raw.tracker as unknown as WeekTracker), baseline: sanitizeBaseline(raw.tracker.baseline), changes: Array.isArray(raw.tracker.changes) ? raw.tracker.changes.filter(validEntry).slice(0, TRACKER_MAX_ENTRIES) : [] }
        : null
    const history = Array.isArray(raw.history)
        ? raw.history.filter((r): r is WeekReport => isObj(r) && r.v === 1 && typeof r.week === "number" && typeof r.teamId === "string" && Array.isArray(r.changes) && isObj(r.kpis))
            .map(r => {
                const unanswered = Array.isArray(r.unanswered) ? r.unanswered.filter(u => isObj(u) && typeof u.label === "string" && typeof u.outcome === "string") : []
                const { unanswered: _raw, story: _story, progress: _progress, ...rest } = r
                void _raw
                const story = isObj(_story) && typeof _story.text === "string" && typeof _story.label === "string" && typeof _story.kind === "string" ? _story : undefined
                // B5: a report from an older build has no Progress block; a malformed one is dropped.
                const progress = sanitizeProgress(_progress)
                return { ...rest, changes: r.changes.filter(validEntry).slice(0, WEEK_REPORT_MAX_ENTRIES), matches: Array.isArray(r.matches) ? r.matches : [], warnings: Array.isArray(r.warnings) ? r.warnings : [], names: isObj(r.names) ? r.names : {}, ...(unanswered.length ? { unanswered } : {}), ...(story ? { story } : {}), ...(progress ? { progress } : {}) }
            })
            .slice(0, WEEK_REPORT_HISTORY)
        : []
    if (!tracker && history.length === 0) return null
    return { tracker, history }
}
