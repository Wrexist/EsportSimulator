/**
 * Balance tuning approved after the long-career campaign (E4) and the L21
 * paired match scenarios (E5). Evidence and before/after distributions:
 * docs/launch-readiness/evidence/balance-tuning-2026-10-04.md.
 *
 * Every rule here applies to the managed club and to AI clubs alike. Nothing
 * here scripts an outcome: the rules change costs, flows and thresholds, and
 * all randomness still comes from the seeded week/match RNG (or, where a rule
 * needs a per-player roll, a pure hash of stable ids and the week).
 */

/** Player condition: recovery parity and the cost of a heavy schedule. */
export const CONDITION_TUNING = {
    /** Energy restored per day without a match or activity, for every club. */
    IDLE_DAY_ENERGY: 15,
    /**
     * Share of current fatigue removed per idle day, for every club. Proportional
     * rather than the old flat -12 so recovery stays bounded and a busy
     * schedule (matches + training) keeps some fatigue.
     */
    IDLE_DAY_FATIGUE_RECOVERY_RATE: 0.2,
    /**
     * Idle days no longer add form or morale. Before tuning, the managed club
     * alone gained +1 form / +2 morale per idle day (equilibrium form 100 vs
     * AI 50). Kept as named zeros so the parity is explicit and testable.
     */
    IDLE_DAY_FORM: 0,
    IDLE_DAY_MORALE: 0,
    /** Form change per match result, for both clubs in every committed match. */
    FORM_PER_WIN: 3,
    FORM_PER_LOSS: -3,
    /**
     * SQUAD-64: a player's own match rating moves his form too, by
     * FORM_PER_RATING x (rating - 1.0), capped at +/-FORM_RATING_CAP, so a
     * 1.46 starter and a 0.97 starter in the same results no longer share one
     * form, while the result (+/-3, scaled by the odds) still dominates.
     */
    FORM_PER_RATING: 10,
    FORM_RATING_CAP: 2,
    /**
     * Morale gains from wins are scaled by (100 - morale) / this, capped at
     * full value: full gain up to morale 50, half at 75, a tenth at 95.
     * Before tuning, S-tier wins (+15, loss -3) pinned winning rosters at 100.
     */
    MORALE_GAIN_HEADROOM: 50,
    /**
     * C1: results are judged against the odds. A side's pre-match chance e
     * (Elo expectation) scales the morale and form swing of the result by
     * 1 + RESULT_SURPRISE × (0.5 − e) for a win and 1 + RESULT_SURPRISE × (e − 0.5)
     * for a defeat: a loss to a much stronger side barely hurts, an upset win
     * lifts more, and an even match is unchanged. Same rule for every club.
     */
    RESULT_SURPRISE: 1,
    /** Weekly form/morale drift target is lowered by this much per point of fatigue. */
    FATIGUE_FORM_DRAG: 0.3,
    FATIGUE_MORALE_DRAG: 0.2,
} as const

/** Sponsorship: payouts follow reputation tier and stay proportionate to the wage bill. */
export const SPONSOR_TUNING = {
    /** Base weekly payout range [min, max] by reputation band (exclusive lower bounds). */
    BASE_RANGE_REP_80: [25_000, 60_000] as const,
    BASE_RANGE_REP_60: [12_000, 32_000] as const,
    BASE_RANGE_REP_40: [6_000, 16_000] as const,
    BASE_RANGE_LOW: [2_000, 8_000] as const,
    /** Tier multipliers on the base payout (were PREMIUM 1.8, ELITE 3.5). */
    PREMIUM_MULTIPLIER: 1.5,
    ELITE_MULTIPLIER: 2.2,
    /**
     * One offer's effective weekly income (payout x reputation factor) may not
     * exceed its tier's share of the club's weekly running costs (players +
     * staff + operations), with the base floored at WAGE_BILL_FLOOR so lean
     * small clubs still get normal offers. One deal of each tier covers at
     * most ~1x of running costs (Phase 4.4: was 0.34 of a $20k + $1k x rep
     * floor, which paid a $1.7k/week semi-pro club up to $27k per deal), so
     * raising wages never pays for itself through sponsors.
     *
     * MARKET-03 (2026-11-03): the cap binds for almost every club and was one
     * flat 0.3 for every tier, so every offer paid the same. It is now set per
     * tier, spread by the offer's own roll and lifted for betting money, with
     * the median sponsor income of low, mid and top clubs kept within a few
     * percent of the flat cap (scripts/audit/sponsor-income.ts).
     */
    TIER_SHARE_OF_WAGE_BILL: { STANDARD: 0.26, PREMIUM: 0.29, ELITE: 0.32 } as const,
    /** Each offer's cap moves by up to +/- this share with its base roll (mean unchanged). */
    OFFER_CAP_SPREAD: 0.1,
    /** A betting offer's cap is this much higher: its money pays for its reputation and morale cost. */
    BETTING_CAP_PREMIUM: 1.15,
    /** No single offer, whatever its tier, roll or brand, passes this share. */
    MAX_SHARE_OF_WAGE_BILL: 0.34,
    /** Base floor = BASE + PER_REP x reputation: a famous club with a lean payroll still sells exposure. */
    WAGE_BILL_FLOOR: 2_000,
    WAGE_BILL_FLOOR_PER_REP: 100,
} as const

/** Wage bill used for the sponsor cap: the actual bill, floored by reputation. */
export function sponsorWageBase(weeklyWageBill: number, reputation: number): number {
    return Math.max(weeklyWageBill, SPONSOR_TUNING.WAGE_BILL_FLOOR + SPONSOR_TUNING.WAGE_BILL_FLOOR_PER_REP * Math.max(0, Math.min(100, reputation || 0)))
}

/** Free-agent market: asking wages, buyer tier and long-unsigned retirement. */
export const FREE_AGENT_TUNING = {
    /** Asking wage falls by this share per week unsigned... */
    WAGE_DECAY_PER_WEEK: 0.02,
    /** ...down to this share of the original ask. */
    WAGE_DECAY_FLOOR: 0.25,
    /** Buyer reputation scaling: ask x (MIN + (1 - MIN) x reputation/100). */
    BUYER_REPUTATION_MIN_FACTOR: 0.6,
    /**
     * A club below five senior players may sign a free agent asking up to this
     * weekly wage even when its cash flow is negative (no fee). Indebted clubs
     * otherwise forfeited for months while free agents sat unsigned.
     */
    QUORUM_WAGE_ALLOWANCE: 1_000,
    /** Weeks a free agent stays available before retirement can happen. */
    RETIRE_GRACE_WEEKS: 26,
    /** Pass 2: an oversized pool shortens the grace period (grace / pool factor), never below this. */
    RETIRE_GRACE_MIN_WEEKS: 8,
    /** Weekly retirement chance once past the grace period (age-adjusted below). */
    RETIRE_WEEKLY_CHANCE: 0.015,
    /**
     * Pass 2: the weekly chance is multiplied by (free agents / target), with
     * target = POOL_TARGET_PER_CLUB x clubs, clamped to [MIN, MAX].
     */
    POOL_TARGET_PER_CLUB: 1,
    POOL_FACTOR_MIN: 0.25,
    POOL_FACTOR_MAX: 6,
    /**
     * AI prospect scouting chance is multiplied by (target / free agents),
     * clamped to [SCOUTING_FACTOR_MIN, 1]: youth keeps arriving, but more
     * slowly while the free-agent pool is over target (the hard pause tried
     * in 2a07265d starved youth and was reverted).
     */
    SCOUTING_FACTOR_MIN: 0.15,
    /** Age at/above which the weekly chance doubles; below YOUTH_AGE it halves. */
    RETIRE_VETERAN_AGE: 28,
    RETIRE_YOUTH_AGE: 21,
} as const

/**
 * AI squad maintenance: what the competent managed policy does, AI clubs now
 * do under the same rules (engine/ai/squad-maintenance.ts).
 */
