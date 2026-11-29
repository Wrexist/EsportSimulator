/**
 * Player life events and the week agenda (first two hours, 2026-11-29).
 *
 * A pool of personal decisions, each written for one personality archetype
 * (engine/personality.ts) or for any player who fits (exams, a LAN trip).
 * Every answer is a plain effect bundle on applyChoiceEffects
 * (engine/event-choice.ts); the deadline and default come from the `life`
 * rule in engine/decision-deadlines.ts. Some answers have a follow-up a few
 * weeks later that remembers what was chosen.
 *
 * The week agenda: a life event is one of the light prompts that share one
 * slot a week (engine/content/light-budget.ts). In the first season it asks
 * for the slot from week AGENDA_FROM_WEEK, at most once in LIFE_MIN_GAP_WEEKS,
 * and takes it when it has been absent longest. Later seasons: a hashed
 * chance, in a week where nothing else asked for an answer. It never stacks:
 * nothing is raised while another life event is open or the desk is full
 * (MAX_OPEN_DECISIONS).
 *
 * Selection reads the save only: a hash of the week's RNG state (read, not
 * drawn), the week, the player and the template. No tick RNG draw, no Date.now. A template is used at most
 * once per player and season (a `once:` id the compactor keeps), and the
 * player with the fewest life events this season goes first.
 *
 * Not in a Draft Cup or Weekly Challenge (`draftCup`) or a pro career.
 * Engine safe: no store, no React.
 */

import type { GameEventSaveData, GameSave, PersonalityArchetype, PlayerSaveData, TeamSaveData } from "../save-types"
import { applyChoiceEffects, type ChoiceEffects } from "../event-choice"
import { MAX_OPEN_DECISIONS, decisionRuleFor, isOpenDecision, normalizeDecisions } from "../decision-deadlines"
import { getArchetype, hash01 } from "../personality"
import { eventText, choiceText } from "@/lib/news-ref"
import { LIST_REF, tRefEn, type TextRef } from "@/lib/i18n"
import { seasonOfWeek, weekOfSeason } from "@/lib/season-week"
import { formatSignedCurrency } from "@/lib/utils-extended"
import { FIRST_HOURS_PERSONAL as T, FIRST_HOURS_SCHEDULE } from "@/lib/balance-tuning"
import { lastLightWeek, lightSlotFor } from "./light-budget"

// ---------------------------------------------------------------- pool

interface LifeFollowUp {
    /** Weeks after the request's week. */
    weeks: number
    /** Applied when the follow-up arrives (the message states it). */
    effects: ChoiceEffects
}

interface LifeChoice {
    id: string
    effects: ChoiceEffects
    /** Morale or loyalty for the template's team-mate (`{{mate}}`). */
    mate?: { morale?: number; loyalty?: number }
    followUp?: LifeFollowUp
}

export interface LifeTemplate {
    id: string
    /** Archetypes it is written for; absent = any player `when` accepts. */
    archetypes?: readonly PersonalityArchetype[]
    when?: (player: PlayerSaveData) => boolean
    /** Needs a team-mate: "youngest" (someone to coach) or "any". */
    mate?: "youngest" | "any"
    /** The answer the club gives when the deadline passes. */
    defaultChoice: string
    choices: readonly LifeChoice[]
}

/**
 * Texts: life.<id>.t / .m, answers life.<id>.c.<choice>, follow-ups
 * life.<id>.fu.<choice>.t / .m (locales/en/news.ts). Params: name, club, mate.
 */
