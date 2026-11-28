/**
 * Social timeline (lib/social-generator.ts, components/inbox/SocialTimeline.tsx).
 * Post pools are numbered from 0; the generator picks a line by number, so a
 * translation keeps the same count of lines per pool. Names, @handles and
 * #hashtags are filled in and stay as they are.
 */
export const SOCIAL = {
    // Posts: the managed club's official account
    "soc.official.winMvp": "VICTORY! {{score}} over {{opp}}. MVP: {{mvp}} 🌟 Proud of the team. {{hashtag}}",
    "soc.official.win": "VICTORY! {{score}} over {{opp}}. Proud of the team. {{hashtag}}",
    "soc.official.loss": "Tough {{score}} loss to {{opp}}. We'll review and come back stronger. GGs.",
    "soc.theOpponents": "the opponents",
    "soc.theirCarry": "their carry",

    // Posts: fan accounts
    "soc.fanWin.0": "Unreal performance by {{team}}! {{mvp}} looked untouchable today. {{hashtag}}",
    "soc.fanWin.1": "How did {{mvp}} even hit that? {{team}} on absolute fire right now 🔥",
    "soc.fanWin.2": "Called it weeks ago: {{team}} is for real. Book them for the playoffs.",
    "soc.fanWin.3": "{{team}} winning and the timeline is eating well tonight. {{hashtag}}",
    "soc.fanLoss.0": "Another loss for {{team}}. Something has to change in this roster. 📉",
    "soc.fanLoss.1": "{{team}} had the lead and threw it. I can't keep doing this. #Pain",
    "soc.fanLoss.2": "Rough one for {{team}} fans. {{mvp}} fought hard but no support today.",
    "soc.fanLoss.3": "I've seen open-qualifier teams close out maps better than {{team}} did today.",
    "soc.fanGeneral.0": "Anyone else think {{player}} is the most underrated {{role}} in the scene right now?",
    "soc.fanGeneral.1": "{{player}} stream later today? The grind never stops for the {{team}} {{role}}.",
    "soc.fanGeneral.2": "Unpopular opinion: {{team}} has the best young core in the region.",
    "soc.fanGeneral.3": "If {{player}} keeps this form up, a top-10 ranking is inevitable.",
    "soc.role.awper": "AWPer",
    "soc.role.igl": "IGL",
    "soc.role.entry": "entry fragger",
    "soc.role.support": "support",
    "soc.role.rifler": "rifler",

    // Posts: casters and the analyst desk
    "soc.preview.0": "Week {{week}} preview: {{home}} vs {{away}} is the one to watch. Styles make fights. 📺",
    "soc.preview.1": "{{home}} vs {{away}} this week. I've got it going the distance. Don't miss it.",
    "soc.rankings.0": "Power rankings update: {{top1}} holds #1, with {{top2}} and {{top3}} circling. The gap is closing.",
    "soc.rankings.1": "Current world top 3: {{top1}}, {{top2}}, {{top3}}. The {{top1}} era continues, for now.",

    // Posts: the coach, players and rival clubs
    "soc.coachWin.0": "Proud of the group today. Preparation showed. On to the next one. 🛠️",
    "soc.coachWin.1": "Good win, but we stay humble. Plenty to clean up from the VOD.",
    "soc.coachLoss.0": "Not our day. We'll own it, review it, and come back sharper.",
    "soc.coachLoss.1": "Tough result. The fix is in the details. Back to the server tomorrow.",
    "soc.playerWin.0": "WE MOVE 🔥 GGs {{opp}}, good fight. {{hashtag}}",
    "soc.playerWin.1": "That's why we grind. Thank you for the support, more to come. 💪",
    "soc.playerLoss.0": "Not the result we wanted. We go again. ❤️",
    "soc.playerLoss.1": "GGs {{opp}}. Learning experience. We'll be back.",
    "soc.rivalWin.0": "Victory! {{score}} over {{opp}}. The work continues. 🏆",
    "soc.rivalWin.1": "+1 in the books. {{score}} vs {{opp}}. Proud of the squad.",

    // Posts: transfer talk
    "soc.rumor.listed": "Sources: {{club}} are open to offers for {{player}}. Several orgs monitoring the situation. 👀",
    "soc.rumor.free": "Free agent watch: {{player}} is available and training daily. Smart pickup for a contender?",

    // Replies under a post (top replies when a post is opened)
    "soc.reply.win.0": "never doubted them for a second",
    "soc.reply.win.1": "that last round had me screaming",
    "soc.reply.win.2": "GGs, deserved",
    "soc.reply.win.3": "this roster is built different 🔥",
    "soc.reply.win.4": "clip of the year already",
    "soc.reply.win.5": "playoffs here we come",
    "soc.reply.loss.0": "bench the IGL, simple as",
    "soc.reply.loss.1": "we were up and threw it again 😭",
    "soc.reply.loss.2": "heads up, long season",
    "soc.reply.loss.3": "the mid-round calls were a mess",
    "soc.reply.loss.4": "still with you. bounce back next week",
    "soc.reply.loss.5": "who approved that buy in round 16",
    "soc.reply.neutral.0": "this is the take",
    "soc.reply.neutral.1": "hard disagree but respect",
    "soc.reply.neutral.2": "source: trust me bro",
    "soc.reply.neutral.3": "need this to happen",
    "soc.reply.neutral.4": "bookmarking this for later",
    "soc.reply.neutral.5": "let them cook",

    // Timeline screen
    "soc.timeline": "Social timeline",
    "soc.verified": "Verified account",
    "soc.time.now": "now",
    "soc.time.m": "{{n}}m",
    "soc.time.h": "{{n}}h",
    "soc.time.d": "{{n}}d",
    "soc.reposts": "Reposts",
    "soc.views": "Views",
    "soc.like": "Like",
    "soc.liked": "Liked",
    "soc.showReplies": "Show replies",
    "soc.hideReplies": "Hide replies",
    "soc.topReplies": "Top replies",
    "soc.repliesMore.one": "{{count}} more reply",
    "soc.repliesMore.other": "{{count}} more replies",
    "soc.count.k": "{{n}}K",
    "soc.followers": "Followers",
    "soc.followersSince": "{{n}} since last week",
    "soc.yourClub": "Your club",
    "soc.squadReach": "Squad following",
    "soc.trending": "Trending",
    "soc.trendingPosts": "{{n}} posts",
    "soc.compose.placeholder": "Post as {{club}}",
    "soc.compose.post": "Post",
    "soc.compose.left": "{{n}} characters left",
} as const
