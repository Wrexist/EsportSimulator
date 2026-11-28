/**
 * Weekly Challenge wording shared by the menu, the setup, Home and the
 * result: the rule's name and what it does, and the week as a date.
 *
 * WEEKLY-02 (audit 28): a challenge starts and ends at Monday 00:00 UTC, the
 * same instant for everyone (lib/weekly-dates.ts). Dates and times are shown
 * in the player's own time zone, so "New challenge" names the local day and
 * time of the change (Sunday afternoon in the Americas, Monday elsewhere).
 */

import { intlLocale, t } from "@/lib/i18n"
import { DRAFT_BUDGET } from "@/engine/draft-cup"
import { WEEKLY_RULES, weeklyChallengeForKey, type WeeklyChallenge, type WeeklyRule } from "@/engine/weekly-challenge"
import { weeklyChangesAt, weeklyStartsAt } from "@/lib/weekly-dates"

export function weeklyRuleName(rule: Pick<WeeklyRule, "id">): string {
    return t(`wch.rule.${rule.id}`)
}

export function weeklyRuleBody(rule: WeeklyRule): string {
    return t(`wch.rule.${rule.id}.body`, { budget: rule.budget, normal: DRAFT_BUDGET, age: rule.maxAge ?? rule.minAge ?? 0 })
}

/**
 * "Week of Dec 7": the local date the challenge started on. `timeZone` is for
 * tests; the game uses the player's own.
 */
export function weeklyLabel(challenge: Pick<WeeklyChallenge, "starts">, timeZone?: string): string {
    const date = weeklyStartsAt(challenge).toLocaleDateString(intlLocale(), { day: "numeric", month: "short", ...(timeZone ? { timeZone } : {}) })
    return t("wch.weekOf", { date })
}

/** "Sun, Dec 13, 4:00 PM": the local day and time the next challenge starts. */
export function weeklyChangeText(challenge: Pick<WeeklyChallenge, "ends">, timeZone?: string): string {
    return weeklyChangesAt(challenge).toLocaleString(intlLocale(), {
        weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}),
    })
}

/**
 * The cup's name on the match screens. The save keeps the English "Draft Cup"
 * for both modes (engine/draft-cup-setup.ts), so a weekly run is named by its
 * mode here, in the reader's language.
 */
export function cupEventName(weekly: boolean): string {
    return weekly ? t("wch.title") : t("dc.title")
}

/**
 * WEEKLY-11 (audit 28): a stored run's week and rule ("Week of Dec 7",
 * "Straight draft") for Load game; `fallback` stands in for a rule this
 * build does not know.
 */
export function weeklyRunParts(run: { key: string; rule: string }, fallback: string): string[] {
    const challenge = weeklyChallengeForKey(run.key)
    const rule = WEEKLY_RULES.find(r => r.id === run.rule)
    return [...(challenge ? [weeklyLabel(challenge)] : []), rule ? weeklyRuleName(rule) : fallback]
}
