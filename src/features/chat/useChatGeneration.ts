import {useRef, useState, type Dispatch, type RefObject, type SetStateAction} from "react";
import {Channel, invoke} from "@tauri-apps/api/core";
import {safeDiagnostic, type OperationError} from "../../OperationErrors";
import {retryTarget, type ModelSource} from "../../modelSource";

type StreamEvent =
    | { event: "agent"; data: { attempt_id: number; seq: number; kind: string } }
    | { event: "delta"; data: { attempt_id: number; seq: number; text: string } }
    | { event: "end"; data: { attempt_id: number; status: string; error_code: string | null; request_id: string | null; http_status: number | null } };
type Options = {
    conversationId: number;
    activeConversation: RefObject<number>;
    currentModelSource: RefObject<ModelSource>;
    history: {
        active_leaf_id: number | null;
        messages: {id: number; role: string; parent_id: number | null; content: string; status: string}[];
        attempts: {assistant_id: number; model_id: string | null}[];
        contexts: {assistant_id: number; context: {model_source: ModelSource}}[];
    };
    setPrompt: Dispatch<SetStateAction<string>>;
    recoverPrompt: (text: string, uncertain: boolean) => void;
    clearContext: () => void;
    reload: () => Promise<void>;
    refreshScheduledRuns: () => Promise<void>;
    confirmAction: (message: string) => Promise<boolean>;
    clear: (operation: string) => void;
    report: (operation: string, reason: unknown) => void;
};

