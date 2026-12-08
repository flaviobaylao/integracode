import * as React from "react"

import { cn } from "@/lib/utils"
import { VoiceFieldMic } from "@/components/VoiceDictateButton"

// `voice`: mostra o microfone no canto do campo (gravar áudio → texto acrescentado ao campo).
// Ligado em todos os campos de observação do sistema.
type TextareaProps = React.ComponentProps<"textarea"> & { voice?: boolean }

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, voice, ...props }, ref) => {
    const el = (
      <textarea
        className={cn(
          "flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
          voice && "pr-10",
          className
        )}
        ref={ref}
        {...props}
      />
    )
    if (!voice) return el
    return (
      <div className={cn("relative w-full", /\bflex-1\b/.test(String(className || "")) && "flex-1 min-w-0")} data-voice-wrap>
        {el}
        <VoiceFieldMic />
      </div>
    )
  }
)
Textarea.displayName = "Textarea"

export { Textarea }