export const AI_SQUAD_TUNING = {
    /**
     * G5: AI clubs pick their starting five (the first five roster slots)
     * each week from the whole senior roster: highest summed overall, with
     * each of the five roles (AWPer, IGL, entry, support, rifler) missing
     * from the five counted as this many overall points lost. The engine
     * takes ROLE_MISSING_EDGE (4% team strength) per missing role, and the
     * AWPer role decides who buys the AWP.
     */
    LINEUP_ROLE_WEIGHT: 6,
    /**
     * Pass 2: AI clubs train every week on the managed club's default
     * regimen (store/game-store.ts: AIM at intensity 5) through the same
     * TrainingProcessor, so development is symmetric.
     */
    TRAINING_FOCUS: "AIM",
    TRAINING_INTENSITY: 5,
    /** Renew contracts ending within this many weeks (pass 2: 4 -> 12, before the expiry wave)... */
    RENEW_WINDOW_WEEKS: 12,
    /** ...for the club's most valuable players (by the AI release ordering)... */
    RENEW_TOP_N: 6,
    /** ...below this age (older players are left to retire or move on). */
    RENEW_MAX_AGE: 33,
    /**
     * ...and a bench player from this age is left to move on, so his place
     * goes to someone younger. Without it a squad kept its veterans until
     * they retired: over ten seasons the median rostered age rose from 23
     * to 29 (scripts/audit/world-drift.ts 521).
     */
    RENEW_BENCH_MAX_AGE: 29,
    /**
     * Opening snapshot contracts were signed before the career began: weeks
     * left are drawn (seeded) between MIN and the nominal length + STAGGER.
     * Phase 5 fix: before, it was the nominal length +/- STAGGER, so no deal
     * of a player aged 20-30 reached its final year in season 1.
     */
    INITIAL_CONTRACT_STAGGER_WEEKS: 26,
    INITIAL_CONTRACT_MIN_WEEKS: 26,
    /**
     * SQUAD-39: an opening contract pays this share of what the club would
     * pay to sign the player today (recruitmentSalary): an existing deal,
     * signed before he was worth today's price. The snapshot floored almost
     * everyone at $250, so a star's first renewal jumped +150%; the full
     * market wage left small clubs with a star at -$5.7k a week.
     */
    OPENING_WAGE_SHARE: 0.75,
    /**
     * Weekly chance an AI club with an open, eligible sponsor slot reviews
     * offers, and its slot count (human cap 3). Pass 2: 0.05 -> 0.25;
     * Phase 4.6: every week (the managed club can look every week too).
     */
    SPONSOR_LOOK_CHANCE: 1,
    /** Pass 2: AI academy prospects leave at this age, and an AI academy holds at most this many (season end). */
    ACADEMY_RELEASE_AGE: 20,
    ACADEMY_MAX_PROSPECTS: 3,
    MAX_SPONSORS: 3,
    /** Human Renew button terms (store/slices/transfer-contract-slice.ts). */
    RENEWAL_SALARY_MULTIPLIER: 1.1,
    /** A renewal pays at least this share of the market ask for a player of his level (engine/personality.ts renewalSalary). */
    RENEWAL_MARKET_SHARE: 0.8,
    /** Most a renewal multiplies the current wage by when it catches up with the market. */
    RENEWAL_MAX_STEP: 2.5,
    RENEWAL_EXTENSION_WEEKS: 52,
    RENEWAL_RUNWAY_WEEKS: 26,
    /** Upgrade attempt cadence during transfer windows (spread by team id). */
    UPGRADE_EVERY_WEEKS: 4,
    /** A free agent must beat the weakest starter by at least this much skill. */
    UPGRADE_MIN_SKILL_GAIN: 5,
    /** Bound the wage quotes per attempt (performance). */
    UPGRADE_MAX_QUOTES: 12,
    /** No upgrade signing at or above this roster size. */
    MAX_ROSTER: 7,
} as const

/**
 * Regional league (Phase 4.4). Before it, a passive club played a median of
 * 4 official matches a season (143 of 197 AI clubs under 20; campaign
 * 2026-10-11 "before"). Every club now plays a weekly league in two splits a
 * season, in divisions of about ten clubs per region, with promotion and
 * relegation between splits.
 *
 * Fixture target: 30-45 official matches a season for a typical club. A
 * double round robin of ten is 18 league matches a split (36 a season); with
 * the open/regional events lower clubs reach, that lands in the band.
 * Divisions of busy international clubs (median world rank <= 30) play a
 * single round robin (9 a split) because the circuit already gives them
 * 25-60 matches. One league round per week at most, on a weekday, so a club
 * never has two league games in a week and the weekend stays free for events.
 */
export const LEAGUE_TUNING = {
    /** Club region -> league region (small regions share a conference). */
    REGION_OF: {
        EU: "EUROPE", MENA: "EUROPE", CIS: "CIS",
        NA: "AMERICAS", BR: "AMERICAS", SA: "AMERICAS",
        ASIA: "ASIA_PACIFIC", OCE: "ASIA_PACIFIC", OCEANIA: "ASIA_PACIFIC",
    } as Record<string, "EUROPE" | "CIS" | "AMERICAS" | "ASIA_PACIFIC">,
    DEFAULT_REGION: "EUROPE" as const,
    REGION_NAMES: { EUROPE: "Europe", CIS: "CIS", AMERICAS: "Americas", ASIA_PACIFIC: "Asia-Pacific" } as const,
    /** Clubs per division (a region of N clubs gets round(N / size) divisions, sized as evenly as possible). */
    DIVISION_TARGET_SIZE: 10,
    /** A division whose median world ranking is at most this plays a single round robin. */
    LIGHT_SCHEDULE_MEDIAN_RANK: 30,
    /** Week-of-season windows. The split is drawn on drawWeek; rounds are spread over firstWeek..lastWeek. */
    SPLITS: [
        { split: 1 as const, drawWeek: 1, firstWeek: 2, lastWeek: 24 },
        { split: 2 as const, drawWeek: 26, firstWeek: 27, lastWeek: 49 },
    ],
    /** A split can be drawn late (old saves, careers started mid-split) while at least this many weeks remain. */
    LATE_DRAW_MIN_WEEKS: 8,
    PROMOTED: 2,
    RELEGATED: 2,
    MATCH_FORMAT: "BO1" as const,
    /** Preferred weekdays (0 = Mon). Events prefer Fri-Sun, so league nights stay clear of them. */
    DAYS_DOUBLE: [1, 2, 0, 3],
    DAYS_SINGLE: [2, 1, 3, 0],
    /**
     * Weekly central distribution by division level (index = level - 1; the
     * last value applies to every deeper level). Replaces the flat $15,000
     * "league revenue share" every club received regardless of stature.
     *
     * Progression update (2026-11-28, B4 "every promotion pays"): nine
     * entries, so every step up from Division 9 (Europe's deepest) pays more;
     * the bottom stays $2,500. Was [8,000, 6,000, 4,500, 3,500, 2,500]
     * (levels 5 and deeper all paid $2,500). Same rule for the managed club
     * and every computer club.
     */
    CENTRAL_PAYMENT_BY_LEVEL: [9_000, 7_000, 5_500, 4_500, 3_700, 3_200, 2_800, 2_650, 2_500] as const,
    /** Paid to clubs outside the league (none normally; old saves until the first draw). */
    CENTRAL_PAYMENT_FALLBACK: 2_500,
    /**
     * Split prize pool by division level (index = level - 1; the last value
     * applies deeper), paid by final table position. B4: was
     * [120k, 60k, 35k, 20k, 12k] (levels 5 and deeper all $12k).
     */
    SPLIT_PRIZE_POOL_BY_LEVEL: [120_000, 60_000, 35_000, 22_000, 18_000, 15_000, 13_000, 12_500, 12_000] as const,
    SPLIT_PRIZE_SHARES: [0.40, 0.20, 0.10, 0.10, 0.05, 0.05, 0.05, 0.05] as const,
    /** Reputation for a division title (top division / any other). */
    CHAMPION_REPUTATION_TOP: 4,
    CHAMPION_REPUTATION: 2,
    /** AI-vs-AI league match records are kept this many weeks; the table keeps the results. */
    AI_MATCH_RECORD_WEEKS: 4,
    /** Finished splits kept in league history. */
    HISTORY_SPLITS: 4,
} as const

