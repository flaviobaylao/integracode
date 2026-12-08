// =============================================================================
//  INTEGRA 2.0 — Ditado por voz CONFIÁVEL (áudio → texto)
//  Grava o microfone com MediaRecorder e transcreve no servidor (Whisper via
//  /api/change-requests/transcribe). Funciona em QUALQUER navegador com micro-
//  fone — inclusive iPhone/Safari, onde a Web Speech API (usada antes em vários
//  campos) simplesmente não existe e o "Gravar áudio" não gerava texto nenhum.
//  Uso do hook:
//    const voz = useVoiceToText({ onError, onEmpty });
//    voz.toggle((txt) => setCampo((p) => (p ? p.trim() + " " : "") + txt));
//  Uso do botão pronto:
//    <VoiceDictateButton onText={(txt) => setCampo((p) => (p ? p.trim() + " " : "") + txt)} />
// =============================================================================
import React, { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Mic, Square, Loader2 } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

export function useVoiceToText(opts?: { onError?: (msg: string) => void; onEmpty?: () => void }) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const mrRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const cbRef = useRef<(t: string) => void>(() => {});

  const start = async (onText: (t: string) => void) => {
    cbRef.current = onText;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      chunksRef.current = [];
      mr.ondataavailable = (e) => { if (e.data && e.data.size) chunksRef.current.push(e.data); };
      mr.onstop = async () => {
        try { stream.getTracks().forEach((tk) => tk.stop()); } catch {}
        const blob = new Blob(chunksRef.current, { type: mr.mimeType || "audio/webm" });
        const dataUrl: string = await new Promise((res) => {
          const rd = new FileReader();
          rd.onloadend = () => res(String(rd.result));
          rd.readAsDataURL(blob);
        });
        setTranscribing(true);
        try {
          const resp = await apiRequest("POST", "/api/change-requests/transcribe", { audio: dataUrl });
          const txt = resp && resp.text ? String(resp.text).trim() : "";
          if (txt) cbRef.current(txt);
          else opts?.onEmpty?.();
        } catch (e: any) {
          opts?.onError?.(e?.message || "Falha na transcrição.");
        } finally {
          setTranscribing(false);
        }
      };
      mr.start();
      mrRef.current = mr;
      setRecording(true);
    } catch (e: any) {
      opts?.onError?.(e?.message || "Não foi possível acessar o microfone.");
    }
  };

  const stop = () => { try { mrRef.current?.stop(); } catch {} setRecording(false); };
  const toggle = (onText: (t: string) => void) => { if (recording) stop(); else start(onText); };

  return { recording, transcribing, start, stop, toggle };
}

export function VoiceDictateButton({
  onText,
  label = "Gravar áudio",
  size = "sm",
  className,
  disabled,
  testId,
}: {
  onText: (t: string) => void;
  label?: string;
  size?: "sm" | "default" | "lg" | "icon";
  className?: string;
  disabled?: boolean;
  testId?: string;
}) {
  const { toast } = useToast();
  const voz = useVoiceToText({
    onError: (m) => toast({ title: "Falha na transcrição", description: m, variant: "destructive" }),
    onEmpty: () => toast({ title: "Nada transcrito", description: "Não consegui entender o áudio. Tente de novo." }),
  });
  return (
    <span className="inline-flex items-center gap-2">
      {!voz.recording ? (
        <Button
          type="button"
          size={size as any}
          variant="outline"
          className={`gap-1 ${className || ""}`}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); voz.start(onText); }}
          disabled={disabled || voz.transcribing}
          data-testid={testId}
        >
          {voz.transcribing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mic className="h-3.5 w-3.5" />}
          {voz.transcribing ? "transcrevendo…" : label}
        </Button>
      ) : (
        <Button
          type="button"
          size={size as any}
          variant="destructive"
          className="gap-1"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); voz.stop(); }}
        >
          <Square className="h-3.5 w-3.5" /> Parar
        </Button>
      )}
      {voz.recording && <span className="text-xs text-red-600 animate-pulse">gravando…</span>}
    </span>
  );
}

// =============================================================================
//  MICROFONE DENTRO DO CAMPO (dez/2026) — usado em TODOS os campos de observação.
//  Fica no canto inferior direito do campo; gravar → parar → o texto transcrito é
//  ACRESCENTADO ao que já estava escrito. Acha o campo pelo invólucro
//  [data-voice-wrap] e escreve pelo setter nativo + evento 'input', então funciona
//  com estado controlado do React, react-hook-form e campos sem ref.
//  Uso: <Textarea voice ... />  ou  <VoiceWrap><textarea ... /></VoiceWrap>
// =============================================================================
export function VoiceFieldMic({ className }: { className?: string }) {
  const { toast } = useToast();
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const voz = useVoiceToText({
    onError: (m) => toast({ title: "Falha na transcrição", description: m, variant: "destructive" }),
    onEmpty: () => toast({ title: "Nada transcrito", description: "Não consegui entender o áudio. Tente de novo." }),
  });
  const alvo = (): HTMLTextAreaElement | null =>
    (btnRef.current?.closest("[data-voice-wrap]")?.querySelector("textarea") as HTMLTextAreaElement | null) || null;
  const inserir = (txt: string) => {
    const ta = alvo();
    if (!ta) return;
    const atual = ta.value || "";
    const novo = atual.trim() ? atual.replace(/\s+$/, "") + " " + txt : txt;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(ta, novo); else ta.value = novo;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    try { ta.focus(); ta.setSelectionRange(novo.length, novo.length); } catch {}
  };
  const onClick = (e: any) => {
    e.preventDefault(); e.stopPropagation();
    if (voz.transcribing) return;
    if (voz.recording) { voz.stop(); return; }
    const ta = alvo();
    if (ta && (ta.disabled || ta.readOnly)) return;
    voz.start(inserir);
  };
  const titulo = voz.transcribing ? "Transcrevendo…" : voz.recording ? "Parar e transcrever" : "Gravar áudio (vira texto)";
  return (
    <button
      type="button"
      ref={btnRef}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      title={titulo}
      aria-label={titulo}
      data-testid="button-voice-field"
      className={`absolute bottom-1.5 right-1.5 z-10 inline-flex h-7 w-7 items-center justify-center rounded-full border shadow-sm transition-colors ${
        voz.recording
          ? "border-red-600 bg-red-600 text-white animate-pulse"
          : "border-input bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
      } ${className || ""}`}
    >
      {voz.transcribing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : voz.recording ? <Square className="h-3 w-3" /> : <Mic className="h-3.5 w-3.5" />}
    </button>
  );
}

/** Envolve um <textarea> cru e coloca o microfone no canto dele. */
export function VoiceWrap({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`relative ${className || ""}`} data-voice-wrap>
      {children}
      <VoiceFieldMic />
    </div>
  );
}