export const LIFE_TEMPLATES: readonly LifeTemplate[] = [
    // PROFESSIONAL
    { id: "pro_extra", archetypes: ["PROFESSIONAL"], defaultChoice: "home", choices: [
        { id: "open", effects: { form: 3, fatigue: 6, loyalty: 2 }, followUp: { weeks: 3, effects: { form: 2 } } },
        { id: "plan", effects: { money: -500, form: 2, fatigue: 2 } },
        { id: "home", effects: { morale: -3, fatigue: -4 } },
    ] },
    { id: "pro_setup", archetypes: ["PROFESSIONAL"], defaultChoice: "no", choices: [
        { id: "buy", effects: { money: -2000, form: 3, loyalty: 3 } },
        { id: "split", effects: { money: -1000, morale: 2 } },
        { id: "no", effects: { morale: -3 } },
    ] },
    { id: "pro_rookie", archetypes: ["PROFESSIONAL"], mate: "youngest", defaultChoice: "rest", choices: [
        { id: "yes", effects: { fatigue: 4, chemistry: 2 }, mate: { morale: 4 }, followUp: { weeks: 3, effects: { chemistry: 2 } } },
        { id: "paid", effects: { money: -800, chemistry: 2, loyalty: 3 }, mate: { morale: 4 } },
        { id: "rest", effects: { morale: -2, fatigue: -3 } },
    ] },
    // AMBITIOUS
    { id: "amb_role", archetypes: ["AMBITIOUS"], defaultChoice: "explain", choices: [
        { id: "try", effects: { morale: 5 }, followUp: { weeks: 3, effects: { morale: 3, form: 2 } } },
        { id: "keep", effects: { morale: -4, loyalty: -3 } },
        { id: "explain", effects: { morale: -1, chemistry: 1 } },
    ] },
    { id: "amb_tryout", archetypes: ["AMBITIOUS"], defaultChoice: "plan", choices: [
        { id: "plan", effects: { loyalty: 4, morale: 2 } },
        { id: "go", effects: { morale: 6, loyalty: -6 }, followUp: { weeks: 2, effects: { form: 3, loyalty: 3 } } },
        { id: "forbid", effects: { morale: -6, loyalty: -2 } },
    ] },
    { id: "amb_coach", archetypes: ["AMBITIOUS"], defaultChoice: "inhouse", choices: [
        { id: "pay", effects: { money: -2500, form: 4, loyalty: 3 } },
        { id: "inhouse", effects: { fatigue: 4, form: 2 } },
        { id: "no", effects: { morale: -4 } },
    ] },
    // LOYAL
    { id: "loyal_history", archetypes: ["LOYAL"], defaultChoice: "social", choices: [
        { id: "back", effects: { money: -1000, fans: 300, loyalty: 4 } },
        { id: "social", effects: { fans: 100, chemistry: 1 } },
        { id: "no", effects: { loyalty: -3 } },
    ] },
    { id: "loyal_friend", archetypes: ["LOYAL"], defaultChoice: "watch", choices: [
        { id: "trial", effects: { loyalty: 6, chemistry: -1, fatigue: 2 }, followUp: { weeks: 2, effects: { loyalty: 3, morale: 3 } } },
        { id: "watch", effects: { loyalty: 2 } },
        { id: "no", effects: { loyalty: -2, morale: -1 } },
    ] },
    { id: "loyal_wedding", archetypes: ["LOYAL"], defaultChoice: "day", choices: [
        { id: "go", effects: { morale: 6, loyalty: 6, form: -2, fatigue: -6 }, followUp: { weeks: 1, effects: { chemistry: 2 } } },
        { id: "day", effects: { morale: 2, fatigue: 2 } },
        { id: "no", effects: { morale: -6, loyalty: -6 } },
    ] },
    // MERCENARY
    { id: "merc_stream", archetypes: ["MERCENARY"], defaultChoice: "cut", choices: [
        { id: "cut", effects: { money: 2500, fatigue: 6, morale: 1 }, followUp: { weeks: 3, effects: { morale: -2 } } },
        { id: "free", effects: { morale: 6, loyalty: 3, fatigue: 6 }, followUp: { weeks: 3, effects: { fans: 600 } } },
        { id: "no", effects: { morale: -6, loyalty: -3 } },
    ] },
    { id: "merc_skins", archetypes: ["MERCENARY"], defaultChoice: "vetted", choices: [
        { id: "yes", effects: { money: 3000, fans: -300, board: -3, morale: 4 } },
        { id: "vetted", effects: { money: 1000, morale: 1 } },
        { id: "no", effects: { morale: -5 } },
    ] },
    { id: "merc_pay", archetypes: ["MERCENARY"], mate: "any", defaultChoice: "review", choices: [
        { id: "bonus", effects: { money: -2000, morale: 6, loyalty: 2 } },
        { id: "review", effects: { morale: 1 }, followUp: { weeks: 4, effects: { morale: -2 } } },
        { id: "no", effects: { morale: -6, loyalty: -4 } },
    ] },
    // HOTHEAD
    { id: "hot_online", archetypes: ["HOTHEAD"], defaultChoice: "private", choices: [
        { id: "apologise", effects: { morale: -4, fans: 200, board: 1 } },
        { id: "back", effects: { morale: 5, loyalty: 4, fans: -300, board: -2 }, followUp: { weeks: 2, effects: { fans: -200, morale: 2 } } },
        { id: "private", effects: { morale: -1 } },
    ] },
    { id: "hot_desk", archetypes: ["HOTHEAD"], defaultChoice: "pay", choices: [
        { id: "fine", effects: { money: 500, morale: -5, chemistry: 1 } },
        { id: "pay", effects: { money: -800, morale: 1 } },
        { id: "psych", effects: { money: -1500, form: 3, morale: 2 } },
    ] },
    { id: "hot_mate", archetypes: ["HOTHEAD"], mate: "any", defaultChoice: "both", choices: [
        { id: "him", effects: { morale: 4 }, mate: { morale: -6 } },
        { id: "mate", effects: { morale: -6 }, mate: { morale: 4 } },
        { id: "both", effects: { chemistry: 2, morale: -1 }, mate: { morale: -1 } },
    ] },
    // LEADER
    { id: "lead_night", archetypes: ["LEADER"], defaultChoice: "pizza", choices: [
        { id: "pay", effects: { money: -1500, chemistry: 4, morale: 3 } },
        { id: "pizza", effects: { money: -300, chemistry: 2 } },
        { id: "no", effects: { morale: -3 } },
    ] },
    { id: "lead_reviews", archetypes: ["LEADER"], defaultChoice: "share", choices: [
        { id: "yes", effects: { loyalty: 4, chemistry: 2, fatigue: 4 } },
        { id: "share", effects: { morale: 2, chemistry: 1 } },
        { id: "no", effects: { morale: -4, loyalty: -2 } },
    ] },
    { id: "lead_charity", archetypes: ["LEADER"], defaultChoice: "rest", choices: [
        { id: "yes", effects: { money: -1000, fans: 500, board: 2 }, followUp: { weeks: 2, effects: { fans: 200, morale: 2 } } },
        { id: "rest", effects: { fans: 300, fatigue: 5, morale: 1 } },
        { id: "no", effects: { morale: -3 } },
    ] },
    // SHOWMAN
    { id: "show_video", archetypes: ["SHOWMAN"], defaultChoice: "after", choices: [
        { id: "yes", effects: { fans: 600, form: -2, morale: 4 }, followUp: { weeks: 2, effects: { fans: 300 } } },
        { id: "after", effects: { fans: 200, fatigue: 4 } },
        { id: "no", effects: { morale: -4 } },
    ] },
    { id: "show_hair", archetypes: ["SHOWMAN"], defaultChoice: "quiet", choices: [
        { id: "post", effects: { fans: 400, morale: 3 } },
        { id: "quiet", effects: { morale: 1 } },
        { id: "no", effects: { morale: -4 } },
    ] },
    { id: "show_podcast", archetypes: ["SHOWMAN"], defaultChoice: "later", choices: [
        { id: "go", effects: { fans: 500, fatigue: 5, form: -2, morale: 3 } },
        { id: "later", effects: { fans: 150 } },
        { id: "no", effects: { morale: -4 } },
    ] },
    // QUIET
    { id: "quiet_home", archetypes: ["QUIET"], defaultChoice: "talk", choices: [
        { id: "fly", effects: { money: -1500, morale: 8, loyalty: 4, form: -1 }, followUp: { weeks: 2, effects: { form: 3, morale: 2 } } },
        { id: "family", effects: { money: -2500, morale: 6, loyalty: 6 } },
        { id: "talk", effects: { morale: 2 }, followUp: { weeks: 3, effects: { morale: -3 } } },
    ] },
    { id: "quiet_room", archetypes: ["QUIET"], defaultChoice: "plugs", choices: [
        { id: "room", effects: { money: -1200, form: 3, morale: 3 } },
        { id: "plugs", effects: { money: -150, form: 1 } },
        { id: "rules", effects: { form: 2, chemistry: -2 } },
    ] },
    { id: "quiet_media", archetypes: ["QUIET"], defaultChoice: "with", choices: [
        { id: "skip", effects: { morale: 4, fans: -150 } },
        { id: "with", effects: { morale: 1, fans: 100 } },
        { id: "go", effects: { morale: -5, fans: 250 } },
    ] },
    // ANY PLAYER
    { id: "gen_exams", when: p => (p.age ?? 99) <= T.EXAMS_MAX_AGE, defaultChoice: "evenings", choices: [
        { id: "light", effects: { form: -2, fatigue: -6, loyalty: 5 }, followUp: { weeks: 2, effects: { morale: 5, loyalty: 2 } } },
        { id: "evenings", effects: { fatigue: 5, morale: -1 }, followUp: { weeks: 2, effects: { morale: 2 } } },
        { id: "game", effects: { morale: -6, loyalty: -5 }, followUp: { weeks: 2, effects: { morale: -3 } } },
    ] },
    { id: "gen_lan", when: () => true, defaultChoice: "own", choices: [
        { id: "club", effects: { money: -1200, morale: 5, form: 2, fatigue: 3 }, followUp: { weeks: 1, effects: { chemistry: 2 } } },
        { id: "own", effects: { morale: 2, fatigue: 3 } },
        { id: "stay", effects: { morale: -3 } },
    ] },
]