export function useChatGeneration({conversationId, activeConversation, currentModelSource, history, setPrompt, recoverPrompt,
    clearContext, reload, refreshScheduledRuns, confirmAction, clear, report}: Options) {
    const [runConversation, setRunConversation] = useState<number | null>(null);
    const attemptId = useRef<number | null>(null);
    const [busy, setBusy] = useState(false);
    const [draft, setDraft] = useState("");
    const [streamAnnouncement, setStreamAnnouncement] = useState("");
    const [retryError, setRetryError] = useState<{assistantId: number; error: OperationError} | null>(null);
    const generationRequest = useRef(0);
    const generationActive = useRef(false);

    async function runGeneration(command: string, args: Record<string, unknown>, restorePrompt?: string, retrySource?: "simpleclaw" | "ollama"): Promise<boolean> {
        if (generationActive.current || (retrySource === undefined && (currentModelSource.current === "ollama") !== (command === "start_ollama_generation"))) return false;
        generationActive.current = true;
        const request = ++generationRequest.current;
        if (restorePrompt !== undefined) setPrompt("");
        setRunConversation(conversationId);
        attemptId.current = null;
        setBusy(true);
        clear("runGeneration");
        setDraft("");
        setStreamAnnouncement("");
        const channel = new Channel<StreamEvent>();
        let lastSeq = 0;
        let pending = "";
        let frame = 0;
        let ended = false;
        channel.onmessage = (message) => {
            if (ended || request !== generationRequest.current) return;
            if (attemptId.current !== null && message.data.attempt_id !== attemptId.current) return;
            attemptId.current = message.data.attempt_id;
            if (message.event !== "end") {
                const seq = message.data.seq;
                if (seq <= lastSeq) return;
                if (seq > lastSeq + 1 && args.agentMode) {
                    void invoke<{seq: number; text: string} | null>("get_agent_run", {attemptId: attemptId.current, afterSeq: lastSeq})
                        .then((snapshot) => {
                            if (ended || request !== generationRequest.current || !snapshot || snapshot.seq <= lastSeq) return;
                            if (frame) cancelAnimationFrame(frame);
                            frame = 0;
                            pending = "";
                            lastSeq = snapshot.seq;
                            setDraft(snapshot.text);
                            return reload();
                        }).catch((reason) => report("history", reason));
                    return;
                }
                lastSeq = seq;
                if (message.event === "agent") {
                    void reload().catch((reason) => report("history", reason));
                    return;
                }
                pending += message.data.text;
                if (!frame) frame = requestAnimationFrame(() => {
                    if (request !== generationRequest.current) return;
                    const chunk = pending;
                    pending = "";
                    setDraft((current) => current + chunk);
                    frame = 0;
                });
            } else {
                ended = true;
                if (frame) cancelAnimationFrame(frame);
                generationActive.current = false;
                setBusy(false);
                if (conversationId !== activeConversation.current) { setDraft(""); return; }
                const tail = pending;
                pending = "";
                setDraft((current) => current + tail);
                if (["failed", "interrupted", "stopped"].includes(message.data.status)) setStreamAnnouncement(message.data.status === "stopped" ? "Ответ остановлен. Частичный текст сохранён." : "Ответ прерван. Частичный текст сохранён; подробности у ответа.");
                void reload().then(() => {
                    if (request === generationRequest.current && conversationId === activeConversation.current) setDraft("");
                }).catch((reason) => report("history", reason));
                refreshScheduledRuns().catch((reason) => report("scheduledRuns", reason));
            }
        };
        async function refreshStarted() {
            if (conversationId !== activeConversation.current) return false;
            await reload().catch((error) => report("history", error));
            return request === generationRequest.current && conversationId === activeConversation.current;
        }
        try {
            const started = await invoke<number>(command, {conversationId, ...args, onEvent: channel});
            if (request !== generationRequest.current) return false;
            attemptId.current = started;
            return refreshStarted();
        } catch (reason) {
            if (request !== generationRequest.current) return false;
            if (restorePrompt !== undefined) {
                // A lost IPC reply can follow a committed write. Compare only new messages on the submitted branch.
                const saved = await invoke<Pick<Options["history"], "messages">>("list_history", {conversationId})
                    .catch((error) => { report("history", error); return null; });
                if (request !== generationRequest.current) return false;
                const recorded = saved?.messages.find((message) => message.role === "user" &&
                    message.parent_id === history.active_leaf_id && message.content === restorePrompt.trim() &&
                    !history.messages.some((previous) => previous.id === message.id));
                if (recorded || attemptId.current !== null) {
                    if (attemptId.current === null && !saved?.messages.some((message) =>
                        message.parent_id === recorded?.id && message.status === "streaming")) {
                        ended = true;
                        generationActive.current = false;
                        setBusy(false);
                    }
                    return refreshStarted();
                }
                recoverPrompt(restorePrompt, !saved);
            }
            ended = true;
            if (frame) cancelAnimationFrame(frame);
            generationActive.current = false;
            setBusy(false);
            if (conversationId === activeConversation.current) clearContext();
            if (retrySource !== undefined && typeof args.assistantId === "number") {
                const diagnostic = safeDiagnostic("Повтор ответа", reason);
                setRetryError({assistantId: args.assistantId, error: {...diagnostic, id: `retry:${args.assistantId}`, area: diagnostic.connection ? "connection" : "send", conversation: conversationId,
                    message: diagnostic.connection ? "Ключ не принят. Откройте настройки подключения перед повтором." : "Не удалось начать повтор. Проверьте состояние подключения и попробуйте снова."}});
            } else report("runGeneration", reason);
            return false;
        }
    }

    async function retry(assistantId: number) {
        const attempt = history.attempts.find((item) => item.assistant_id === assistantId);
        if (!attempt) return;
        const target = retryTarget(attempt, history.contexts.find((item) => item.assistant_id === assistantId)?.context.model_source);
        if (!target) return;
        if (target.source === "simpleclaw" && target.model !== "local-mock" && !await confirmAction("Повторить платный запрос? Предыдущий запрос мог быть принят и списан. Расход при обрыве неизвестен.")) return;
        setRetryError(null);
        await runGeneration(target.command, {assistantId, modelId: target.model}, undefined, target.source);
    }

    async function stop() {
        try {
            await invoke("stop_generation", {attemptId: attemptId.current});
        } catch (reason) {
            report("stop", reason);
        }
    }

    return {busy, runConversation: busy ? runConversation : null, runningHere: busy && runConversation === conversationId, draft: runConversation === conversationId ? draft : "", setDraft, runGeneration, retry, retryError, streamAnnouncement, stop};
}