/**
 * Club economy (Phase 4.4). Before: every club got $15,000/week of league
 * share plus a sponsor floor of $2,000 + $150 x reputation, so every non-elite
 * club made $19-23k a week doing nothing and the managed club banked
 * +$3-5M a season. Now the unconditional income is small, clubs pay for their
 * operation, and starting cash is a fixed number of weeks of running costs,
 * so every tier starts with the same runway and has to earn (sponsors,
 * prizes, league finish) to grow. Same rules for the managed and AI clubs.
 */
/**
 * Career difficulty for a club you take over (the new-game picker). It moves
 * the same levers a custom club's difficulty does: starting cash and the
 * club's recurring income (team.difficultySettings). MODES-18: the unused
 * fans and prize-money multipliers were removed.
 */
export const CAREER_DIFFICULTY = {
    easy: { label: "Relaxed", hint: "More starting cash and more income every week. Room for mistakes.", cash: 1.5, incomeMultiplier: 1.2 },
    normal: { label: "Normal", hint: "The club as it is.", cash: 1, incomeMultiplier: 1 },
    hard: { label: "Hard", hint: "Less starting cash and less income. Every wage matters.", cash: 0.6, incomeMultiplier: 0.85 },
} as const
export type CareerDifficulty = keyof typeof CAREER_DIFFICULTY

export const CLUB_ECONOMY_TUNING = {
    /**
     * Base partner income (minor partners, platform revenue): BASE + PER_REP x
     * reputation per week, earned before any signed deal; signed deals add on
     * top. Was a max() floor of 2,000 + 150 x rep.
     */
    SPONSOR_FLOOR_BASE: 400,
    SPONSOR_FLOOR_PER_REP: 30,
    /** Club operations (travel, admin, content, housing): BASE + PER_REP x reputation per week. */
    OPERATIONS_BASE: 300,
    OPERATIONS_PER_REP: 15,
    /** Starting cash = this many weeks of running costs (wages, staff, upkeep, operations)... */
    STARTING_RUNWAY_WEEKS: 26,
    /** ...rounded to this step, never below the minimum. */
    STARTING_BUDGET_ROUND: 10_000,
    STARTING_BUDGET_MIN: 100_000,
    /** AI administration: after this many consecutive insolvent weeks (the managed club's bankruptcy rule). */
    ADMINISTRATION_WEEKS: 8,
    ADMINISTRATION_REPUTATION_PENALTY: 10,
    /**
     * New owners recapitalise an AI club in administration to this many weeks
     * of its (cut) running costs; without it a club that only breaks even
     * stays insolvent forever, re-enters administration every 8 weeks and
     * forfeits its fixtures (campaign 2026-10-11: 61 insolvent AI clubs, 56
     * short rosters in season 2). The managed club instead goes bankrupt and
     * the manager moves to another club.
     */
    ADMINISTRATION_RECAPITALISE_WEEKS: 8,
    /** AI cost control: an AI club losing money with less than this runway lets its highest-paid staff go (one a week). */
    COST_CONTROL_RUNWAY_WEEKS: 26,
} as const

/**
 * AI club economy (Phase 4.6). Money pressure is for the managed club; AI
 * clubs are run by prudent owners so the world stays healthy and
 * competitive. Campaign 2026-10-11 (6 careers x 2 seasons) before this:
 * ~47 administrations per career in season 2 (13 clubs twice or three
 * times), AI rosters down to 3 players, the median wage of a contract an AI
 * club signed $2,094/week against $330 for the snapshot contracts it let
 * lapse, and top clubs filling barely half their sponsor slots.
 *
 * An AI club commits to a new recurring cost (a signing, a raise, staff,
 * facilities, training) only while its weekly net after the cost keeps
 * SURPLUS_SHARE of income in hand, and answers a deficit the way the
 * competent managed policy does: bench first, then staff, a facility
 * level, then an overpaid starter for a cheaper free agent
 * (engine/ai/club-budget.ts).
 */
export const AI_ECONOMY_TUNING = {
    /** A club that must sell (cost cutting, administration) lists the player at this share of his market value. */
    DISTRESSED_LISTING_SHARE: 0.8,
    /** Share of weekly income an AI club keeps as surplus when it takes on a new recurring cost. */
    SURPLUS_SHARE: 0.05,
    /** A transfer fee leaves at least this many weeks of running costs in the bank. */
    FEE_RESERVE_WEEKS: 12,
    /**
     * Beyond the bench, cost control cuts (staff, a facility level, an
     * overpaid starter; one step a week) while the deficit leaves less
     * runway than this, or the club is in debt...
     */
    CUT_RUNWAY_WEEKS: 52,
    /** ...a starter swap at most once per this many weeks per club... */
    SWAP_EVERY_WEEKS: 2,
    /** ...and only for a replacement asking at most this share of the starter's wage. */
    SWAP_MAX_WAGE_SHARE: 0.6,
    /** Emergency (below five players) and trialist contracts. */
    EMERGENCY_CONTRACT_WEEKS: 26,
    /** Trialist from the local scene when free agency is empty: skill range and age range. */
    TRIALIST_SKILL: [42, 52] as const,
    TRIALIST_AGE: [18, 22] as const,
} as const

/** Weekly running costs the starting runway is measured against. */
export function clubOperationsCost(reputation: number): number {
    const rep = Math.max(0, Math.min(100, Number.isFinite(reputation) ? reputation : 50))
    return Math.round(CLUB_ECONOMY_TUNING.OPERATIONS_BASE + CLUB_ECONOMY_TUNING.OPERATIONS_PER_REP * rep)
}

export function sponsorIncomeFloor(reputation: number): number {
    const rep = Math.max(0, Math.min(100, Number.isFinite(reputation) ? reputation : 50))
    return Math.round(CLUB_ECONOMY_TUNING.SPONSOR_FLOOR_BASE + CLUB_ECONOMY_TUNING.SPONSOR_FLOOR_PER_REP * rep)
}

/** League central payment for a division level (undefined = not in the league). */
export function leagueCentralPayment(level: number | undefined): number {
    if (!level || !Number.isFinite(level) || level < 1) return LEAGUE_TUNING.CENTRAL_PAYMENT_FALLBACK
    const table = LEAGUE_TUNING.CENTRAL_PAYMENT_BY_LEVEL
    return table[Math.min(table.length, Math.floor(level)) - 1]
}

/**
 * Board objectives and confidence (Phase 4.4). Confidence moves every week
 * with a named cause (results, league position against the objective,
 * finances) and at two reviews (mid-season after split 1, season end).
 * Consequences are telegraphed: a warning under WARN_BELOW, a final warning
 * (on notice) under NOTICE_BELOW, and dismissal at SACK_AT_OR_BELOW only
 * while on notice. A dismissed manager goes to the job market.
 */
export const BOARD_TUNING = {
    NEW_BOARD_CONFIDENCE: 60,
    /** Weekly movement is clamped so one bad week never decides a career. */
    WEEKLY_MAX_MOVE: 5,
    RESULT_WIN: 0.8,
    RESULT_LOSS: -0.8,
    /** Elo gap that makes a result an upset or an expected outcome. */
    UPSET_ELO_GAP: 100,
    UPSET_WIN: 1.5,
    EXPECTED_LOSS: -1.5,
    EXPECTED_WIN: 0.3,
    UPSET_LOSS: -0.3,
    TITLE: 4,
    TITLE_S_TIER: 8,
    /** League table vs objective, once LEAGUE_MIN_PLAYED matches of the split are played. */
    LEAGUE_ON_TRACK: 0.3,
    LEAGUE_BEHIND: -0.6,
    LEAGUE_MIN_PLAYED: 3,
    /** Weekly finance pressure by state. */
    FINANCE_RISK: -1,
    FINANCE_CRISIS: -2,
    FINANCE_INSOLVENT: -3,
    /** Reviews. */
    REVIEW_LEAGUE_EXCEEDED: 10,
    REVIEW_LEAGUE_MET: 6,
    REVIEW_LEAGUE_MISSED: -6,
    REVIEW_LEAGUE_FAILED: -12,
    REVIEW_RANK_EXCEEDED: 10,
    REVIEW_RANK_MET: 6,
    REVIEW_RANK_MISSED: -6,
    REVIEW_RANK_FAILED: -12,
    REVIEW_FINANCE_MET: 4,
    /** Title-winning clubs: the board's trophy ambition (a club that won N last season is asked for N, capped). */
    REVIEW_TROPHIES_MET: 6,
    REVIEW_TROPHIES_MISSED: -6,
    TROPHY_AMBITION_MAX: 3,
    REVIEW_FINANCE_MISSED: -8,
    /** Finance objective: end the season with at least max(SHARE x season-start cash, WEEKS x running costs). */
    FINANCE_CASH_SHARE: 0.5,
    FINANCE_MIN_WEEKS_OF_COSTS: 8,
    /** Consequences. */
    WARN_BELOW: 40,
    NOTICE_BELOW: 25,
    SACK_AT_OR_BELOW: 10,
    /** Confidence that clears warnings. */
    RECOVERED_AT: 50,
    /** No warnings or dismissal in the first weeks of a tenure. */
    TENURE_GRACE_WEEKS: 8,
    HISTORY_LENGTH: 16,
    /** Job offers a dismissed manager receives. */
    DISMISSAL_OFFERS: 3,
} as const