const TEMPLATE_BY_ID = new Map(LIFE_TEMPLATES.map(t => [t.id, t]))

/** Templates a player qualifies for (archetype or condition), ignoring this season's use. */
export function templatesFor(player: PlayerSaveData): LifeTemplate[] {
    const archetype = getArchetype(player)
    return LIFE_TEMPLATES.filter(t => (t.archetypes ? t.archetypes.includes(archetype) : true) && (!t.when || t.when(player)))
}

// ---------------------------------------------------------------- records

/** once:life:s<season>:w<week>:<template>:<playerId>, kept by the save compactor. */
export const lifeOnceId = (season: number, week: number, template: string, playerId: string) => `once:life:s${season}:w${week}:${template}:${playerId}`
/** once:lifefu:<eventId>: the follow-up of that request was sent. */
export const lifeFollowUpOnceId = (eventId: string) => `once:lifefu:${eventId}`

interface LifeRecord { season: number; week: number; template: string; playerId: string }

function parseRecord(id: string): LifeRecord | null {
    const m = /^once:life:s(\d+):w(\d+):([a-z_]+):(.+)$/.exec(id)
    return m ? { season: Number(m[1]), week: Number(m[2]), template: m[3], playerId: m[4] } : null
}

/** Life events raised in a season, from the save's once-ids. */
export function lifeRecords(save: Pick<GameSave, "acknowledgedEventIds">, season: number): LifeRecord[] {
    const out: LifeRecord[] = []
    for (const id of save.acknowledgedEventIds ?? []) {
        const r = id.startsWith("once:life:") ? parseRecord(id) : null
        if (r && r.season === season) out.push(r)
    }
    return out
}

