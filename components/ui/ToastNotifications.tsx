"use client"

import { motion, AnimatePresence } from "framer-motion"
import { useGameStore } from "@/store/game-store"
import { X, TrendingUp, Star, Award, Zap, AlertTriangle } from "lucide-react"
import { memo, useEffect, useCallback } from "react"
import { liquidSpring, quickEase } from "@/lib/motion"
import { useMomentOnScreenNow } from "@/components/moments/moment-state"
import { useToastsHeld } from "@/components/ui/toast-hold"
import { storedText } from "@/lib/stored-text"
import { t } from "@/lib/i18n"

export interface ToastData {
    id: string
    message: string
    type: "level_up" | "xp_gain" | "achievement" | "info" | "warning" | "error"
    icon?: React.ReactNode
    duration?: number
}

// Toast sounds play once from the store's addToast (lib/audio-feedback toastSoundFor),
// never from this component, so a toast is one sound.

function getToastIcon(toast: ToastData) {
    if (toast.icon) return toast.icon
    switch (toast.type) {
        case "level_up": return <TrendingUp size={18} className="text-positive" />
        case "xp_gain": return <Star size={18} className="text-gold" />
        case "achievement": return <Award size={18} className="text-gold" />
        case "warning": return <AlertTriangle size={18} className="text-negative" />
        default: return <Zap size={18} className="text-gold" />
    }
}

function getToastStyle(toast: ToastData) {
    switch (toast.type) {
        case "level_up": return "border-positive/30"
        case "xp_gain": return "border-gold/30"
        case "achievement": return "border-gold/40"
        case "warning": return "border-negative/40"
        default: return "border-gold/25"
    }
}

export function ToastNotifications() {
    const toasts = useGameStore(state => state.toasts) || []
    const removeToast = useGameStore(state => state.removeToast)
    // A full-screen moment holds the toasts (they would cover its actions), and
    // so does the weekly report (toasts of the week tick would expire behind
    // it, SMOKEA-03); they show, with their full time, once it closes.
    const momentOnScreen = useMomentOnScreenNow()
    const held = useToastsHeld() || momentOnScreen

    return (
        <div aria-live="polite" role="status" className="fixed top-16 right-6 z-toast flex flex-col gap-2 pointer-events-none">
            <AnimatePresence>
                {!held && toasts.map(toast => (
                    <ToastItem
                        key={toast.id}
                        toast={toast}
                        removeToast={removeToast}
                    />
                ))}
            </AnimatePresence>
        </div>
    )
}

const ToastItem = memo(function ToastItem({
    toast,
    removeToast,
}: {
    toast: ToastData,
    removeToast: (id: string) => void,
}) {
    const onRemove = useCallback(() => removeToast(toast.id), [removeToast, toast.id])

    // Use toast.id (not the toast object reference) so the auto-dismiss timer
    // does NOT reset every time the parent re-renders. Previously the inline
    // `() => removeToast(toast.id)` prop changed identity on each render,
    // re-triggering this effect and pushing the dismissal further out.
    useEffect(() => {
        const timer = setTimeout(() => removeToast(toast.id), toast.duration ?? 4000)
        return () => clearTimeout(timer)
    }, [toast.id, toast.duration, removeToast])

    return (
        <motion.div
            initial={{ opacity: 0, x: 28, scale: 0.98, filter: "blur(6px)" }}
            animate={{ opacity: 1, x: 0, scale: 1, filter: "blur(0px)" }}
            exit={{ opacity: 0, x: 18, scale: 0.98, filter: "blur(6px)" }}
            transition={toast.duration ? quickEase : liquidSpring}
            className={`pointer-events-auto bg-panel flex items-center gap-3 px-4 py-3 rounded-lg border ${getToastStyle(toast)}`}
        >
            <div className="w-8 h-8 rounded-lg bg-hover flex items-center justify-center shrink-0">
                {getToastIcon(toast)}
            </div>
            <p className="text-sm font-semibold text-ink-1">{storedText(toast.message)}</p>
            <button
                onClick={onRemove}
                aria-label={t("a11y.dismissToast")}
                className="p-1 rounded-lg hover:bg-hover active:bg-hover active:scale-90 transition-all text-ink-2 hover:text-ink-1"
            >
                <X size={14} />
            </button>
        </motion.div>
    )
})