/**
 * World ranking (Phase 4.8). Elo is the ranking: world rank = Elo order, the
 * league tier is the rank band at the last season end. The previous model
 * gave the winner and the loser different K-factors (by rank, an upset bonus,
 * margin bonuses for the winner only) so every match created points (pool
 * mean 1366 -> 1427 -> 1484 over two seasons), counted "calibration" matches
 * from a match log the league trims to four weeks (so most clubs stayed on
 * the volatile K = 32 forever), and set tiers from absolute Elo, so the S tier
 * grew from 10 clubs to 83 after week one and ~132 by the end of season two
 * (campaign evidence phase4-8-rankings-before.json). Now:
 *  - one K per match, by importance (league < qualifier < event tier <
 *    playoffs; friendlies are unrated), and the same points move from loser
 *    to winner, so the pool never inflates;
 *  - margin of victory scales K a little, damped when the favourite wins big
 *    (it already expected to);
 *  - a new club's first matches move faster (provisional K, shared by both
 *    sides so the exchange stays zero-sum);
 *  - between seasons every rating moves REGRESSION toward the pool mean
 *    (order preserving, so no rank changes at the rollover);
 *  - tiers by rank bands at season end.
 */
export const RANKING_TUNING = {
    /** K by match importance. FRIENDLY (preseason friendlies, scrims) is unrated. */
    K: {
        FRIENDLY: 0,
        LEAGUE: 8,
        QUALIFIER: 10,
        C_TIER: 10,
        B_TIER: 12,
        A_TIER: 16,
        S_TIER: 20,
    } as Record<string, number>,
    /** Playoff (elimination bracket) matches of an event weigh this much more. */
    PLAYOFF_MULTIPLIER: 1.25,
    /** Margin of victory: up to +MOV_MAX of K at MOV_FULL_ROUND_DIFF rounds per map. */
    MOV_MAX: 0.25,
    MOV_FULL_ROUND_DIFF: 10,
    /** Autocorrelation damping of the margin bonus: SCALE / (SCALE + favourite's Elo edge / 1000). */
    MOV_DAMPING_SCALE: 2.2,
    /** Clubs with fewer rated matches than this get a provisional K (new orgs only). */
    PROVISIONAL_MATCHES: 20,
    PROVISIONAL_MULTIPLIER: 2,
    /** No rating falls below this; the exchange is clamped so it stays zero-sum. */
    FLOOR: 600,
    /** Share of the distance to the pool mean removed at every season end. */
    REGRESSION: 0.1,
    /**
     * League tiers by world-rank band at season end, as cumulative shares of
     * the clubs (rounded): in the 198-club world S = ranks 1-16, A = 17-48,
     * B = 49-111, C = 112 and below.
     */
    TIER_BANDS: [
        { tier: "S_TIER", share: 0.08 },
        { tier: "A_TIER", share: 0.24 },
        { tier: "B_TIER", share: 0.56 },
    ] as const,
} as const

/** Tournament entry for the managed club. */
export const REGISTRATION_TUNING = {
    /** Open qualifiers are entered automatically (same eligibility and double-entry rules as the Register button). */
    AUTO_REGISTER_OPEN_QUALIFIERS: true,
} as const

/**
 * Hall of Fame: a few inductions per season, not every long career. Every
 * criterion reads a real career number (Phase 5.1): official maps, the
 * rounds-weighted rating, official kills, titles won on the roster, Majors
 * and season awards. Career matches include a player's pre-career record.
 */
export const HALL_OF_FAME_TUNING = {
    /** Each of these counts as one achievement; two are needed. */
    CAREER_KILLS: 2_500,
    CAREER_MATCHES: 350,
    CAREER_RATING: 1.15,
    /** Rating counts only over a real career (official maps). */
    RATING_MIN_MAPS: 250,
    CAREER_TITLES: 6,
    TOP20_PLACEMENTS: 3,
    /** Any one of these alone inducts. */
    AUTO_MAJOR_WINS: 2,
    AUTO_SEASON_MVPS: 2,
    AUTO_RATING: 1.2,
    ACHIEVEMENTS_REQUIRED: 2,
} as const

/**
 * Records & season awards (Phase 5.1). A map's competition weight is the
 * Phase 4.8 rating K of its competition relative to an S-tier event
 * (RANKING_TUNING.K), so a league map counts 0.4 and a Major map 1.0; league
 * maps are further scaled by the division the club plays in.
 */
export const RECORDS_TUNING = {
    /** League map weight by division level (index = level - 1; the last value applies deeper). */
    LEAGUE_DIVISION_FACTOR: [1, 0.75, 0.55, 0.4] as const,
    /** Official maps needed to be ranked for season awards (lowered to half the busiest player's maps in a short season). */
    AWARD_MIN_MAPS: 20,
    /** Season lines kept per player (older seasons stay in the career totals). */
    SEASON_LINES_CAP: 12,
    /** Closed seasons kept in the record book. */
    HONOURS_CAP: 30,
    /** Reputation changes kept on the manager. */
    REPUTATION_LOG_CAP: 24,
    /** Manager stints kept. */
    STINTS_CAP: 40,
} as const

/** Round economy: saving has value, so buying every round is not automatically best. */
export const ROUND_ECONOMY_TUNING = {
    /**
     * Default (AI and un-called managed) buy thresholds on average team cash.
     * Before tuning (2000/3200/4500) FULL needed $4,500, so teams holding
     * rifle + helmet money ($3,700) bought a Galil, and a manager calling FULL
     * every round gained +14.5 pp. FULL now starts at rifle + helmet; forcing
     * needs a little more cash so a lost pistol round is followed by a save.
     * Calibrated with scripts/launch/l21-paired-scenarios.ts (200 seeds).
     */
    FORCE_MIN_AVG_CASH: 2200,
    SEMIBUY_MIN_AVG_CASH: 3000,
    FULL_MIN_AVG_CASH: 3700,
    /**
     * Loss bonus by consecutive losses (index 0 = first loss). Was
     * 1900/2400/2900/3400/3400, which paid enough to buy every round, so
     * saving was under-rewarded. Now $1,400 + $500 per consecutive loss.
     */
    LOSS_BONUS_LADDER: [1400, 1900, 2400, 2900, 3400] as const,
} as const

/**
 * Personalities and the dressing room (Phase 5.2, engine/personality.ts and
 * engine/processors/dressing-room.ts). The same rules for every club; the UI
 * (ARCHETYPE_INFO, squad and player screens, negotiation) quotes these
 * values, so copy and engine cannot drift.
 */