/**
 * The career's seed for the hashes: the tick RNG's state as the week began
 * (read, never drawn). Same save, same picks; the save id and start date are
 * not used because a new career and an import give them fresh values.
 */
const careerKey = (save: Pick<GameSave, "lastRngSeed" | "playerTeamId">) => `${Number.isFinite(save.lastRngSeed) ? save.lastRngSeed : 0}|${save.playerTeamId}`

// ---------------------------------------------------------------- agenda

type LifeSave = GameSave

/** Draft Cup, Weekly Challenge and the pro career have no club life events. */
export function lifeEventsApply(save: Pick<GameSave, "draftCup" | "proCareer" | "playerTeamId" | "gameOverReason">): boolean {
    return !save.draftCup && !save.proCareer && !!save.playerTeamId && !save.gameOverReason
}

/**
 * Local stand-in for builder "story"'s `firstMonthBeatDueThisWeek(save)`
 * (engine/content/first-month.ts): a first-month decision (`fm_` id, with
 * choices) arrived this week. Its beat is created before this hook runs, so the "any decision this
 * week" check below already covers it; swap this for the import on merge.
 */
function storyBeatDueThisWeek(save: Pick<GameSave, "eventsLog" | "currentWeek">): boolean {
    // Same test as story's: an fm_ decision with choices (its follow-ups, fm_<beat>_fu_<week>, are messages).
    return save.eventsLog.some(e => e.week === save.currentWeek && e.id.startsWith("fm_") && Array.isArray(e.choices) && e.choices.length > 0)
}

