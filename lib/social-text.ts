/**
 * How the social timeline reads in the active language: the post text, its
 * age ("2h", or the in-game date once it is a week or more old) and short
 * counts ("12.4K", "1,2 Mio.").
 */
import type { SocialPost } from "@/engine/save-types"
import { intlLocale, isTextRef, t, tRef } from "./i18n"
import { formatGameCalendarDate, gameCalendarDate } from "./game-calendar"
import { stampHours } from "./social-reach"

/** The post in the active language; older posts (English only) show as saved. */
export function postText(post: Pick<SocialPost, "content" | "contentRef">): string {
    return isTextRef(post.contentRef) ? tRef(post.contentRef) : post.content
}

/** "842", "12.4K", "1.2M" in the language's own short form. */
export function compactCount(n: number): string {
    const value = Math.max(0, Math.floor(n))
    if (value < 1000) return value.toLocaleString(intlLocale())
    let short = ""
    try {
        short = new Intl.NumberFormat(intlLocale(), { notation: "compact", maximumFractionDigits: 1 }).format(value)
    } catch {
        short = value.toLocaleString(intlLocale())
    }
    // German keeps thousands in full ("92.310"); a timeline shortens them ("92,3 Tsd.").
    if (value >= 10_000 && !/\p{L}/u.test(short)) {
        const k = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 1 }).format(Math.floor(value / 100) / 10)
        return t("soc.count.k", { n: k })
    }
    return short
}

/** An age in hours as the timeline shows it: "now", "45m", "3h", "2d". */
export function ageLabel(hours: number): string {
    if (hours < 1 / 60) return t("soc.time.now")
    if (hours < 1) return t("soc.time.m", { n: Math.max(1, Math.round(hours * 60)) })
    if (hours < 24) return t("soc.time.h", { n: Math.floor(hours) })
    return t("soc.time.d", { n: Math.floor(hours / 24) })
}

/**
 * When a post went up: this week's posts by their age ("2h"), last week's in
 * days, older ones by their in-game date ("Mar 4"), the way a real timeline
 * switches from relative to calendar dates.
 */
export function postTime(post: Pick<SocialPost, "week" | "timestamp">, currentWeek: number, gameStartDate?: string | null): string {
    const weeksAgo = Math.max(0, currentWeek - post.week)
    const hours = stampHours(post.timestamp) + weeksAgo * 7 * 24
    if (hours < 7 * 24 || !gameStartDate) return ageLabel(hours)
    // The day it went up: the week's last day, less the post's own age.
    const day = Math.max(0, 6 - Math.floor(stampHours(post.timestamp) / 24))
    return formatGameCalendarDate(gameCalendarDate(gameStartDate, post.week, day), { month: "short", day: "numeric" })
}
