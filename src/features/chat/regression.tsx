import {act, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import {mockIPC} from "@tauri-apps/api/mocks";
import {useChatGeneration} from "./useChatGeneration";
import type {ModelSource} from "../../modelSource";

type Event = {event: "agent"; data: {attempt_id: number; seq: number; kind: string}} | {event: "delta"; data: {attempt_id: number; seq: number; text: string}} |
    {event: "end"; data: {attempt_id: number; status: string; error_code: null; request_id: null; http_status: null}};
const channels: {onmessage: (event: Event) => void}[] = [];
const calls: {command: string; args: Record<string, unknown>}[] = [];
let generation: ReturnType<typeof useChatGeneration>;
let changeConversation: (id: number) => void;
let approve = false;
let failReload = false;
let recoveries = 0;
let pendingStart: Promise<number> | null = null;
const previous = {id: 3, parent_id: 2, role: "user", content: "question", status: "completed"};
const messages = [previous];
const recovered: {conversationId: number; text: string; uncertain: boolean}[] = [];
const errors: string[] = [];
mockIPC((command, args) => {
    if (command === "list_history") {
        check((args as {conversationId: number}).conversationId === 1, "checked the wrong conversation");
        if (failReload) throw new Error("no history");
        return {messages};
    }
    if (command === "get_agent_run") {
        recoveries++;
        return {seq: 5, text: "restored partial"};
    }
    if (command === "stop_generation") return null;
    calls.push({command, args: args as Record<string, unknown>});
    channels.push((args as {onEvent: {onmessage: (event: Event) => void}}).onEvent);
    return pendingStart ?? calls.length;
});

function Harness() {
    const [conversationId, setConversationId] = useState(1);
    const [, setPrompt] = useState("");
    const activeConversation = useRef(conversationId);
    activeConversation.current = conversationId;
    const currentModelSource = useRef<ModelSource>("ollama");
    changeConversation = setConversationId;
    generation = useChatGeneration({conversationId, activeConversation, currentModelSource, setPrompt,
        history: {active_leaf_id: 2, messages: [previous], attempts: [{assistant_id: 1, model_id: "paid"}], contexts: [{assistant_id: 1, context: {model_source: "simpleclaw"}}]},
        recoverPrompt: (text, uncertain) => recovered.push({conversationId, text, uncertain}),
        clearContext: () => {}, reload: async () => { if (failReload) throw new Error("history unavailable"); }, refreshScheduledRuns: async () => {},
        confirmAction: async () => approve, clear: () => {}, report: (operation) => errors.push(`${conversationId}:${operation}`)});
    return <div>{generation.busy ? "busy" : "idle"}:{generation.draft}</div>;
}
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const delta = (id: number, seq: number, text: string): Event => ({event: "delta", data: {attempt_id: id, seq, text}});
const end = (id: number): Event => ({event: "end", data: {attempt_id: id, status: "stopped", error_code: null, request_id: null, http_status: null}});

async function run() {
    (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
    let frame: FrameRequestCallback = () => {};
    window.requestAnimationFrame = (callback) => { frame = callback; return 1; };
    window.cancelAnimationFrame = () => {};
    const root = createRoot(document.getElementById("root")!);
    await act(async () => root.render(<Harness/>));
    await act(async () => { await generation.retry(1); });
    check(calls.length === 0, "cancelled paid retry started a request");
    approve = true;
    await act(async () => { await generation.retry(1); });
    check(Number(calls.length) === 1 && calls[0].command === "retry_generation" && calls[0].args.modelId === "paid", "retry lost saved provider or model");
    await act(async () => { channels[0].onmessage(delta(1, 1, "part")); channels[0].onmessage(delta(1, 1, "duplicate")); frame(0); });
    check(generation.draft === "part", "duplicate delta changed the response");
    await act(async () => { channels[0].onmessage(end(1)); });
    await act(async () => { await generation.retry(1); });
    await act(async () => { channels[0].onmessage(delta(1, 2, "late")); channels[1].onmessage(delta(2, 1, "new")); frame(0); });
    check(String(generation.draft) === "new", "old event changed the new attempt");
    await act(async () => { channels[1].onmessage(end(2)); });
    failReload = true;
    await act(async () => { await generation.retry(1); });
    check(generation.busy, "history failure released an active stream");
    failReload = false;
    await act(async () => { changeConversation(2); });
    await act(async () => { channels[2].onmessage(delta(3, 1, "wrong conversation")); channels[2].onmessage(end(3)); });
    check(!document.body.textContent?.includes("wrong conversation"), "event changed another conversation");
    await act(async () => root.unmount());
    calls.length = 0;
    channels.length = 0;
    const duplicateRoot = createRoot(document.getElementById("root")!);
    await act(async () => duplicateRoot.render(<Harness/>));
    await act(async () => {
        const send = generation.runGeneration;
        await Promise.all([send("start_ollama_generation", {}), send("start_ollama_generation", {})]);
    });
    check(Number(calls.length) === 1, "two sends before the next render reached IPC");
    await act(async () => { channels[0].onmessage(delta(1, 1, "accepted")); frame(0); });
    check(String(generation.draft) === "accepted", "duplicate send replaced the active stream");
    await act(async () => { channels[0].onmessage(end(1)); });
    await act(async () => { await generation.runGeneration("start_ollama_generation", {agentMode: true}); });
    check(Number(calls.length) === 2, "completed attempt blocked the next send");
    await act(async () => { channels[1].onmessage({event: "agent", data: {attempt_id: 2, seq: 1, kind: "step_start"}}); });
    check(generation.busy, "step event ended the active run");
    await act(async () => { channels[1].onmessage(delta(2, 2, "after tool")); frame(0); });
    check(String(generation.draft) === "after tool", "step and text sequence diverged");
    await act(async () => { channels[1].onmessage(delta(2, 5, "after gap")); });
    check(recoveries === 1 && String(generation.draft) === "restored partial", "gap did not restore the saved attempt");
    await act(async () => { changeConversation(3); channels[1].onmessage(delta(2, 6, " tail")); frame(0); });
    check(!generation.runningHere && !generation.draft, "partial answer leaked into another conversation");
    await act(async () => { changeConversation(1); });
    check(generation.runningHere && String(generation.draft) === "restored partial tail", "returning lost the running attempt");
    await act(async () => { channels[1].onmessage(end(2)); });
    let rejectStart!: () => void;
    pendingStart = new Promise((_, reject) => { rejectStart = () => reject("DATABASE_ERROR"); });
    let sent!: Promise<boolean>;
    await act(async () => { sent = generation.runGeneration("start_ollama_generation", {prompt: "question"}, " question "); });
    await act(async () => { changeConversation(2); });
    check(generation.runConversation === 1 && !generation.runningHere, "lost the active conversation");
    await act(async () => { rejectStart(); await sent; });
    check(!generation.busy && recovered.length === 1 && recovered[0].conversationId === 1 && recovered[0].text === " question " &&
        !recovered[0].uncertain && errors.at(-1) === "1:runGeneration", "lost the failed prompt or reported it in the wrong chat");
    await act(async () => { changeConversation(1); });
    messages.push({...previous, id: 5});
    await act(async () => { await generation.runGeneration("start_ollama_generation", {prompt: "question"}, "question"); });
    check(recovered.length === 1 && !generation.busy, "offered to resend an already recorded prompt");
    messages.push({id: 6, parent_id: 5, role: "assistant", content: "", status: "streaming"});
    await act(async () => { await generation.runGeneration("start_ollama_generation", {prompt: "question"}, "question"); });
    check(generation.busy && generation.runningHere, "lost a running stream after its start reply was dropped");
    await act(async () => { channels[4].onmessage(end(5)); });
    check(!generation.busy, "reconciled stream stayed busy after its end");
    failReload = true;
    await act(async () => { await generation.runGeneration("start_ollama_generation", {prompt: "next"}, "next"); });
    check(recovered[1]?.uncertain && recovered[1].text === "next" && Number(calls.length) === 6, "unknown result lost the text or retried automatically");
    await act(async () => duplicateRoot.unmount());
}
run().then(() => { document.getElementById("result")!.textContent = "PASS"; }, (error) => { document.getElementById("result")!.textContent = `FAIL: ${String(error)}`; });