/** Did anything ask the manager for an answer this week? */
export function weekHasDecision(save: Pick<GameSave, "eventsLog" | "currentWeek">): boolean {
    return storyBeatDueThisWeek(save) || save.eventsLog.some(e => e.week === save.currentWeek && decisionRuleFor(e) !== null)
}

/**
 * Never stacks: no new life event while one is still open, or while the desk
 * already holds MAX_OPEN_DECISIONS answers (an older offer still open does
 * not block a light question on its own).
 */
export function deskIsFull(save: Pick<GameSave, "eventsLog">): boolean {
    const open = save.eventsLog.filter(isOpenDecision)
    return open.length >= MAX_OPEN_DECISIONS || open.some(e => e.id.startsWith("life_"))
}

/**
 * Does a life event want this week's light slot (before the budget decides
 * who gets it)? First season: from AGENDA_FROM_WEEK, LIFE_MIN_GAP_WEEKS after
 * the last one, next to other decisions. Later seasons: a hashed chance, only
 * in a week with no other decision. Never on a full desk, and only when
 * someone in the squad has a story left. Reads the save only.
 */
export function lifeWantsWeek(save: LifeSave): boolean {
    if (!lifeEventsApply(save)) return false
    const week = save.currentWeek
    if (seasonOfWeek(week) === 1) {
        if (weekOfSeason(week) < T.AGENDA_FROM_WEEK) return false
        const last = lastLightWeek(save, "life")
        if (last > 0 && week - last < FIRST_HOURS_SCHEDULE.LIFE_MIN_GAP_WEEKS) return false
    } else if (hash01(`life-week|${careerKey(save)}|${week}`) >= T.LATER_SEASON_CHANCE || weekHasDecision(save)) return false
    return !deskIsFull(save) && pickLifeEvent(save) !== null
}

/** Should this week get an agenda decision? It wants the week and the light slot is its. */
export function agendaWantsDecision(save: LifeSave): boolean {
    return lifeWantsWeek(save) && lightSlotFor(save, { pool: "life" })
}

export interface LifePick { player: PlayerSaveData; template: LifeTemplate; mate?: PlayerSaveData }

function pickMate(save: LifeSave, team: TeamSaveData, player: PlayerSaveData, kind: "youngest" | "any"): PlayerSaveData | undefined {
    const others = team.rosterIds
        .map(id => save.players.find(p => p.id === id))
        .filter((p): p is PlayerSaveData => !!p && p.id !== player.id && !p.isRetired)
    if (others.length === 0) return undefined
    if (kind === "youngest") return [...others].sort((a, b) => (a.age ?? 99) - (b.age ?? 99) || a.id.localeCompare(b.id))[0]
    const seed = careerKey(save)
    return [...others].sort((a, b) => hash01(`life-mate|${seed}|${save.currentWeek}|${a.id}`) - hash01(`life-mate|${seed}|${save.currentWeek}|${b.id}`))[0]
}

/**
 * The player and template for this week: the player with the fewest life
 * events this season (one who had one in the last PLAYER_GAP_WEEKS goes
 * last), ties by hash; then one of his templates not yet used for him this
 * season (one the squad saw in the last TEMPLATE_GAP_WEEKS goes last), by
 * hash. Null when nobody qualifies.
 */