export const PERSONALITY_TUNING = {
    // ── playstyle traits (derived once from attributes and role) ──
    /** Entry fragger: (entry + reaction) / 2, or (reaction + creativity) / 2 without an entry stat. */
    TRAIT_AGGRESSIVE_MIN: 62,
    /** AWPer who holds rather than improvises: creativity below this. */
    TRAIT_PASSIVE_AWP_MAX_CREATIVITY: 50,
    /** Support anchor: teamwork at least this and creativity below TRAIT_PASSIVE_ANCHOR_MAX_CREATIVITY. */
    TRAIT_PASSIVE_ANCHOR_TEAMWORK: 75,
    TRAIT_PASSIVE_ANCHOR_MAX_CREATIVITY: 40,
    /** Clutch at least this, stress resistance at least this - 5. */
    TRAIT_CLUTCHER_MIN: 82,
    /** Trading at least this. */
    TRAIT_TRADER_MIN: 72,
    /** Without a trading stat (snapshot players): (teamwork + reaction) / 2 at least this, not an AWPer. */
    TRAIT_TRADER_PROXY_MIN: 68,

    // ── result reactions (× the tier/derby/psychologist morale delta) ──
    RESULT_HOTHEAD: 1.5,
    RESULT_QUIET: 0.75,
    RESULT_SHOWMAN_WIN: 1.25,
    RESULT_PROFESSIONAL_LOSS: 0.75,

    // ── playing time ──
    /** Official starts in a row that make a player a regular starter. */
    REGULAR_STARTS: 3,
    /** Official matches in a row a regular can sit out (fit) before he minds. */
    BENCH_MATCHES: 3,
    BENCH_MORALE_PER_WEEK: 3,
    BENCH_MORALE_FLOOR: 20,
    /** Ambitious, Showman. */
    BENCH_FACTOR_HIGH: 1.5,
    /** Loyal, Quiet. */
    BENCH_FACTOR_LOW: 0.5,

    // ── wage fairness (Ambitious, Mercenary) ──
    /** Unhappy when his wage is under this share of a lower-rated teammate's. */
    WAGE_FAIRNESS_SHARE: 0.6,
    /** "Lower-rated": at least this many overall points below him. */
    WAGE_FAIRNESS_MIN_GAP: 3,
    WAGE_MORALE_PER_WEEK: 2,
    WAGE_MORALE_FLOOR: 30,

    // ── transfer requests (managed club; Ambitious, Mercenary) ──
    UNHAPPY_MORALE: 40,
    REQUEST_AFTER_WEEKS: 4,
    REQUEST_COOLDOWN_WEEKS: 16,
    REQUESTS_PER_SEASON: 2,
    REQUEST_ACCEPT_MORALE: 10,
    REQUEST_PROMISE_MORALE: 5,
    REQUEST_REFUSE_MORALE: -10,
    REQUEST_REFUSE_LOYALTY: -5,

    // ── promises ──
    PROMISE_START_WEEKS: 8,
    /** A "you'll start" promise breaks after this many official matches in a row sat out while fit. */
    PROMISE_START_BENCH_LIMIT: 2,
    PROMISE_COMPETE_WEEKS: 26,
    /** World-ranking places climbed that keep a "we'll compete for titles" promise (a trophy also does). */
    PROMISE_COMPETE_RANK_GAIN: 10,
    PROMISE_KEPT_MORALE: 10,
    PROMISE_KEPT_LOYALTY: 5,
    PROMISE_BROKEN_MORALE: -20,
    PROMISE_BROKEN_LOYALTY: -15,

    // ── training and mentors ──
    TRAINING_PROFESSIONAL: 1.1,
    /** Hothead, Showman. */
    TRAINING_DISTRACTED: 0.95,
    MENTOR_TRAINING: 1.25,
    MENTOR_MIN_AGE: 27,
    MENTEE_MAX_AGE: 21,

    // ── captain: share of a defeat's morale loss spared for the lineup he plays in ──
    /** leader stat / this = percent spared (leader 80 → 20%). */
    CAPTAIN_LEADER_DIVISOR: 4,
    CAPTAIN_LEADER_BONUS: 0.1,
    CAPTAIN_MAX_SHIELD: 0.35,

    // ── contracts (manager negotiation, AI signings and renewals) ──
    WAGE_LOYAL: 0.9,
    WAGE_MERCENARY: 1.1,
    /** Ambitious joining a club AMBITIOUS_GAP+ league tiers below his level. */
    WAGE_AMBITIOUS_BELOW: 1.15,
    AMBITIOUS_GAP: 2,
    /** A player's level on the league-tier scale by overall rating (S / A / B, else C). */
    LEVEL_S_OVR: 62,
    LEVEL_A_OVR: 57,
    LEVEL_B_OVR: 50,
    LENGTH_LOYAL: 1.3,
    LENGTH_MERCENARY: 0.75,
    /** Share of the usual renewal raise (+10% → Loyal +5%, Mercenary +20%). */
    RENEWAL_RAISE_LOYAL: 0.5,
    RENEWAL_RAISE_MERCENARY: 2,
    /** Rejecting a club's bid for a Mercenary. */
    MERCENARY_BID_REJECT_MORALE: -6,

    // ── amicability (how easy-going he is; Phase 5 fix) ──
    /**
     * The snapshot gave every player 70. Snapshot players now get the base of
     * their archetype plus a triangular id-hash spread of ± AMICABILITY_SPREAD
     * (engine/personality.ts deriveAmicability): about 8% fall under the
     * rift's 35 and 14% under synergy's 40 (pair clash), under 1% under 20.
     */
    AMICABILITY_BASE: { PROFESSIONAL: 62, AMBITIOUS: 54, LOYAL: 72, MERCENARY: 48, HOTHEAD: 40, LEADER: 72, SHOWMAN: 66, QUIET: 52 },
    AMICABILITY_SPREAD: 35,
    AMICABILITY_MIN: 5,
    AMICABILITY_MAX: 99,
} as const

/**
 * Phase 5.3 storylines and press conferences (engine/storylines/). Every
 * number a storyline choice or press answer applies lives here, and the
 * decision copy reads it from here, so the stated effect is the applied one.
 */
