import React, { useMemo, useState } from 'react'
import {
    Lock,
    Unlock,
    Check,
    // Talent-node icons. The set must cover every `icon:` value used in
    // engine/talent-trees.ts. The TALENT_ICON_MAP below dispatches at
    // render time; new icons need to be added here AND to the map. This
    // replaces the previous `import * as LucideIcons from 'lucide-react'`
    // namespace import, which is incompatible with the lucide-react
    // modularizeImports rule (which refuses namespace imports because
    // they pull the entire icon library into the bundle).
    Anchor,
    BookOpen,
    Brain,
    Crosshair,
    Crown,
    Diamond,
    Dumbbell,
    Ear,
    Eye,
    FileSpreadsheet,
    Flame,
    Flower2,
    Globe,
    GraduationCap,
    Heart,
    MessageSquare,
    SearchCheck,
    ShieldAlert,
    Star,
    Target,
    Users2,
    Video,
    Zap,
    type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { t, tn } from '@/lib/i18n'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { TalentNode } from '@/engine/talent-trees'
import { toast } from '@/lib/toast'
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
    AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

/**
 * Talent-node icon dispatch. Mirrors the talent definitions in
 * engine/talent-trees.ts — keep both in sync. Unknown icon names fall
 * back to Star (the original namespace-lookup default).
 */
const TALENT_ICON_MAP: Record<string, LucideIcon> = {
    Anchor,
    BookOpen,
    Brain,
    Crosshair,
    Crown,
    Diamond,
    Dumbbell,
    Ear,
    Eye,
    FileSpreadsheet,
    Flame,
    Flower2,
    Globe,
    GraduationCap,
    Heart,
    MessageSquare,
    SearchCheck,
    ShieldAlert,
    Star,
    Target,
    Unlock,
    Users2,
    Video,
    Zap,
}

interface TalentTreeProps {
    nodes: TalentNode[]
    unlockedIds: string[]
    availablePoints: number
    onUnlock: (talentId: string) => void
    readonly?: boolean
    /** Horizontal distance between grid columns; narrower for side panels. */
    spacingX?: number
}

/** Translated talent name/description; talents without a key keep the engine text. */
function talentName(node: TalentNode): string {
    const key = `talent.${node.id}`
    const v = t(key)
    return v === key ? node.name : v
}
function talentDescription(node: TalentNode): string {
    const key = `talent.${node.id}.desc`
    const v = t(key)
    return v === key ? node.description : v
}

const DEFAULT_SPACING_X = 112
const SPACING_Y = 124
const NODE = 52
/** Room under a node for its name (mt-3 + two lines); edges start below it (SQUAD-18). */
const LABEL_SPACE = 44

/**
 * TalentTree — talent nodes on a quiet grid. Owned nodes read solid, nodes you
 * can buy now get a gold outline (the one call to action), the rest stay dim.
 */
export function TalentTree({ nodes, unlockedIds = [], availablePoints, onUnlock, readonly = false, spacingX: SPACING_X = DEFAULT_SPACING_X }: TalentTreeProps) {
    const bounds = useMemo(() => {
        let maxX = 0, maxY = 0
        nodes.forEach(n => {
            if (n.position.x > maxX) maxX = n.position.x
            if (n.position.y > maxY) maxY = n.position.y
        })
        return { width: maxX * SPACING_X + NODE + 56, height: maxY * SPACING_Y + NODE + 40 }
    }, [nodes, SPACING_X])

    const center = (n: TalentNode) => ({ x: n.position.x * SPACING_X + 28 + NODE / 2, y: n.position.y * SPACING_Y + NODE / 2 })
    // SQUAD-60: points are scarce and an unlock is permanent, so a click asks first
    // (saying what the talent does, which touch users never see in the tooltip) and a toast confirms it.
    const [confirming, setConfirming] = useState<TalentNode | null>(null)
    const confirmUnlock = () => {
        if (!confirming) return
        onUnlock(confirming.id)
        toast.success(t('talent.unlocked', { name: talentName(confirming) }), { description: talentDescription(confirming) })
        setConfirming(null)
    }

    return (
        <div className="flex w-full justify-center overflow-x-auto px-4 py-5">
            <div className="relative shrink-0" style={{ width: bounds.width, height: bounds.height }}>
                <svg className="pointer-events-none absolute inset-0 overflow-visible" width={bounds.width} height={bounds.height} aria-hidden="true">
                    {nodes.flatMap(node => node.requirements.map(reqId => {
                        const parent = nodes.find(n => n.id === reqId)
                        if (!parent) return null
                        const a = center(parent), b = center(node)
                        const y1 = a.y + NODE / 2 + LABEL_SPACE, y2 = b.y - NODE / 2
                        const owned = unlockedIds.includes(node.id)
                        const open = unlockedIds.includes(parent.id)
                        return (
                            <path
                                key={`${parent.id}-${node.id}`}
                                d={`M ${a.x} ${y1} C ${a.x} ${(y1 + y2) / 2}, ${b.x} ${(y1 + y2) / 2}, ${b.x} ${y2}`}
                                fill="none"
                                strokeWidth={owned ? 1.5 : 1}
                                strokeDasharray={!owned && open ? "4 4" : undefined}
                                className={owned ? "stroke-ink-2" : open ? "stroke-line-strong" : "stroke-line"}
                            />
                        )
                    }))}
                </svg>

                {nodes.map(node => {
                    const isUnlocked = unlockedIds.includes(node.id)
                    const requirementsMet = node.requirements.every(req => unlockedIds.includes(req))
                    const canUnlock = !isUnlocked && requirementsMet && availablePoints >= node.cost && !readonly
                    const Icon = TALENT_ICON_MAP[node.icon] ?? Star
                    const status = isUnlocked ? t("talent.owned")
                        : !requirementsMet ? t("talent.needsAbove")
                            : availablePoints < node.cost ? tn("talent.needsPoints", node.cost)
                                : readonly ? t("talent.available") : t("talent.click")
                    const name = talentName(node)
                    const description = talentDescription(node)

                    return (
                        <div
                            key={node.id}
                            className="absolute flex flex-col items-center"
                            style={{ left: node.position.x * SPACING_X, top: node.position.y * SPACING_Y, width: NODE + 56 }}
                        >
                            <TooltipProvider>
                                <Tooltip delayDuration={100}>
                                    <TooltipTrigger asChild>
                                        <button
                                            type="button"
                                            onClick={() => canUnlock && setConfirming(node)}
                                            aria-disabled={!canUnlock}
                                            aria-label={`${name}: ${description} ${status}.`}
                                            className={cn(
                                                "relative flex items-center justify-center rounded-md border transition-colors duration-150",
                                                isUnlocked
                                                    ? "border-line-strong bg-hover text-ink-1"
                                                    : canUnlock
                                                        ? "cursor-pointer border-gold bg-raised text-ink-1 hover:bg-hover"
                                                        : "cursor-default border-line bg-shell text-ink-3",
                                            )}
                                            style={{ width: NODE, height: NODE }}
                                        >
                                            <Icon size={20} />
                                            {isUnlocked ? (
                                                <span className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-positive text-ink">
                                                    <Check size={10} strokeWidth={3} />
                                                </span>
                                            ) : (
                                                <span className={cn(
                                                    "absolute -bottom-2 rounded-sm border px-1 text-[11px] font-semibold leading-4 tabular-nums",
                                                    canUnlock ? "border-gold bg-panel text-gold" : "border-line bg-panel text-ink-3",
                                                )}>
                                                    {node.cost}
                                                </span>
                                            )}
                                        </button>
                                    </TooltipTrigger>
                                    <TooltipContent className="max-w-[220px] p-3" sideOffset={6}>
                                        <p className="text-sm font-semibold text-ink-1">{name}</p>
                                        <p className="mt-1 text-xs leading-relaxed text-ink-2">{description}</p>
                                        <p className={cn("mt-2 flex items-center gap-1 text-xs font-semibold", isUnlocked ? "text-positive" : canUnlock ? "text-gold" : "text-ink-3")}>
                                            {isUnlocked ? <Check size={11} /> : canUnlock ? <Unlock size={11} /> : <Lock size={11} />} {status}
                                        </p>
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                            {/* SQUAD-77 (audit 28): the name opens the same confirm as the icon (the button stays the keyboard target). */}
                            <span
                                onClick={() => canUnlock && setConfirming(node)}
                                className={cn("mt-3 text-center text-xs leading-tight", isUnlocked ? "font-semibold text-ink-1" : "text-ink-3", canUnlock && "cursor-pointer hover:text-ink-1")}
                            >
                                {name}
                            </span>
                        </div>
                    )
                })}
            </div>
            <AlertDialog open={!!confirming} onOpenChange={open => { if (!open) setConfirming(null) }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{confirming ? t('talent.confirmTitle', { name: talentName(confirming) }) : ''}</AlertDialogTitle>
                        <AlertDialogDescription>{confirming ? talentDescription(confirming) : ''}</AlertDialogDescription>
                    </AlertDialogHeader>
                    {confirming && <p className="text-sm text-ink-3">{tn('talent.confirmCost', confirming.cost)}</p>}
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                        <AlertDialogAction onClick={confirmUnlock}>{t('common.confirm')}</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    )
}