export function pickLifeEvent(save: LifeSave): LifePick | null {
    const team = save.teams.find(t => t.id === save.playerTeamId)
    if (!team) return null
    const week = save.currentWeek
    const season = seasonOfWeek(week)
    const seed = careerKey(save)
    const records = lifeRecords(save, season)
    const used = new Set(records.map(r => `${r.template}|${r.playerId}`))
    const options: Array<{ player: PlayerSaveData; templates: LifeTemplate[]; count: number; recent: boolean; h: number }> = []
    for (const pid of team.rosterIds) {
        const player = save.players.find(p => p.id === pid)
        if (!player || player.isRetired) continue
        const templates = templatesFor(player).filter(t => !used.has(`${t.id}|${pid}`) && (!t.mate || pickMate(save, team, player, t.mate)))
        if (templates.length === 0) continue
        const mine = records.filter(r => r.playerId === pid)
        const recent = mine.some(r => week - r.week <= T.PLAYER_GAP_WEEKS)
        options.push({ player, templates, count: mine.length, recent, h: hash01(`life-player|${seed}|${week}|${pid}`) })
    }
    options.sort((a, b) => Number(a.recent) - Number(b.recent) || a.count - b.count || a.h - b.h)
    const best = options[0]
    if (!best) return null
    // A template someone in the squad had in the last TEMPLATE_GAP_WEEKS goes last, so two players never get the same story back to back.
    const lately = new Set(records.filter(r => week - r.week <= T.TEMPLATE_GAP_WEEKS).map(r => r.template))
    const h = (t: LifeTemplate) => hash01(`life-tpl|${seed}|${week}|${best.player.id}|${t.id}`)
    const template = [...best.templates].sort((a, b) => Number(lately.has(a.id)) - Number(lately.has(b.id)) || h(a) - h(b))[0]
    const mate = template.mate ? pickMate(save, team, best.player, template.mate) : undefined
    return { player: best.player, template, mate }
}

/** Effects of an answer, with the team-mate's share and the "he will remember" note. */
function choiceEffects(choice: LifeChoice, mate: PlayerSaveData | undefined): ChoiceEffects {
    const fx: ChoiceEffects = { ...choice.effects }
    if (choice.mate && mate) fx.players = [{ id: mate.id, name: mate.nickname, ...choice.mate }]
    if (choice.followUp) fx.follows = { key: "life.remembers" }
    return fx
}

/** The decision event for a pick (pure; not pushed). */
export function buildLifeEvent(save: LifeSave, pick: LifePick): GameEventSaveData {
    const { player, template, mate } = pick
    const team = save.teams.find(t => t.id === save.playerTeamId)
    const params = { name: player.nickname, club: team?.name ?? "", mate: mate?.nickname ?? "" }
    const key = `life.${template.id}`
    return {
        id: `life_${template.id}_${player.id}_${save.currentWeek}`,
        type: "MORALE",
        week: save.currentWeek,
        acknowledged: false,
        data: {
            ...eventText({ key: `${key}.t`, params }, { key: `${key}.m`, params }),
            severity: "info",
            playerId: player.id,
            playerName: player.nickname,
            lifeTemplate: template.id,
            lifeDefault: template.defaultChoice,
            ...(mate ? { mateId: mate.id, mateName: mate.nickname } : {}),
        },
        choices: template.choices.map(c => ({ id: c.id, ...choiceText({ key: `${key}.c.${c.id}`, params }), effects: choiceEffects(c, mate) })) as GameEventSaveData["choices"],
    }
}

// ---------------------------------------------------------------- follow-ups

const signed = (n: number) => `${n > 0 ? "+" : "-"}${Math.abs(n)}`

/** The effect bundle as a list of the inbox's effect labels ("+3 form and +2 morale"). */
export function effectListRef(fx: ChoiceEffects): TextRef {
    const items: TextRef[] = []
    const stat = (key: string, v: number | undefined) => { if (v) items.push({ key, params: { n: signed(v) } }) }
    stat("ib.fx.morale", fx.morale)
    stat("ib.fx.form", fx.form)
    stat("ib.fx.loyalty", fx.loyalty)
    stat("ib.fx.fatigue", fx.fatigue)
    stat("ib.fx.chemistry", fx.chemistry)
    stat("ib.fx.board", fx.board)
    if (fx.fans) items.push({ key: "ib.fx.fans", params: { n: signed(fx.fans) } })
    if (fx.money) items.push({ key: "life.fx.money", params: { amount: formatSignedCurrency(fx.money, "$", false) } })
    return { key: LIST_REF, params: Object.fromEntries(items.map((r, i) => [i, r])) }
}

/**
 * Follow-ups that are due: an answered request (by hand or by its default)
 * whose answer has a follow-up, FOLLOW_UP weeks on, the player still in the
 * squad. The message names the change and it is applied once.
 */