export const STORY_TUNING = {
    // ── caps ──
    /** Active arcs involving the managed club at once. */
    MAX_ACTIVE_MANAGED: 2,
    /** Most arcs of a kind the managed club starts in one season (kinds not listed: no cap). */
    MAX_PER_SEASON: { CONTRACT_STANDOFF: 2, RIFT: 2 } as Partial<Record<string, number>>,
    /** Resolved arcs kept in the save (player logs, cooldowns), newest first. */
    KEEP_RESOLVED: 30,
    /** Beat lines kept per arc. */
    LOG_LENGTH: 8,
    /** A decision beat waits (up to this many weeks) while MAX_OPEN_DECISIONS answers are already open. */
    DECISION_WAIT_WEEKS: 3,
    /** Weeks to answer a storyline decision. */
    DECISION_WINDOW: 2,

    // ── form: official map ratings at the managed club, newest last ──
    FORM_WINDOW: 8,

    // ── contract standoff ──
    /**
     * Window: his final year (weeks left). Phase 5 fix: it was 6-12 weeks
     * among the top three, which no prime-age opening deal reached in season 1
     * (0 standoffs in the 3-seed campaign). HOME-19 (2026-11-18): the second
     * half of that year (26), so an agent never goes public with 45+ weeks left.
     */
    STANDOFF_MIN_WEEKS: 6,
    STANDOFF_MAX_WEEKS: 26,
    /** MODES-20: a player the club signed fewer than this many weeks ago is not a standoff (he chose these terms). */
    STANDOFF_MIN_TENURE_WEEKS: 20,
    /** Top-N players by overall rating at the club (the starting-five calibre). */
    STANDOFF_TOP_N: 5,
    /** Wage he asks: the usual renewal wage (Phase 5.2, by archetype) times this. */
    STANDOFF_PREMIUM: 1.1,
    STANDOFF_EXTENSION_WEEKS: 52,
    /** Weeks of the raise the club must hold in the bank (the Renew button's gate). */
    STANDOFF_RUNWAY_WEEKS: 26,
    STANDOFF_OFFER_MORALE: 5,
    STANDOFF_OFFER_LOYALTY: 3,
    /** "Wait": still unrenewed this many weeks before his deal ends, he hands in a transfer request... */
    STANDOFF_REQUEST_BEFORE_END: 3,
    /** ...or this many weeks after the talks open, whichever is sooner. */
    STANDOFF_PATIENCE_WEEKS: 8,
    /** A listed player not sold within this many weeks ends the story. */
    LISTED_RESOLVE_WEEKS: 8,

    // ── rising star ──
    RISING_MAX_AGE: 21,
    RISING_MIN_MAPS: 6,
    RISING_RATING: 1.15,
    RISING_PROMISE_MORALE: 4,
    RISING_PROMISE_LOYALTY: 3,
    RISING_QUIET_RESOLVE_WEEKS: 6,

    // ── slump ──
    SLUMP_MAPS: 5,
    SLUMP_RATING: 0.9,
    /** ...and at least this far under his career rating (a 0.85 player at 0.85 is not in a slump). */
    SLUMP_BELOW_CAREER: 0.1,
    SLUMP_BACK_MORALE: 6,
    SLUMP_BENCH_MORALE: -3,
    SLUMP_REST_FATIGUE: -10,
    SLUMP_REST_MORALE: 3,
    /** Back in form: this average over the last RECOVERY_MAPS maps, all played since the slump began. */
    RECOVERY_MAPS: 3,
    RECOVERY_RATING: 1.0,
    /** Out of the side: official matches in a row on the bench. */
    DROPPED_BENCHED: 3,
    SLUMP_MAX_WEEKS: 8,

    // ── rivalry ──
    /** Meetings before the biggest rival counts as a rivalry. */
    RIVAL_MIN_MEETINGS: 3,
    /** Weeks ahead of the fixture the build-up may start. */
    RIVAL_LOOKAHEAD: 1,

    // ── veteran's last dance ──
    LAST_DANCE_MIN_AGE: 31,
    /** Season-end retirement chance (engine/processors/event-processor.ts) that makes it a story. */
    LAST_DANCE_MIN_CHANCE: 0.1,
    /** Weeks of the season the hint can come (the retirement check runs in week 52). */
    LAST_DANCE_FROM_WEEK: 28,
    LAST_DANCE_TO_WEEK: 46,
    /** Persuaded: this season's retirement chance is multiplied by this. */
    PERSUADE_RETIREMENT_FACTOR: 0.5,
    PERSUADE_MORALE: 5,
    PERSUADE_LOYALTY: 5,

    // ── dressing-room rift ──
    /** Two starters this unfriendly (amicability) clash after a bad run. */
    RIFT_AMICABILITY: 35,
    RIFT_SIDE_WITH: 8,
    RIFT_SIDE_AGAINST: -6,
    RIFT_CLEAR_MORALE: 4,
    RIFT_CLEAR_CHEMISTRY: -2,
    RIFT_RESOLVE_WEEKS: 3,

    // ── giant-killer run ──
    GIANT_WINDOW_WEEKS: 3,
    /** "Ranked much higher": at least this many world-ranking places above the winner... */
    GIANT_RANK_GAP: 15,
    /** ...and at least this share of the winner's rank (#150 must beat #90 or better). */
    GIANT_RANK_SHARE: 0.4,
    /** Another club's run only makes news when both beaten clubs are in this top. */
    GIANT_AI_MAX_OPP_RANK: 20,
    /** The managed club's run: followers gained and board confidence, applied once. */
    GIANT_FANS: 2000,
    GIANT_BOARD: 2,
    GIANT_RESOLVE_WEEKS: 3,

    // ── board under pressure ──
    BOARD_PRESSURE_BELOW: 45,
    BOARD_ULTIMATUM_AFTER_WEEKS: 2,
    BOARD_MAX_WEEKS: 20,

    // ── cooldowns: weeks since the club's last arc of the kind, and since the subject's last one ──
    COOLDOWN_KIND: {
        CONTRACT_STANDOFF: 10, RISING_STAR: 8, SLUMP: 8, RIVALRY: 4,
        LAST_DANCE: 4, RIFT: 8, GIANT_KILLER: 8, BOARD_PRESSURE: 12,
    },
    COOLDOWN_SUBJECT: {
        CONTRACT_STANDOFF: 26, RISING_STAR: 52, SLUMP: 12, RIVALRY: 6,
        LAST_DANCE: 52, RIFT: 16, GIANT_KILLER: 13, BOARD_PRESSURE: 16,
    },

    // ── press conferences ──
    PRESS_BOLD_MORALE: 3,
    PRESS_BOLD_FANS: 1000,
    PRESS_BOLD_BOARD: -1,
    PRESS_MEASURED_BOARD: 1,
    /** A bold match answer is settled by the result: backed up, or thrown back at you. */
    PRESS_BOLD_WIN_FANS: 2000,
    PRESS_BOLD_WIN_BOARD: 2,
    PRESS_BOLD_LOSS_MORALE: -4,
    PRESS_BOLD_LOSS_BOARD: -3,
    PRESS_PLAYER_BACK_MORALE: 4,
    PRESS_PLAYER_CRITICISE_MORALE: -4,
    PRESS_PLAYER_CRITICISE_BOARD: 1,
    PRESS_PLAYER_STAY_LOYALTY: 2,
    PRESS_TEAM_MORALE: 1,
    PRESS_FORM_FANS: 500,
    /** A question about a player in form needs this rating over his last SLUMP_MAPS maps. */
    PRESS_STAR_RATING: 1.1,
    /** League decider: this many league rounds or fewer left for the club. */
    PRESS_DECIDER_ROUNDS: 2,
    /** Weeks between press conferences, finals excepted (a top club met a top-10 side most weeks: 27 a season). */
    PRESS_MIN_WEEKS_BETWEEN: 4,
} as const

/**
 * Fatigue a match adds to every player who plays it, by format. COMP-10
 * (2026-11-18): a round-robin league now plays inside its listed weeks, up
 * to four BO1 rounds a week (Global Pro League Finals, Conference, Perfect
 * Realm), and at 10 a BO1 its clubs averaged fatigue 67-74 through the event.
 * A league BO1 (stage "League Match") costs LEAGUE_BO1; every other match is
 * unchanged.
 */
export const MATCH_FATIGUE_TUNING = {
    BO1: 10,
    BO3: 15,
    BO5: 25,
    LEAGUE_BO1: 3,
} as const

/** Fatigue one match adds to each player who played it (both the week tick and the managed club's match). */
export function matchFatigueCost(format: string | undefined, stage?: string | null): number {
    const f = (format || "BO1").toUpperCase()
    if (f === "BO5") return MATCH_FATIGUE_TUNING.BO5
    if (f === "BO3") return MATCH_FATIGUE_TUNING.BO3
    return stage === "League Match" ? MATCH_FATIGUE_TUNING.LEAGUE_BO1 : MATCH_FATIGUE_TUNING.BO1
}

/**
 * Manager progression (2026-11-28, "make the game feel progressive").
 *
 * Every number the progression update introduces lives here so the owner can
 * review them in one place. The level curve replaces the old steps (500,
 * 1,200, 2,000, 3,500, 5,000, 7,500, 10,000, 15,000, 20,000, then +5,000),
 * which put level 5 about 70 wins away. The sources below make the big
 * moments move the bar as well as matches.
 */
export const PROGRESSION_TUNING = {
    /**
     * XP that the step to level 2, 3, … 10 costs (index 0 = level 1 → 2).
     * The first four steps are quick (level 5 in the first split or two); the
     * steps past level 5 are long, because a real season has 80 to 150
     * official matches (measured in full-season runs: about 9,000 XP in a low
     * club's first season, about 18,000 at a top club). Level 10 lands around
     * season 3 for a low club and early in season 2 for a top club.
     */
    LEVEL_STEP_XP: [300, 500, 700, 900, 2_000, 3_000, 4_000, 5_000, 6_000] as const,
    /** Past level 10 each step costs this much more than the one before. */
    LEVEL_STEP_GROWTH_AFTER_10: 600,
    /** A match the managed club plays: win / loss (analyst talents still add up to +50%). */
    WIN_XP: 100,
    LOSS_XP: 25,
    /** Share of match XP a scrim gives, so friendlies cannot carry the climb. */
    SCRIM_XP_FACTOR: 0.25,
    /** Winning an event, by its tier. */
    TITLE_XP: { C: 200, B: 400, A: 700, S: 1_200 } as const,
    /** Going up a division at the end of a split. */
    PROMOTION_XP: 300,
    /** Finishing a split first in the division. */
    DIVISION_TITLE_XP: 400,
    /** Board review at season end: objectives met / exceeded. */
    OBJECTIVE_MET_XP: 200,
    OBJECTIVE_EXCEEDED_XP: 400,
    /** Reaching a level (bronze, silver, gold) of a legacy goal. */
    LEGACY_LEVEL_XP: 200,
    /** Finishing a club goal / the whole chapter. */
    CLUB_GOAL_XP: 50,
    CLUB_CHAPTER_XP: 150,
} as const

