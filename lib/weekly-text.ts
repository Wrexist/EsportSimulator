/**
 * Weekly Challenge wording shared by the menu, the setup, Home and the
 * result: the rule's name and what it does, and the week as a date.
 */

import { intlLocale, t } from "@/lib/i18n"
import { DRAFT_BUDGET } from "@/engine/draft-cup"
import type { WeeklyChallenge, WeeklyRule } from "@/engine/weekly-challenge"

export function weeklyRuleName(rule: Pick<WeeklyRule, "id">): string {
    return t(`wch.rule.${rule.id}`)
}

export function weeklyRuleBody(rule: WeeklyRule): string {
    return t(`wch.rule.${rule.id}.body`, { budget: rule.budget, normal: DRAFT_BUDGET, age: rule.maxAge ?? rule.minAge ?? 0 })
}

/** "7 Dec": a challenge's Monday or Sunday (ISO date) in the active language. */
export function weeklyDate(iso: string): string {
    const [y, m, d] = iso.split("-").map(Number)
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(intlLocale(), { day: "numeric", month: "short", timeZone: "UTC" })
}

/** "Week of 7 Dec" for a challenge. */
export function weeklyLabel(challenge: Pick<WeeklyChallenge, "starts">): string {
    return t("wch.weekOf", { date: weeklyDate(challenge.starts) })
}