function sendFollowUps(save: LifeSave, onApplied?: (label: string, ref: TextRef) => void): string[] {
    const sent: string[] = []
    const team = save.teams.find(t => t.id === save.playerTeamId)
    if (!team) return sent
    const fired = new Set(save.acknowledgedEventIds)
    for (const e of [...save.eventsLog]) {
        if (!e.id.startsWith("life_") || e.id.startsWith("life_fu_") || !e.selectedChoiceId) continue
        const data = (e.data ?? {}) as { lifeTemplate?: unknown; playerId?: unknown; mateName?: unknown }
        const template = typeof data.lifeTemplate === "string" ? TEMPLATE_BY_ID.get(data.lifeTemplate) : undefined
        const choice = template?.choices.find(c => c.id === e.selectedChoiceId)
        if (!template || !choice?.followUp || save.currentWeek < e.week + choice.followUp.weeks) continue
        const once = lifeFollowUpOnceId(e.id)
        if (fired.has(once)) continue
        fired.add(once)
        save.acknowledgedEventIds.push(once)
        const playerId = String(data.playerId ?? "")
        const player = team.rosterIds.includes(playerId) ? save.players.find(p => p.id === playerId) : undefined
        if (!player) continue
        const params = { name: player.nickname, club: team.name, mate: typeof data.mateName === "string" ? data.mateName : "" }
        const key = `life.${template.id}.fu.${choice.id}`
        const fx = choice.followUp.effects
        const event: GameEventSaveData = {
            id: `life_fu_${e.id.slice("life_".length)}`,
            type: "MORALE",
            week: save.currentWeek,
            acknowledged: false,
            data: {
                ...eventText({ key: `${key}.t`, params }, { key: "life.fuNote", params: { text: { key: `${key}.m`, params }, effects: effectListRef(fx) } }),
                severity: "info",
                playerId: player.id,
                playerName: player.nickname,
                lifeFollowUpOf: e.id,
            },
        }
        save.eventsLog.push(event)
        const titleRef: TextRef = { key: `${key}.t`, params }
        applyChoiceEffects(save, event, fx, { id: () => `fin_${event.id}`, description: tRefEn(titleRef) })
        onApplied?.(tRefEn(titleRef), titleRef)
        sent.push(event.id)
    }
    return sent
}

// ---------------------------------------------------------------- the hook

export interface PlayerLifeResult { created: string | null; followUps: string[] }

/**
 * The week tick's one call (after normalizeDecisions): send due follow-ups,
 * then, in a week with no decision, raise one life event and give it its
 * deadline and default. `onApplied` runs after each follow-up's change (the
 * weekly report's cause).
 */
export function processPlayerLife(save: LifeSave, onApplied?: (label: string, ref: TextRef) => void): PlayerLifeResult {
    if (!lifeEventsApply(save)) return { created: null, followUps: [] }
    if (!Array.isArray(save.acknowledgedEventIds)) save.acknowledgedEventIds = []
    const followUps = sendFollowUps(save, onApplied)
    if (!agendaWantsDecision(save)) return { created: null, followUps }
    const pick = pickLifeEvent(save)
    if (!pick) return { created: null, followUps }
    const event = buildLifeEvent(save, pick)
    save.eventsLog.push(event)
    save.acknowledgedEventIds.push(lifeOnceId(seasonOfWeek(save.currentWeek), save.currentWeek, pick.template.id, pick.player.id))
    normalizeDecisions(save)
    return { created: event.id, followUps }
}

// ---------------------------------------------------------------- fan meetup

/**
 * The fan meetup's title and message: one of FAN_MEET_VARIANTS, turning
 * through them from a hashed start, so two meetups in a row never read the
 * same. Once the first-month fan club has formed (`fanClub`, its name), the
 * request comes from it by name. Reads the save only.
 */
export function fanMeetText(save: Pick<GameSave, "playerTeamId" | "eventsLog">, club: string, fanClub?: TextRef | null): ReturnType<typeof eventText> {
    if (fanClub) return eventText({ key: "rnd.fan.tClub", params: { fanName: fanClub } }, { key: "rnd.fan.mClub", params: { club, fanName: fanClub } })
    const n = T.FAN_MEET_VARIANTS
    // A start fixed per club (the RNG state moves every week), then the next text each time.
    const start = Math.floor(hash01(`fan-meet|${save.playerTeamId}`) * n)
    const before = save.eventsLog.filter(e => e.id.startsWith("fan_meet_")).length
    const v = (start + before) % n
    return eventText({ key: `rnd.fan.t${v}`, params: { club } }, { key: `rnd.fan.m${v}`, params: { club } })
}