/**
 * FIRST_HOURS_NEWS (first-hours content, builder "news"): when an own result
 * gets a story angle (engine/content/own-result-news.ts) and what the weekly
 * division round-up names (engine/content/division-roundup.ts). Text only:
 * none of these numbers changes a match, money or a player.
 */
export const FIRST_HOURS_NEWS = {
    /** Rounds a won map was trailed by at some point to be told as a comeback ("from 4–9 down"). */
    COMEBACK_DEFICIT: 5,
    /** Round margin on a single map at or under which a result is told as close. */
    CLOSE_MARGIN: 3,
    /** Round margin on a single map from which a result is told as one-sided (as DOMINANT_ROUND_MARGIN). */
    HEAVY_MARGIN: 7,
    /** Results in a row (official matches) from which a run is named. */
    STREAK_MIN: 3,
    /** Match rating from which the MVP (or, after a loss, the best player) is named in the body. */
    NAMED_PLAYER_RATING: 1.1,
    /** Match rating from which a win is told as the MVP's match. */
    CARRY_RATING: 1.35,
    /** Season maps from which the round-up names a player by his season rating instead of his OVR. */
    ROUNDUP_STAR_MIN_MAPS: 3,
} as const

/**
 * First hours (2026-11-29), builder "earlier": existing content reaches a new,
 * small club inside the first 14 weeks (engine/content/early-content.ts).
 * Every roll here is a hash of the save id and the week, never a draw from
 * the week tick's RNG.
 */
export const FIRST_HOURS_EARLIER = {
    /** Media interviews and equipment deals open above this club reputation (were hard gates at 50 and 40). */
    SMALL_CLUB_MIN_REP: 25,
    /**
     * Interview: the weekly chance rises in a straight line from 0 at
     * SMALL_CLUB_MIN_REP to INTERVIEW_CHANCE at INTERVIEW_FULL_REP; above it
     * the old seeded roll runs at INTERVIEW_CHANCE, unchanged. Rep 39: 4.5%.
     */
    INTERVIEW_FULL_REP: 50,
    INTERVIEW_CHANCE: 0.08,
    /** Equipment deal: the same from 0 up to EQUIPMENT_CHANCE at EQUIPMENT_FULL_REP (rep 39: 2.8%). */
    EQUIPMENT_FULL_REP: 40,
    EQUIPMENT_CHANCE: 0.03,
    /** A small show's interview: reputation and followers for the club, an evening of prep (fatigue) for the squad. */
    SMALL_INTERVIEW_REPUTATION: 2,
    SMALL_INTERVIEW_FANS: 300,
    SMALL_INTERVIEW_FATIGUE: 3,
    /** A small brand's deal: cost and squad morale; the counter-offer pays less for less. */
    SMALL_GEAR_COST: 1_500,
    SMALL_GEAR_MORALE: 5,
    SMALL_GEAR_COUNTER_COST: 750,
    SMALL_GEAR_COUNTER_MORALE: 2,
    SMALL_GEAR_DISCOUNT_MIN: 15,
    SMALL_GEAR_DISCOUNT_MAX: 34,
    /** New career: the best Ambitious/Mercenary top-5 player's opening deal ends this many weeks from the start. */
    OPENING_SHORT_DEAL_MIN_WEEKS: 20,
    OPENING_SHORT_DEAL_MAX_WEEKS: 30,
    /** No legend mentorship yet: one comes in a seeded week between these (first season). */
    LEGEND_PITY_FIRST_WEEK: 6,
    LEGEND_PITY_LAST_WEEK: 12,
} as const

/**
 * First hours: the career rival and press conferences for small clubs
 * (engine/content/career-rival.ts, engine/storylines/press.ts). Part of the
 * first-hours content (FIRST_HOURS_TUNING); its own block so merges stay simple.
 */
export const FIRST_HOURS_RIVAL = {
    /** Weeks into a manager's spell (tenure) during which press conferences may come closer together. */
    PRESS_EARLY_WEEKS: 16,
    /** Weeks between press conferences in that stretch (STORY_TUNING.PRESS_MIN_WEEKS_BETWEEN after it). The career rival's derby and the debut never wait. */
    PRESS_EARLY_MIN_WEEKS_BETWEEN: 2,
    /** Division top clash: both clubs in this top of the division table... */
    TOP_CLASH_TABLE_TOP: 3,
    /** ...and the managed club has played at least this many league matches this split. */
    TOP_CLASH_MIN_PLAYED: 4,
    /** Debut press, "the board's target" answer: promise it (board up, squad feels the pressure)... */
    TARGET_PROMISE_BOARD: 2,
    TARGET_PROMISE_MORALE: -1,
    /** ...or ask for time (board down, squad relaxed). */
    TARGET_PATIENCE_BOARD: -1,
    TARGET_PATIENCE_MORALE: 1,
    /** A press conference skips the questions (other than the match) asked in the club's last this many conferences (SMOKE-05). */
    PRESS_REPEAT_CONFERENCES: 2,
} as const

/**
 * First hours (2026-11-29), builder "beats": moments in the long stretch of
 * split 1 (PROPOSAL item 6). Every number the three beats use lives here.
 */
export const FIRST_HOURS_BEATS = {
    HALFWAY: {
        /**
         * The halfway moment opens once the division's first half of rounds
         * (ceil(rounds / 2): round 9 of 18) is played, at most this many weeks
         * after the last of those rounds' scheduled week. A club that joins
         * a division later in the split (new job) gets none for it.
         */
        MAX_WEEKS_LATE: 2,
        /** Best player of the half: at least this share of the club's league matches played. */
        BEST_PLAYER_MIN_SHARE: 0.5,
        /** Board line: "ahead" when at least this many places better than the target. */
        BOARD_AHEAD_PLACES: 2,
        /** Board line: "behind" up to this many places worse than the target, "worried" beyond. */
        BOARD_BEHIND_PLACES: 2,
    },
    BYE_WEEK: {
        /** Weeks between two offers, so a run of empty weeks (off-season) asks once. */
        COOLDOWN_WEEKS: 3,
        /** Short bootcamp: cost, form and chemistry up, some fatigue. */
        BOOTCAMP_COST: 3_000,
        BOOTCAMP_FORM: 4,
        BOOTCAMP_CHEMISTRY: 3,
        BOOTCAMP_FATIGUE: 4,
        /** Exhibition show match for fans: money and followers, tired legs and a looser squad. */
        EXHIBITION_MONEY: 1_500,
        EXHIBITION_FANS_SHARE: 0.02,
        EXHIBITION_FATIGUE: 5,
        EXHIBITION_CHEMISTRY: -1,
        /** Media day: followers and reputation (what sponsors look at), a morale cost. */
        MEDIA_FANS_SHARE: 0.04,
        MEDIA_REPUTATION: 2,
        MEDIA_MORALE: -2,
        /** Follower gains are a share of the club's followers, within these bounds. */
        FANS_MIN: 300,
        FANS_MAX: 5_000,
        /** Answer-level cap on form for every choice (life events and bye-week beats), like fatigue (±10) in engine/event-choice.ts. */
        FORM_CAP: 10,
    },
    MAP_BREAK: {
        /** The between-maps card of a live series stays this long (half time keeps BREAK_CARD_MS, 3.2 s). */
        CARD_MS: 5_000,
        /** Coach line: a map won after trailing by at least this many rounds is a comeback. */
        COMEBACK_DEFICIT: 5,
        /** Won or lost by at least this many rounds: one-sided. */
        ONE_SIDED_MARGIN: 8,
        /** Won or lost by at most this many rounds (in regulation): close. */
        CLOSE_MARGIN: 3,
        /** Rounds in regulation (MR12); a map past it went to overtime. */
        REGULATION_ROUNDS: 24,
    },
} as const

/**
 * First two hours (2026-11-29), builder "personal": player life events, the
 * week agenda and the cooldowns of repeated prompts (engine/content/player-life.ts,
 * engine/decision-deadlines.ts). Merged into FIRST_HOURS_TUNING by the lead.
 */
export const FIRST_HOURS_PERSONAL = {
    /** Weeks to answer a life event (the request's week plus this). */
    LIFE_WINDOW_WEEKS: 1,
    /** First season week the agenda may fill (week 1 is the career's opening week). */
    AGENDA_FROM_WEEK: 2,
    /** Seasons after the first: chance (hashed, no tick RNG) that a week with no decision gets a life event. */
    LATER_SEASON_CHANCE: 0.25,
    /** A player who had a life event this many weeks ago or less is passed over while another player qualifies. */
    PLAYER_GAP_WEEKS: 4,
    /** A template the squad had this many weeks ago or less goes last while another fits (no "wants to watch a LAN" three weeks running). */
    TEMPLATE_GAP_WEEKS: 8,
    /** Exams template: players this age or younger. */
    EXAMS_MAX_AGE: 20,
    /** Win-streak prompt: weeks the club stays quiet after one was settled (was 0). */
    WIN_STREAK_COOLDOWN_WEEKS: 8,
    /** Fan meetup: weeks quiet after one was settled (was 4). */
    FAN_MEET_COOLDOWN_WEEKS: 8,
    /** Fan meetup title and message variants (rnd.fan.t0.. / rnd.fan.m0..). */
    FAN_MEET_VARIANTS: 4,
} as const

/**
 * First two hours of a new career (2026-11-29, "more content in the first two
 * hours"). Every rate, week window, cooldown and effect the first-hours
 * builders add lives in this block or in a `FIRST_HOURS_<NAME>` sub-object
 * appended after it, so the owner can review them in one place.
 *
 * FIRST_MONTH: the hand-written first-month story of the managed club
 * (engine/content/first-month.ts). Weeks are career weeks (week 1 = the
 * career's first week). Effects are what the answer applies, and the inbox
 * shows them under each answer.
 */
export const FIRST_HOURS_TUNING = {
    FIRST_MONTH: {
        /**
         * Nominal career week of each beat. Week 1 has none: the welcome mail
         * and the guide own it, and the first week tick opens week 2. The
         * streamer, fan club and scrim partner take weeks 6, 7 and 9 in a
         * per-career order (a hash of the save id, no RNG draw).
         */
        WEEK: { sponsors: 2, agent: 3, board1: 4, chance: 5, streamer: 6, fanClub: 7, board2: 8, scrimPartner: 9 },
        /** A beat waits for a quiet week (none in its last week of waiting, then it shares the week); later than this many weeks after its nominal week it is dropped. */
        MAX_DRIFT_WEEKS: 3,
        /** Weeks to answer after the week a beat arrives (deadline = arrival week + this). */
        DECISION_WINDOW: 1,
        /** Nothing new (beat or follow-up) starts after this career week. */
        LAST_WEEK: 16,
        /** A follow-up waiting on a match or on form lapses this many weeks after its beat. */
        FOLLOW_UP_MAX_WEEKS: 6,
        /** Form bands for the "asks for a chance" follow-up (average map rating over FORM_MAPS maps). */
        FORM_MAPS: 3,
        GOOD_FORM: 1.05,
        POOR_FORM: 0.9,
        AGENT: {
            REASSURE: { morale: 4, loyalty: 4 },
            RAISE_LATER: { morale: 4, loyalty: 6 },
            LISTEN: { morale: 6, loyalty: -6 },
            /** Reassured: weeks until he reads the table, and what it does. */
            REASSURE_FOLLOW_UP_WEEKS: 4,
            SETTLED_LOYALTY: 3,
            UNSETTLED_MORALE: -4,
            /** Let him listen: weeks until the bigger club decides; he stays, a little hurt. */
            LISTEN_FOLLOW_UP_WEEKS: 3,
            LISTEN_BACK: { morale: -6, loyalty: 4 },
            /** Promised a raise: weeks until the agent asks for it (week 9 from the week-3 call, clear of the week-8 board check-in), its size and the weeks added. */
            RAISE_FOLLOW_UP_WEEKS: 6,
            RAISE_SHARE: 0.2,
            RAISE_WEEKS: 26,
            /** Refusing the promised raise. */
            BROKEN: { morale: -8, loyalty: -10 },
        },
        SPONSORS: {
            /** Weeks after signing until the brand's first report, and the fans it brings. */
            FOLLOW_UP_WEEKS: 3,
            REPORT_FANS: 600,
        },
        CHANCE: {
            START_MORALE: 8,
            /** The starter who makes way. */
            DROPPED_MORALE: -4,
            EXPLAIN: { morale: -3, loyalty: 2 },
            BACK: { morale: 6, loyalty: 3 },
            EARN: { morale: -2, fatigue: 4 },
            REPLACE: { morale: -8, loyalty: -8 },
            FOLLOW_UP_WEEKS: 3,
            /** Follow-up effects: backed (started, promised, backed) and pushed (explained, told to earn it). */
            BACKED_GOOD: { morale: 3, loyalty: 4 },
            BACKED_POOR: { morale: -3 },
            PUSHED_GOOD: { morale: 5 },
            PUSHED_POOR: { morale: -4 },
            DOUBTED_GOOD: { morale: 2 },
            DOUBTED_POOR: { loyalty: -2 },
        },
        BOARD: {
            PROMISE_BOARD: 3,
            PATIENCE_BOARD: -2,
            /** Money the chair can find, and what asking costs (more the second time). */
            BUDGET_AMOUNT: 10_000,
            BUDGET_BOARD: -5,
            BUDGET_AGAIN_BOARD: -7,
            /** A promise of results is checked this many weeks later against the league objective. */
            PROMISE_CHECK_WEEKS: 4,
            PROMISE_KEPT_BOARD: 4,
            PROMISE_BROKEN_BOARD: -6,
        },
        STREAMER: {
            STREAM: { money: 3_000, fans: 1_500, chemistry: -2 },
            WARMUPS: { money: 1_000, fans: 400 },
            DECLINE: { morale: 2 },
            /** After the next official match: a loss with the stream on, a win with it on. */
            LEAK_MORALE: -3,
            CLIP_FANS: 800,
            WARMUP_CLIP_FANS: 300,
        },
        FAN_CLUB: {
            MEET: { money: -1_000, fans: 800, morale: 3 },
            MERCH: { money: -500, fans: 400 },
            IGNORE: { morale: 1 },
            /** After the next home league match. */
            MET_WIN: { fans: 1_000, morale: 2 },
            MERCH_WIN: { fans: 500 },
            IGNORED_WIN: { fans: 200 },
            MET_LOSS: { morale: 2 },
            IGNORED_LOSS: { fans: -300 },
        },
        SCRIM_PARTNER: {
            ACCEPT: { chemistry: 3, fatigue: 3 },
            TERMS: { chemistry: 1 },
            FOLLOW_UP_WEEKS: 3,
            /** Accepted, then lost the last official match: they read your setups. */
            READ_SETUPS: { morale: -3, chemistry: -2 },
            PAID_OFF_CHEMISTRY: 2,
            TERMS_PAID_OFF_CHEMISTRY: 1,
            /** The partner: a club of the region ranked near (own rank / this), at least this many places better. */
            RANK_DIVISOR: 3,
            MIN_RANK_GAP: 10,
        },
    },
} as const

/**
 * First hours (2026-11-29), fixer "schedule": the weekly budget of light
 * prompts (engine/content/light-budget.ts) and the spacing of the repeated
 * ones, after the merge filled every week and the life events never showed.
 */
export const FIRST_HOURS_SCHEDULE = {
    /** First season: a life event asks for the light slot at most once in this many weeks (the first-month beats of weeks 2-9 go first; weeks 2-16 get about 4-6). */
    LIFE_MIN_GAP_WEEKS: 2,
    /** Bye-week offer: weeks between two offers in the first season (later seasons keep FIRST_HOURS_BEATS.BYE_WEEK.COOLDOWN_WEEKS). */
    BYE_SEASON1_COOLDOWN_WEEKS: 6,
    /** Bye-week offer: title and message variants (bye.t / bye.m, bye.t1 / bye.m1, ...), turned through in order. */
    BYE_VARIANTS: 3,
    /** No fan meetup this many weeks before or after the first-month fan-club beat (its week, or its nominal week while it waits). */
    FAN_CLUB_GAP_WEEKS: 4,
    /** No natural legend mentorship roll pays out this many weeks after any mentorship (the roll is still drawn). */
    LEGEND_MENTOR_COOLDOWN_WEEKS: 12,
} as const
