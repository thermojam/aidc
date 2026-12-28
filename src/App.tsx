import {AgentSteps, type AgentRun} from "./features/chat/AgentSteps";
import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {getCurrentWindow} from "@tauri-apps/api/window";
import {getCurrentWebview} from "@tauri-apps/api/webview";
import {listen} from "@tauri-apps/api/event";
import MarkdownMessage, {StreamingMarkdown} from "./MarkdownMessage";
import ArtifactPanel, {type ArtifactVersion} from "./ArtifactPanel";
import {Button} from "./components/ui/button";
import {DialogClose, DialogTrigger} from "@radix-ui/react-dialog";
import {Dialog, DialogContent, DialogTitle} from "./components/ui/dialog";
import {NativeSelect} from "./components/ui/native-select";
import {OperationNotice, useOperationErrors, type ErrorArea, AnswerFailure, notify} from "./OperationErrors";
import RenderBoundary from "./RenderBoundary";
import ProjectSidebar, {type Conversation, type Project, type ProjectGroup} from "./ProjectSidebar";
import ShellIcon from "./ShellIcon";
import ModelPicker from "./ModelPicker";
import {answerSource, generationCommand} from "./modelSource";
import {useChatGeneration} from "./features/chat/useChatGeneration";
import {useNavigationLayout} from "./useNavigationLayout";
import {useImageGeneration} from "./features/images/useImageGeneration";
import {useVoiceInput} from "./features/voice/useVoiceInput";
import {useScheduledTasks, type ScheduledAgentTask} from "./features/tasks/useScheduledTasks";
import TasksView from "./features/tasks/TasksView";
import MessageComposer from "./features/composer/MessageComposer";
import ImageGenerationView from "./features/images/ImageGenerationView";
import type {CatalogModel, ModelCatalog} from "./modelCatalog";

type Message = { id: number; parent_id: number | null; role: "user" | "assistant"; content: string; status: string };
type Attachment = { message_id: number; name: string; mime: string; size: number; sha256: string };
type PendingAttachment = { id: number; name: string; mime: string; size: number; sha256: string; preview: string };
type DropResult = {name: string; attachment: PendingAttachment | null; error: string | null};
type ContextMessage = { role: string; content: string; source_message_id: number | null; attachment_ids: number[] };
type AgentSource = { relative_path: string; line: number; excerpt: string };
type AgentSkill = { material_id: number; name: string; version: number; size: number; sha256: string; instructions: string; enabled: boolean };
type ContextPreview = {
    confirmation_id: string;
    model_id: string;
    model_source: "simpleclaw" | "ollama";
    response_style: "concise" | "balanced" | "detailed";
    catalog_fetched_at: number | null;
    input_rubles_per_million: number | null;
    output_rubles_per_million: number | null;
    messages: ContextMessage[];
    omitted_exchanges: number;
    bytes: number;
    request_bytes: number;
    agent_sources?: AgentSource[];
    agent_materials?: ProjectMaterial[];
    agent_folder_name?: string | null;
    project_search_enabled?: boolean;
    agent_files_read?: string[];
    agent_skill?: AgentSkill | null;
    warning: string
};
function formatExchangeCount(count: number) {
    const plural = new Intl.PluralRules("ru").select(count);
    return `${count} ${plural === "one" ? "обмен" : plural === "few" ? "обмена" : "обменов"}`;
}
type CapturedSnapshot = { mime: string; size: number; sha256: string; preview: string };
type ModelCategory = { model_id: string; category: string; source: string; updated_at: number };
type History = {
    messages: Message[];
    attachments: Attachment[];
    artifacts: ArtifactVersion[];
    active_leaf_id: number | null;
    contexts: { assistant_id: number; context: ContextPreview }[];
    attempts: { assistant_id: number; agent_run?: AgentRun | null; model_id: string | null; server_response_id: string | null;
        server_request_id: string | null; usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
        error_code: string | null; http_status: number | null }[]
};
type Theme = "system" | "light" | "dark";
type ProjectMaterial = { id: number; name: string; version: number; size: number; sha256: string };
type ProjectFolderFile = { relative_path: string; size: number | null; blocked_reason: string | null };
type ProjectFolderView = { folder_name: string; max_entries: number; max_file_bytes: number; files: ProjectFolderFile[] };
type PreparedScheduledAgentTask = {prompt: string; run_id: number};
type AgentBoard = {
    plan: {id: number; ordinal: number; action: string; status: "pending" | "completed"}[];
    queue: {id: number; text: string; status: "queued" | "submitted"}[];
    steering: {id: number; text: string; status: "pending" | "submitted"}[];
};
type BoardInputSource = {kind: "queue" | "steering"; id: number; text: string};

const statusLabel: Record<string, string> = {
    interrupted: "Ответ прерван",
    stopped: "Остановлено",
    failed: "Ошибка",
    streaming: "Ответ продолжается",
};
const categoryLabel: Record<string, string> = {
    thinking: "Мышление", speed: "Скорость", economy: "Экономия", other: "Остальные"
};

export default function App() {
    const [conversations, setConversations] = useState<Conversation[]>([]);
    const [projects, setProjects] = useState<Project[]>([]);
    const [projectGroups, setProjectGroups] = useState<ProjectGroup[]>([]);
    const [projectFilter, setProjectFilter] = useState<number | null>(null);
    const [materialsOpen, setMaterialsOpen] = useState(false);
    const [materialPreview, setMaterialPreview] = useState<PendingAttachment | null>(null);
    const materialsTrigger = useRef<HTMLButtonElement>(null);
    const materialsBack = useRef<HTMLButtonElement>(null);
    const materialRequest = useRef(0);
    const [materialsLoading, setMaterialsLoading] = useState(false);
    const [projectMaterials, setProjectMaterials] = useState<ProjectMaterial[]>([]);
    const materialListProject = useRef<number | null>(null);
    const [projectFolderView, setProjectFolderView] = useState<ProjectFolderView | null>(null);
    const [folderPreview, setFolderPreview] = useState<PendingAttachment | null>(null);
    const [selectedMaterialIds, setSelectedMaterialIds] = useState<number[]>([]);
    const renamePending = useRef(false);
    const renameTrigger = useRef<HTMLElement | null>(null);
    const [renameTarget, setRenameTarget] = useState<{kind: "project" | "conversation" | "group"; id: number; title: string} | null>(null);
    const [conversationSearch, setConversationSearch] = useState("");
    const [searchMatches, setSearchMatches] = useState<number[] | null>(null);
    const [conversationId, setConversationId] = useState(1);
    const [history, setHistory] = useState<History>({
        messages: [],
        attachments: [],
        artifacts: [],
        active_leaf_id: null,
        contexts: [],
        attempts: []
    });
    const [prompt, setPrompt] = useState("");
    const promptLength = Array.from(prompt.trim()).length;
    const canAppend = (text: string) => Array.from((prompt ? `${prompt}\n${text}` : text).trim()).length <= 2000;
    const currentPrompt = useRef(prompt);
    currentPrompt.current = prompt;
    const projectDrafts = useRef<Record<string, string>>({});
    const [recoveries, setRecoveries] = useState<{key: string; text: string; uncertain: boolean}[]>([]);
    const [draftsLoaded, setDraftsLoaded] = useState(false);
    const [transferDraft, setTransferDraft] = useState<{projectId: number | null; text: string} | null>(null);
    const [projectQuery, setProjectQuery] = useState("");
    const [projectPickerOpen, setProjectPickerOpen] = useState(false);
    const [movingProject, setMovingProject] = useState(false);
    const movingProjectRef = useRef(false);
    const [createConversationConfirm, setCreateConversationConfirm] = useState(false);
    const [confirmationMessage, setConfirmationMessage] = useState<string | null>(null);
    const confirmationResolve = useRef<((confirmed: boolean) => void) | null>(null);
    const confirmationTrigger = useRef<HTMLElement | null>(null);
    const [composerSettingsOpen, setComposerSettingsOpen] = useState(false);
    const isMac = /Macintosh|Mac OS X/.test(navigator.userAgent);
    const [modelSource, setModelSource] = useState<"simpleclaw" | "ollama">(() => {
        try { return localStorage.getItem("model.source") === "ollama" ? "ollama" : "simpleclaw"; } catch { return "simpleclaw"; }
    });
    const currentModelSource = useRef(modelSource);
    currentModelSource.current = modelSource;
    const activeConversation = useRef(conversationId);
    activeConversation.current = conversationId;
    const {errors, report, clear} = useOperationErrors(conversationId);
    const {busy, runningHere, runConversation: runningId, draft, runGeneration, retry, retryError, streamAnnouncement, stop} = useChatGeneration({
        conversationId, activeConversation, currentModelSource, history, setPrompt, recoverPrompt,
        clearContext: () => setContextPreview(null), reload: () => reload(),
        refreshScheduledRuns: () => refreshScheduledRuns(), confirmAction, clear, report
    });
    const historyRef = useRef<HTMLDivElement>(null);
    const historyAtBottom = useRef(true);
    const [showNewMessages, setShowNewMessages] = useState(false);
    useLayoutEffect(() => {
        historyAtBottom.current = true;
        setShowNewMessages(false);
    }, [conversationId]);
    useLayoutEffect(() => {
        const element = historyRef.current;
        if (!element || !element.firstElementChild) return;
        const follow = () => {
            if (historyAtBottom.current) element.scrollTop = element.scrollHeight;
        };
        follow();
        const observer = new ResizeObserver(follow);
        observer.observe(element.firstElementChild);
        observer.observe(element);
        return () => observer.disconnect();
    }, [conversationId]);
    const [backups, setBackups] = useState<string[]>([]);
    const [selectedBackup, setSelectedBackup] = useState("");
    const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
    const [draggingFiles, setDraggingFiles] = useState(false);
    const [dropResults, setDropResults] = useState<{batch: number; name: string; status: string}[]>([]);
    const [dropLoading, setDropLoading] = useState(false);
    const dropBusy = useRef(false);
    const pickerBusy = useRef(false);
    const chatPanel = useRef<HTMLElement>(null);
    const dropState = useRef({busy, conversationId, slots: 5});
    dropState.current = {busy: busy || materialsOpen, conversationId, slots: Math.max(0, 5 - pendingAttachments.length - selectedMaterialIds.length)};
    const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
    const {voiceOpen, setVoiceOpen, voicePreparation, voicePreparing, recordingSeconds, recording, recordedAudio, setRecordedAudio,
        transcriptionText, setTranscriptionText, transcriptionAvailable, setTranscriptionAvailable, transcribing, uncertainTranscription,
        transcriptionModels, selectedTranscriptionModel, setTranscriptionModelId, closeVoiceConfirm, setCloseVoiceConfirm,
        replaceVoiceConfirm, setReplaceVoiceConfirm, transcriptionConfirm, setTranscriptionConfirm, startVoiceRecording,
        stopVoiceRecording, cancelVoiceRecording, cancelVoicePermission, transcribeVoice} = useVoiceInput({catalog, setCatalog, clear, report});
    const [categories, setCategories] = useState<ModelCategory[]>([]);

    const [modelId, setModelId] = useState(() => {
        try { const saved = localStorage.getItem("model.id") ?? ""; return saved === "local-mock" ? "" : saved; } catch { return ""; }
    });
    const [ollamaModels, setOllamaModels] = useState<string[]>([]);
    const [ollamaStatus, setOllamaStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
    const ollamaRequest = useRef(0);
    const [agentMode, setAgentMode] = useState(false);
    const [agentSkill, setAgentSkill] = useState<AgentSkill | null>(null);
    const [responseStyle, setResponseStyle] = useState<ContextPreview["response_style"]>("balanced");
    const [view, setView] = useState<"chat" | "tasks" | "image">("chat");
    const tasksView = view === "tasks";
    const imageView = view === "image";
    const setTasksView = (open: boolean) => setView(open ? "tasks" : "chat");
    const imageBack = useRef<HTMLButtonElement>(null);
    const tasksBack = useRef<HTMLButtonElement>(null);
    const [scheduledDraft, setScheduledDraft] = useState<PreparedScheduledAgentTask | null>(null);
    const focusAfterBoardInsert = useRef(false);
    const [agentBoard, setAgentBoard] = useState<AgentBoard>({plan: [], queue: [], steering: []});
    const [planDraft, setPlanDraft] = useState("");
    const [queueDraft, setQueueDraft] = useState("");
    const [steeringDraft, setSteeringDraft] = useState("");
    const [boardInputSource, setBoardInputSource] = useState<BoardInputSource | null>(null);
    const snapshotGeneration = useRef(0);
    const [choosingWindow, setChoosingWindow] = useState(false);
    const [captureNotice, setCaptureNotice] = useState("");
    const [capturedSnapshot, setCapturedSnapshot] = useState<CapturedSnapshot | null>(null);
    const [key, setKey] = useState("");
    const [keySaved, setKeySaved] = useState(false);
    const [contextPreview, setContextPreview] = useState<ContextPreview | null>(null);
    const [contextChecking, setContextChecking] = useState(false);
    const contextCheckingRef = useRef(false);
    const [previewSignature, setPreviewSignature] = useState("");
    const [selectedArtifactId, setSelectedArtifactId] = useState<number | null>(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [connectionFailure, setConnectionFailure] = useState("");
    const [settingsSection, setSettingsSection] = useState<"connection" | "appearance" | "response" | "data" | null>(null);
    const settingsFirstSection = useRef<HTMLButtonElement>(null);
    const [paletteOpen, setPaletteOpen] = useState(false);
    const [paletteQuery, setPaletteQuery] = useState("");
    const [paletteMatches, setPaletteMatches] = useState<{query: string; items: Conversation[]}>({query: "", items: []});
    const checkAfterSlash = useRef(false);
    const navigation = useNavigationLayout();
    const focusPromptOnSheetClose = useRef(false);
    const closeNavigationSheet = useRef(() => {});
    closeNavigationSheet.current = () => { if (navigation.modal) navigation.setOpen(false); };
    const tasks = useScheduledTasks({conversationId, tasksView, closeNavigationSheet, setTasksView, clear, report});
    const {scheduledTasks, refreshScheduledTasks, refreshScheduledRuns, resetScheduledTasks} = tasks;
    const [recentIds, setRecentIds] = useState<number[]>(() => {
        try { const saved = JSON.parse(localStorage.getItem("navigation.recent") ?? "[]"); return Array.isArray(saved) ? saved.filter(Number.isInteger).slice(0, 10) : []; }
        catch { return []; }
    });
    useEffect(() => {
        if (!conversations.some((item) => item.id === conversationId && !item.archived)) return;
        setRecentIds((previous) => {
            const next = [conversationId, ...previous.filter((id) => id !== conversationId)].slice(0, 10);
            return next;

        });
    }, [conversationId, conversations]);
    useEffect(() => { localStorage.setItem("navigation.recent", JSON.stringify(recentIds)); }, [recentIds]);
    const settingsButton = useRef<HTMLButtonElement>(null);
    const compactSettingsButton = useRef<HTMLButtonElement>(null);
    const paletteInput = useRef<HTMLInputElement>(null);
    const paletteTrigger = useRef<HTMLElement | null>(null);
    const settingsTrigger = useRef<HTMLElement | null>(null);
    const chatSearchField = navigation.search;
    const artifactTrigger = useRef<HTMLElement | null>(null);
    const promptField = useRef<HTMLTextAreaElement>(null);
    const currentModel = useRef(modelId);
    currentModel.current = modelId;
    const navigationRequest = useRef(0);
    const conversationGeneration = useRef(0);
    const catalogRequest = useRef(0);
    const historyRequest = useRef(0);
    const boardRequest = useRef(0);
    const skillRequest = useRef(0);
    const contextRequest = useRef(0);
    const [theme, setTheme] = useState<Theme>(() => {
        const saved = localStorage.getItem("appearance");
        return saved === "light" || saved === "dark" ? saved : "system";
    });

    useEffect(() => {
        const media = window.matchMedia("(prefers-color-scheme: dark)");
        function applyTheme() {
            document.documentElement.dataset.theme = theme === "system" ? (media.matches ? "dark" : "light") : theme;
        }
        applyTheme();
        localStorage.setItem("appearance", theme);
        media.addEventListener("change", applyTheme);
        return () => media.removeEventListener("change", applyTheme);
    }, [theme]);

    useEffect(() => {
        let disposed = false;
        const cleanups: (() => void)[] = [];
        const register = (promise: Promise<() => void>) => void promise.then((unlisten) => disposed ? unlisten() : cleanups.push(unlisten));
        const inChat = (x: number, y: number) => {
            const rect = chatPanel.current?.getBoundingClientRect();
            const scale = window.devicePixelRatio;
            return !!rect && x / scale >= rect.left && x / scale < rect.right && y / scale >= rect.top && y / scale < rect.bottom;
        };
        register(getCurrentWebview().onDragDropEvent(({payload}) => {
            if (payload.type === "leave" || payload.type === "drop") setDraggingFiles(false);
            else setDraggingFiles(inChat(payload.position.x, payload.position.y));
        }));
        register(listen<{sequence: number; x: number; y: number; names: string[]}>("attachment-drop", async ({payload}) => {
            if (!inChat(payload.x, payload.y) || dropState.current.busy || dropBusy.current || pickerBusy.current) {
                if (inChat(payload.x, payload.y)) setDropResults((current) => [...current, ...payload.names.map((name) => ({batch: payload.sequence, name, status: "Дождитесь завершения текущего действия и повторите"}))]);
                void invoke("accept_dropped_files", {sequence: payload.sequence, slots: 0}).catch(() => {});
                return;
            }
            dropBusy.current = true;
            setDropLoading(true);
            setDropResults(payload.names.map((name) => ({batch: payload.sequence, name, status: "Проверка…"})));
            setContextPreview(null);
            const {conversationId: target, slots} = dropState.current;
            try {
                const results = await invoke<DropResult[]>("accept_dropped_files", {sequence: payload.sequence, slots});
                const attachments = results.flatMap((item) => item.attachment ? [item.attachment] : []);
                if (disposed || target !== activeConversation.current) {
                    await Promise.all(attachments.map((item) => invoke("remove_text_attachment", {id: item.id})));
                } else {
                    setPendingAttachments((current) => [...current, ...attachments]);
                    setContextPreview(null);
                    setDropResults((current) => [...results.map((item) => ({batch: payload.sequence, name: item.name, status: item.error ?? "Добавлен"})), ...current.filter((item) => item.batch !== payload.sequence)]);
                }
            } catch {
                if (!disposed) setDropResults((current) => [...payload.names.map((name) => ({batch: payload.sequence, name, status: "Не удалось проверить файл"})), ...current.filter((item) => item.batch !== payload.sequence)]);
            } finally {
                dropBusy.current = false;
                if (!disposed) setDropLoading(false);
            }
        }));
        return () => { disposed = true; cleanups.forEach((unlisten) => unlisten()); };
    }, []);

    useEffect(() => {
        function onShortcut(event: KeyboardEvent) {
            const target = event.target;
            if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey) || paletteOpen || settingsOpen) return;
            const shortcut = event.key.toLowerCase();
            const dialogs = document.querySelectorAll('[role="dialog"], dialog[open]');
            if (dialogs.length && !(["b", "k"].includes(shortcut) && dialogs.length === 1 && dialogs[0].classList.contains("navigation-sheet"))) return;
            if (!["k", "n", "b", ","].includes(shortcut)) return;
            event.preventDefault();
            if (shortcut === "b") navigation.setOpen(!navigation.open);
            else if (shortcut === "n") void createConversation();
            else if (shortcut === ",") { settingsTrigger.current = target instanceof HTMLElement ? target : null; setSettingsOpen(true); }
            else { paletteTrigger.current = target instanceof HTMLElement ? target : null; setPaletteQuery(""); setPaletteOpen(true); }
        }
        window.addEventListener("keydown", onShortcut);
        return () => window.removeEventListener("keydown", onShortcut);
    });

    function closePalette() {
        setPaletteOpen(false);
    }

    function closeSettings() {
        setConnectionFailure("");
        setSettingsSection(null);
        setSettingsOpen(false);
    }

    function openConnectionSettings() {
        setSettingsSection("connection");
        setSettingsOpen(true);
    }

    async function reload(id = conversationId) {
        if (id !== activeConversation.current) return;
        const request = ++historyRequest.current;
        const next = await invoke<History>("list_history", {conversationId: id});
        if (request === historyRequest.current && id === activeConversation.current) { setHistory(next); clear("history"); }
    }

    async function refreshConversations() {
        const items = await invoke<Conversation[]>("list_conversations");
        setConversations(items);
        return items;
    }

    function confirmAction(message: string): Promise<boolean> {
        if (confirmationResolve.current) return Promise.resolve(false);
        confirmationTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        return new Promise((resolve) => {
            confirmationResolve.current = resolve;
            setConfirmationMessage(message);
        });
    }

    function finishConfirmation(confirmed: boolean) {
        const resolve = confirmationResolve.current;
        confirmationResolve.current = null;
        setConfirmationMessage(null);
        resolve?.(confirmed);
    }

    async function prepareScheduledTask(task: ScheduledAgentTask) {
        if (busy) return;
        if (!await confirmAction(`Задача «${task.title}» наступила по расписанию. Продолжить и поместить её в черновик? При переходе текущий черновик, несохранённые записи плана и файлы будут убраны. Платный запрос не отправится. Проверьте модель, контекст и стоимость, затем отправьте вручную.`)) return;
        try {
            if (task.conversation_id !== conversationId && !await switchConversation(task.conversation_id, true)) return;
            const prepared = await invoke<PreparedScheduledAgentTask>("prepare_scheduled_agent_task", {taskId: task.id});
            if (task.conversation_id !== activeConversation.current || modelId !== currentModel.current || modelSource !== currentModelSource.current) return;
            setPrompt(prepared.prompt);
            setScheduledDraft(prepared);
            setModelSource("simpleclaw");
            setModelId("gpt-oss-20b");
            setAgentMode(true);
            setContextPreview(null);
            setSelectedArtifactId(null);
            setTasksView(false);
            requestAnimationFrame(() => promptField.current?.focus());
            await refreshScheduledTasks();
            clear("prepareScheduledTask");
        } catch (reason) { report("prepareScheduledTask", reason); }
    }

    async function refreshAgentBoard(id = conversationId) {
        const request = ++boardRequest.current;
        const board = await invoke<AgentBoard>("get_agent_board", {conversationId: id});
        if (request === boardRequest.current && id === activeConversation.current) { setAgentBoard(board); clear("agentBoard"); }
    }

    async function refreshAgentSkill(id = conversationId) {
        const request = ++skillRequest.current;
        const skill = await invoke<AgentSkill | null>("get_agent_skill", {conversationId: id});
        if (request === skillRequest.current && id === activeConversation.current) { setAgentSkill(skill); clear("agentSkill"); }
    }

    async function saveAgentSkill(materialId: number | null, enabled: boolean) {
        try {
            await invoke("set_agent_skill", {conversationId, materialId, enabled});
            if (conversationId === activeConversation.current) {
                await refreshAgentSkill(conversationId);
                setContextPreview(null);
            }
            clear("saveAgentSkill");
        } catch (reason) { report("saveAgentSkill", reason); }
    }

    async function addPlanStep() {
        try {
            await invoke("add_agent_plan_step", {conversationId, action: planDraft});
            if (conversationId === activeConversation.current) setPlanDraft("");
            if (conversationId === activeConversation.current) await refreshAgentBoard(conversationId);
            clear("addPlanStep");
        } catch (reason) { report("addPlanStep", reason); }
    }

    async function completePlanStep(stepId: number) {
        try {
            await invoke("complete_agent_plan_step", {conversationId, stepId});
            if (conversationId === activeConversation.current) await refreshAgentBoard(conversationId);
            clear("completePlanStep");
        } catch (reason) { report("completePlanStep", reason); }
    }

    async function addBoardInput(kind: "queue" | "steering") {
        const text = kind === "queue" ? queueDraft : steeringDraft;
        try {
            await invoke(kind === "queue" ? "add_agent_queue_item" : "add_agent_steering_note",
                {conversationId, [kind === "queue" ? "request" : "note"]: text});
            if (conversationId === activeConversation.current) {
                if (kind === "queue") setQueueDraft(""); else setSteeringDraft("");
                await refreshAgentBoard(conversationId);
            }
            clear("addBoardInput");
        } catch (reason) { report("addBoardInput", reason); }
    }

    function useBoardInput(kind: "queue" | "steering", item: {id: number; text: string; status: string}) {
        if (item.status !== (kind === "queue" ? "queued" : "pending")) return;
        if (!canAppend(item.text)) return;
        const nextPrompt = prompt ? `${prompt}\n${item.text}` : item.text;
        setPrompt(nextPrompt);
        setBoardInputSource({kind, id: item.id, text: nextPrompt.trim()});
        setContextPreview(null);
        focusAfterBoardInsert.current = true;
    }

    async function refreshOllamaCatalog() {
        const request = ++ollamaRequest.current;
        setOllamaStatus("loading");
        try {
            const models = await invoke<string[]>("list_ollama_models");
            if (request === ollamaRequest.current) { setOllamaModels(models); setOllamaStatus("ready"); }
        } catch { if (request === ollamaRequest.current) { setOllamaModels([]); setOllamaStatus("error"); } }
    }

    async function refreshModelCatalog() {
        const request = ++catalogRequest.current;
        try {
            const result = await invoke<ModelCatalog>("refresh_models");
            if (request !== catalogRequest.current) return;
            setCatalog(result);
            if (currentModelSource.current === "simpleclaw") setContextPreview(null);
            clear("catalog");
        } catch (reason) { if (request === catalogRequest.current) report("catalog", reason); }
    }

    async function refreshProjects() {
        const [items, groups] = await Promise.all([invoke<Project[]>("list_projects"), invoke<ProjectGroup[]>("list_project_groups")]);
        setProjects(items);
        setProjectGroups(groups);
        return items;
    }

    useEffect(() => {
        const query = conversationSearch.trim();
        if (!query) { setSearchMatches(null); return; }
        let current = true;
        const timer = window.setTimeout(() => {
            invoke<Conversation[]>("search_conversations", {query, projectFilter})
                .then((items) => { if (current) setSearchMatches(items.map((item) => item.id)); })
                .catch((reason) => { if (current) report("search", reason); });
        }, 150);
        return () => { current = false; window.clearTimeout(timer); };
    }, [conversationSearch, conversations, projectFilter]);

    useEffect(() => {
        const query = paletteQuery.trim();
        if (!paletteOpen || !query) { setPaletteMatches({query: "", items: []}); return; }
        let current = true;
        const timer = window.setTimeout(() => {
            invoke<Conversation[]>("search_conversations", {query, projectFilter: null})
                .then((items) => { if (current) setPaletteMatches({query, items: items.filter((item) => !item.archived)}); })
                .catch((reason) => { if (current) report("search", reason); });
        }, 150);
        return () => { current = false; window.clearTimeout(timer); };
    }, [paletteOpen, paletteQuery]);

    const currentConversation = conversations.find((item) => item.id === conversationId && !item.archived);
    const conversationProjectId = projects.find((item) => item.id === currentConversation?.project_id && !item.archived)?.id ?? null;
    const draftKey = `${conversationId}:${currentConversation?.project_id ?? 0}`;
    const recovery = recoveries.find((item) => item.key === draftKey);
    function saveDraft(key: string, text: string) {
        if (text) projectDrafts.current[key] = text;
        else delete projectDrafts.current[key];
        try { localStorage.setItem("conversationDrafts", JSON.stringify(projectDrafts.current)); }
        catch { /* The current session still retains its drafts. */ }
    }
    function recoverPrompt(text: string, uncertain: boolean) {
        const here = conversationId === activeConversation.current;
        const existing = here ? currentPrompt.current : projectDrafts.current[draftKey];
        if (existing === text) return;
        if (uncertain || existing) {
            setRecoveries((items) => [...items, {key: draftKey, text, uncertain}]);
        } else if (here) setPrompt(text);
        else saveDraft(draftKey, text);
    }
    useEffect(() => {
        if (draftsLoaded && currentConversation && !movingProject) saveDraft(draftKey, prompt);
    }, [draftsLoaded, draftKey, currentConversation?.id, prompt, movingProject]);

    const activeMaterialProject = useRef(conversationProjectId);
    activeMaterialProject.current = conversationProjectId;
    const eligibleSkills = projectMaterials.filter((material) => material.name.toLowerCase().endsWith(".md") && material.size > 0 && material.size <= 16 * 1024);
    useEffect(() => {
        let current = true;
        setSelectedMaterialIds([]);
        setContextPreview(null);
        setFolderPreview(null);
        setMaterialPreview(null);
        setMaterialsLoading(false);
        setMaterialsOpen(false);
        materialRequest.current++;
        materialListProject.current = null;
        setProjectMaterials([]);
        setProjectFolderView(null);
        if (conversationProjectId === null) {
            setProjectMaterials([]);
            setProjectFolderView(null);
            return () => { current = false; };
        }
        invoke<ProjectMaterial[]>("list_project_materials", {projectId: conversationProjectId})
            .then((items) => { if (current) { materialListProject.current = conversationProjectId; setProjectMaterials(items); } })
            .catch((reason) => { if (current) report("materials", reason); });
        return () => { current = false; };
    }, [conversationProjectId, conversationId]);

    useEffect(() => {
        refreshConversations().then((items) => {
            const selected = items.find((item) => item.id === activeConversation.current && !item.archived)
                ?? items.find((item) => !item.archived) ?? items[0];
            if (selected) {
                setConversationId(selected.id);
                try {
                    const saved: unknown = JSON.parse(localStorage.getItem("conversationDrafts") ?? "{}");
                    if (saved && typeof saved === "object") {
                        projectDrafts.current = Object.fromEntries(Object.entries(saved).filter(([key, value]) =>
                            /^\d+:\d+$/.test(key) && typeof value === "string"));
                    }
                } catch { /* A fresh profile starts with an empty draft. */ }
                setPrompt((current) => current || projectDrafts.current[`${selected.id}:${selected.project_id ?? 0}`] || "");
                setDraftsLoaded(true);
            }
        }).catch((reason) => report("navigation", reason));
        refreshProjects().catch((reason) => report("projects", reason));
        invoke<string[]>("list_backups").then(setBackups).catch((reason) => report("backups", reason));
        invoke<ModelCatalog | null>("list_models").then((cached) => { setCatalog((current) => current ?? cached); }).catch(() => {
            // The concurrent refresh reports catalog failure; a late cache read must not replace its result.
        });
        invoke<ContextPreview["response_style"]>("get_response_style").then(setResponseStyle).catch((reason) => report("responseStyle", reason));
        invoke<ModelCategory[]>("list_model_categories").then(setCategories).catch((reason) => report("categories", reason));
        invoke<boolean>("key_status").then(setKeySaved).catch((reason) => report("keyStatus", reason));

        void refreshModelCatalog();
    }, []);

    useEffect(() => {
        reload(conversationId).catch((reason) => report("history", reason));
        refreshAgentBoard(conversationId).catch((reason) => report("agentBoard", reason));
        refreshAgentSkill(conversationId).catch((reason) => report("agentSkill", reason));
    }, [conversationId]);

    async function switchConversation(id: number, discardConfirmed = false) {
        if (movingProjectRef.current || dropBusy.current) return false;
        if (id === conversationId) {
            if (navigation.modal && navigation.open) {
                focusPromptOnSheetClose.current = true;
                navigation.setOpen(false);
            }
            return true;
        }
        if (!discardConfirmed && (pendingAttachments.length || capturedSnapshot || planDraft.trim() || queueDraft.trim() || steeringDraft.trim()) && !await confirmAction("Перейти в другую беседу? Несохранённые записи плана и выбранные файлы будут убраны.")) return false;
        const request = ++navigationRequest.current;
        try {
            for (const attachment of pendingAttachments) await invoke("remove_text_attachment", {id: attachment.id});
            if (request !== navigationRequest.current) return false;
            setPendingAttachments([]);
            setDropResults([]);
            projectDrafts.current[`${conversationId}:${conversationProjectId ?? 0}`] = currentPrompt.current;
            const targetProject = conversations.find((item) => item.id === id)?.project_id ?? 0;
            setPrompt(projectDrafts.current[`${id}:${targetProject}`] ?? "");
            setTransferDraft(null);
            setScheduledDraft(null);
            discardSnapshot();
            setBoardInputSource(null);
            boardRequest.current++;
            skillRequest.current++;
            setAgentBoard({plan: [], queue: [], steering: []});
            setAgentSkill(null);
            setPlanDraft(""); setQueueDraft(""); setSteeringDraft("");
            contextRequest.current++;
            setContextPreview(null);
            setSelectedArtifactId(null);
            if (navigation.modal && navigation.open) {
                focusPromptOnSheetClose.current = true;
                navigation.setOpen(false);
            }
            historyRequest.current++;
            setHistory({messages: [], attachments: [], artifacts: [], active_leaf_id: null, contexts: [], attempts: []});
            conversationGeneration.current++;
            activeConversation.current = id;
            setConversationId(id);
            return true;
        } catch (reason) { report("switchConversation", reason); return false; }
    }

    async function openConversation(id: number) {
        if (!await switchConversation(id)) return;
        setView("chat");
        setSelectedArtifactId(null);
        setMaterialsOpen(false);
        requestAnimationFrame(() => promptField.current?.focus({preventScroll: true}));
    }

    async function createConversation(draftForConfirmation = prompt, confirmed = false) {
        if (busy || movingProjectRef.current || dropBusy.current) return;
        if (!confirmed && (draftForConfirmation.trim() || pendingAttachments.length || capturedSnapshot || planDraft.trim() || queueDraft.trim() || steeringDraft.trim())) { setCreateConversationConfirm(true); return; }
        try {
            const id = await invoke<number>("create_conversation");
            if (projectFilter && projectFilter > 0) await invoke("move_conversation", {conversationId: id, projectId: projectFilter});
            await refreshConversations();
            if (await switchConversation(id, true)) { setTasksView(false); requestAnimationFrame(() => promptField.current?.focus()); }
            clear("createConversation");
        } catch (reason) { report("createConversation", reason); }
    }

    async function saveRename() {
        if (!renameTarget || renamePending.current) return;
        renamePending.current = true;
        let operation = renameTarget.kind === "group" && renameTarget.id === 0 ? "createGroup" : "saveRename";
        try {
            if (renameTarget.kind === "conversation") {
                await invoke("rename_conversation", {conversationId: renameTarget.id, title: renameTarget.title});
                await refreshConversations();
            } else if (renameTarget.kind === "group") {
                if (renameTarget.id === 0) {
                    await invoke("create_project_group", {title: renameTarget.title});
                    setRenameTarget(null);
                    clear(operation);
                    operation = "projects";
                } else await invoke("rename_project_group", {id: renameTarget.id, title: renameTarget.title});
                await refreshProjects();
            } else {
                await invoke("rename_project", {id: renameTarget.id, title: renameTarget.title});
                await refreshProjects();
            }
            setRenameTarget(null);
            clear(operation);
        } catch (reason) { report(operation, reason); }
        finally { renamePending.current = false; }
    }

    async function updateResponseStyle(style: ContextPreview["response_style"]) {
        try {
            await invoke("set_response_style", {style});
            setResponseStyle(style);
            setContextPreview(null);
            clear("updateResponseStyle");
        } catch (reason) { report("updateResponseStyle", reason); }
    }

    async function archiveConversation(item: Conversation) {
        if (busy) return;
        if (item.id === conversationId && !item.archived && (prompt.trim() || pendingAttachments.length || capturedSnapshot || planDraft.trim() || queueDraft.trim() || steeringDraft.trim())
            && !await confirmAction("Архивировать беседу? Текст черновика сохранится до закрытия приложения. Несохранённые записи плана и выбранные файлы будут убраны.")) return;
        try {
            await invoke("archive_conversation", {conversationId: item.id, archived: !item.archived});
            const items = await refreshConversations();
            clear("archiveConversation");
            if (item.id === conversationId && !item.archived) {
                let nextId = items.find((candidate) => !candidate.archived)?.id;
                if (!nextId) {
                    nextId = await invoke<number>("create_conversation");
                    await refreshConversations();
                }
                await switchConversation(nextId, true);
            }
        } catch (reason) { report("archiveConversation", reason); }
    }

    async function togglePin(item: Conversation) {
        try {
            await invoke("set_conversation_pinned", {conversationId: item.id, pinned: !item.pinned});
            await refreshConversations();
            clear("togglePin");
        } catch (reason) { report("togglePin", reason); }
    }

    async function createProject() {
        try {
            const id = await invoke<number>("create_project");
            await refreshProjects();
            setProjectFilter(id);
            clear("createProject");
        } catch (reason) { report("createProject", reason); }
    }

    async function deleteProjectGroup(group: ProjectGroup) {
        if (!await confirmAction(`Удалить группу «${group.title}»? Проекты и беседы сохранятся, проекты останутся без группы.`)) return;
        try {
            await invoke("delete_project_group", {id: group.id});
            await refreshProjects();
            clear("projectGroups");
        } catch (reason) { report("projectGroups", reason); }
    }

    async function moveProjectToGroup(id: number, groupId: number | null) {
        try {
            await invoke("move_project_to_group", {id, groupId});
            await refreshProjects();
            clear("projectGroups");
        } catch (reason) { report("projectGroups", reason); }
    }

    async function archiveProject(item: Project) {
        try {
            await invoke("archive_project", {id: item.id, archived: !item.archived});
            await refreshProjects();
            if (!item.archived && projectFilter === item.id) setProjectFilter(null);
            clear("archiveProject");
        } catch (reason) { report("archiveProject", reason); }
    }

    async function moveConversation(projectId: number | null, id = conversationId) {
        if (busy || movingProjectRef.current) return;
        if (id === conversationId && (pendingAttachments.length || capturedSnapshot || selectedMaterialIds.length)) {
            report("moveConversation", "Перед сменой проекта уберите вложения, снимок и выбранные материалы из запроса.");
            return;
        }
        movingProjectRef.current = true;
        setMovingProject(true);
        contextRequest.current++;
        setContextPreview(null);
        try {
            await invoke("move_conversation", {conversationId: id, projectId});
            if (id === conversationId && projectId !== conversationProjectId) {
                const previousPrompt = currentPrompt.current;
                const oldKey = `${id}:${conversationProjectId ?? 0}`;
                const newKey = `${id}:${projectId ?? 0}`;
                projectDrafts.current[oldKey] = previousPrompt;
                setPrompt(projectDrafts.current[newKey] ?? "");
                setTransferDraft(previousPrompt.trim() ? {projectId: conversationProjectId, text: previousPrompt} : null);
                setBoardInputSource(null);
                setContextPreview(null);
            }
            await refreshConversations();
            if (id === conversationId) setProjectFilter(projectId ?? 0);
            setProjectPickerOpen(false);
            clear("moveConversation");
        } catch (reason) { report("moveConversation", reason); }
        finally { movingProjectRef.current = false; setMovingProject(false); }
    }

    async function openMaterials() {
        if (conversationProjectId === null) return;
        setMaterialsOpen(true);
        requestAnimationFrame(() => materialsBack.current?.focus());
        await refreshMaterials();
    }

    function closeMaterials() {
        setMaterialsOpen(false);
        requestAnimationFrame(() => materialsTrigger.current?.focus());
    }

    async function refreshMaterials() {
        if (conversationProjectId === null) return;
        const request = ++materialRequest.current;
        setMaterialsLoading(true);
        setFolderPreview(null);
        setMaterialPreview(null);
        const current = () => request === materialRequest.current && conversationId === activeConversation.current && conversationProjectId === activeMaterialProject.current;
        await Promise.all([
            invoke<ProjectMaterial[]>("list_project_materials", {projectId: conversationProjectId})
                .then((items) => { if (current()) { materialListProject.current = conversationProjectId; setProjectMaterials(items); clear("materials"); } })
                .catch((reason) => { if (current()) { setProjectMaterials([]); report("materials", reason); } }),
            invoke<ProjectFolderView | null>("list_project_folder", {projectId: conversationProjectId})
                .then((folder) => { if (current()) { setProjectFolderView(folder); clear("folder"); } })
                .catch((reason) => { if (current()) { setProjectFolderView(null); report("folder", reason); } })
        ]);
        if (current()) setMaterialsLoading(false);
    }

    async function previewMaterial(materialId: number) {
        const request = ++materialRequest.current;
        setMaterialPreview(null);
        try {
            const result = await invoke<PendingAttachment>("preview_project_material", {conversationId, materialId});
            if (request !== materialRequest.current || conversationId !== activeConversation.current || conversationProjectId !== activeMaterialProject.current) return;
            setMaterialPreview(result);
            clear("previewMaterial");
        } catch (reason) { if (request === materialRequest.current) report("previewMaterial", reason); }
    }

    async function addProjectMaterial() {
        if (conversationProjectId === null) return;
        try {
            const attachment = await invoke<PendingAttachment | null>("pick_text_attachment", {allowDuplicate: true});
            if (!attachment) return;
            const material = await invoke<ProjectMaterial>("save_project_material", {projectId: conversationProjectId, attachmentId: attachment.id});
            if (conversationId !== activeConversation.current || conversationProjectId !== activeMaterialProject.current) return;
            materialListProject.current = conversationProjectId;
            setProjectMaterials((items) => [...items.filter((item) => item.id !== material.id), material]);
            setContextPreview(null);
            clear("addProjectMaterial");
        } catch (reason) { report("addProjectMaterial", reason); }
    }

    async function chooseProjectFolder() {
        if (conversationProjectId === null) return;
        try {
            const chosen = await invoke<string | null>("choose_project_folder", {projectId: conversationProjectId});
            if (!chosen) return;
            const folder = await invoke<ProjectFolderView | null>("list_project_folder", {projectId: conversationProjectId});
            if (conversationId !== activeConversation.current || conversationProjectId !== activeMaterialProject.current) return;
            setProjectFolderView(folder);
            setFolderPreview(null);
            clear("chooseProjectFolder");
        } catch (reason) { report("chooseProjectFolder", reason); }
    }

    async function previewProjectFile(relativePath: string) {
        if (conversationProjectId === null) return;
        const request = ++materialRequest.current;
        try {
            setFolderPreview(null);
            const result = await invoke<PendingAttachment>("preview_project_file", {projectId: conversationProjectId, relativePath});
            if (conversationId !== activeConversation.current || conversationProjectId !== activeMaterialProject.current) return;
            if (request !== materialRequest.current) return;
            setFolderPreview(result);
            clear("previewProjectFile");
        } catch (reason) { report("previewProjectFile", reason); }
    }

    async function saveFolderPreview() {
        if (conversationProjectId === null || !folderPreview) return;
        try {
            const material = await invoke<ProjectMaterial>("save_project_folder_material", {
                projectId: conversationProjectId, relativePath: folderPreview.name, expectedSha256: folderPreview.sha256
            });
            if (conversationId !== activeConversation.current || conversationProjectId !== activeMaterialProject.current) return;
            materialListProject.current = conversationProjectId;
            setProjectMaterials((items) => [...items, material]);
            setFolderPreview(null);
            clear("saveFolderPreview");
        } catch (reason) { report("saveFolderPreview", reason); }
    }

    async function createBackup() {
        try {
            await invoke<string>("create_backup");
            setBackups(await invoke<string[]>("list_backups"));
            clear("createBackup", "Резервная копия создана");
        } catch (reason) {
            report("createBackup", reason);
        }
    }

    async function restoreBackup() {
        if (!selectedBackup || busy || movingProjectRef.current || !await confirmAction(`Восстановить копию ${selectedBackup}? Текущая история будет сохранена отдельной копией. Черновики, выбранные файлы и несохранённые записи плана, очереди и уточнений будут убраны.`)) return;
        try {
            await invoke("restore_backup", {name: selectedBackup});
            projectDrafts.current = {};
            setRecoveries([]);
            try { localStorage.removeItem("conversationDrafts"); } catch { /* Session storage is already cleared. */ }
            setPrompt("");
            setTransferDraft(null);
            conversationGeneration.current++;
            discardSnapshot();
            resetScheduledTasks();
            setScheduledDraft(null);
            await Promise.all([refreshScheduledTasks(), refreshScheduledRuns()]);
            const items = await refreshConversations();
            await refreshProjects();
            setProjectFilter(null);
            const nextId = items.some((item) => item.id === conversationId && !item.archived)
                ? conversationId : items.find((item) => !item.archived)?.id ?? items[0]?.id ?? 1;
            boardRequest.current++;
            skillRequest.current++;
            setAgentBoard({plan: [], queue: [], steering: []});
            setAgentSkill(null);
            setPlanDraft(""); setQueueDraft(""); setSteeringDraft(""); setBoardInputSource(null);
            activeConversation.current = nextId;
            setConversationId(nextId);
            await Promise.all([refreshAgentBoard(nextId), refreshAgentSkill(nextId)]);
            await reload(nextId);
            setCatalog(await invoke<ModelCatalog | null>("list_models"));
            setCategories(await invoke<ModelCategory[]>("list_model_categories"));
            setPendingAttachments([]);
            setSelectedArtifactId(null);
            setContextPreview(null);
            setBackups(await invoke<string[]>("list_backups"));
            clear("restoreBackup", "Резервная копия восстановлена");
        } catch (reason) {
            report("restoreBackup", reason);
        }
    }

    async function saveKey() {
        try {
            await invoke("save_key", {key});
            setKey("");
            setKeySaved(true);
            clear("saveKey", "Ключ сохранён. Его действительность ещё не проверена.");
        } catch (reason) { report("saveKey", reason); }
    }

    async function deleteKey() {
        try {
            await invoke("delete_key");
            setKeySaved(false);
            clear("deleteKey", "Ключ удалён");
        } catch (reason) { report("deleteKey", reason); }
    }

    function contextSignature() {
        return JSON.stringify([conversationId, prompt.trim(), pendingAttachments.map((attachment) => attachment.id), selectedMaterialIds, modelSource, modelId, history.active_leaf_id, agentMode, agentSkill?.material_id ?? null, agentSkill?.enabled ?? false, responseStyle, conversationProjectId]);
    }

    async function submitPrompt() {
        if (busy || movingProjectRef.current || dropBusy.current || !promptLength || promptLength > 2000 || !modelId) return;
        if (!contextPreview?.confirmation_id || previewSignature !== contextSignature()) {
            await checkContext();
            return;
        }
        if ((modelSource === "simpleclaw" && modelId !== "local-mock" && !keySaved) || (hasImage && !imageModelSupported)) return;
        await send();
    }

    useEffect(() => {
        const field = promptField.current;
        if (!field) return;
        const resize = () => {
            field.style.height = "auto";
            field.style.height = `${Math.min(field.scrollHeight, 8 * 18 + 8)}px`;
        };
        resize();
        const observer = new ResizeObserver(() => {
            if (field.clientWidth !== width) { width = field.clientWidth; resize(); }
        });
        let width = field.clientWidth;
        observer.observe(field);
        return () => observer.disconnect();
    }, [prompt]);

    function agentScope(preview: ContextPreview) {
        if (!preview.project_search_enabled) return "Доступен только калькулятор.";
        const project = projects.find((item) => item.id === conversationProjectId)?.title ?? "выбранный проект";
        const materials = preview.agent_materials?.map((item) => `${item.name} (версия ${item.version})`) ?? [];
        const area = [preview.agent_folder_name && `папка «${preview.agent_folder_name}»`, ...materials].filter(Boolean).join(", ");
        return `Доступны калькулятор, поиск и чтение в проекте «${project}»${area ? ` · ${area}` : ""}. Найденные фрагменты могут быть отправлены SimpleClaw.`;
    }

    async function send() {
        const value = prompt.trim();
        const signature = contextSignature();
        const request = contextRequest.current;
        if (!value || busy || movingProjectRef.current || !contextPreview?.confirmation_id || previewSignature !== signature) return;
        const scope = agentScope(contextPreview);
        if (agentMode && !await confirmAction(`${contextPreview.model_id} · до трёх платных обращений к SimpleClaw и двух действий. ${scope}`)) return;
        if (scheduledDraft && value === scheduledDraft.prompt && (!agentMode || modelId !== "gpt-oss-20b")) {
            report("send", "Для результата задачи по расписанию выберите агентный режим и модель gpt-oss-20b.");
            return;
        }
        if (movingProjectRef.current || request !== contextRequest.current || currentModelSource.current !== modelSource || currentModel.current !== modelId || signature !== liveContextSignature.current) return;
        const ids = pendingAttachments.map((attachment) => attachment.id);
        const inputSource = boardInputSource?.text === value ? boardInputSource : null;
        if (await runGeneration(generationCommand(modelSource, modelId, false)!, {confirmationId: contextPreview.confirmation_id, prompt: value, attachmentIds: ids, projectMaterialIds: selectedMaterialIds, modelId, agentMode, scheduledRunId: scheduledDraft?.prompt === value ? scheduledDraft.run_id : null}, prompt)) {
            setScheduledDraft(null);
            clear("send");
            if (inputSource) {
                try {
                    await invoke("mark_agent_input_submitted", {conversationId, kind: inputSource.kind, itemId: inputSource.id});
                    setBoardInputSource(null);
                    await refreshAgentBoard();
                } catch (reason) { report("send", reason); }
            }
            setPendingAttachments((current) => current.filter((attachment) => !ids.includes(attachment.id)));
            setSelectedMaterialIds([]);
            setContextPreview(null);
        }
    }

    async function pickAttachment() {
        if (dropBusy.current || pickerBusy.current) return;
        pickerBusy.current = true;
        const generation = conversationGeneration.current;
        try {
            const attachment = await invoke<PendingAttachment | null>("pick_text_attachment");
            if (!attachment) return;
            if (generation !== conversationGeneration.current || conversationId !== activeConversation.current) {
                await invoke("remove_text_attachment", {id: attachment.id});
                return;
            }
            if (attachment) {
                setPendingAttachments((current) => [...current, attachment]);
                setContextPreview(null);
            }
            clear("pickAttachment");
        } catch (reason) {
            report("pickAttachment", reason);
        } finally { pickerBusy.current = false; }
    }

    async function pickImageAttachment() {
        if (dropBusy.current || pickerBusy.current) return;
        pickerBusy.current = true;
        const generation = conversationGeneration.current;
        try {
            const attachment = await invoke<PendingAttachment | null>("pick_image_attachment");
            if (!attachment) return;
            if (attachment) {
                const image = new Image();
                image.src = attachment.preview;
                try { await image.decode(); }
                catch {
                    await invoke("remove_text_attachment", {id: attachment.id});
                    throw new Error("Не удалось декодировать изображение");
                }
                if (image.naturalWidth > 8192 || image.naturalHeight > 8192 || image.naturalWidth * image.naturalHeight > 16_000_000) {
                    await invoke("remove_text_attachment", {id: attachment.id});
                    throw new Error("Изображение превышает локальный предел 16 мегапикселей");
                }
                if (generation !== conversationGeneration.current || conversationId !== activeConversation.current) {
                    await invoke("remove_text_attachment", {id: attachment.id});
                    return;
                }
                setPendingAttachments((current) => [...current, attachment]);
                setContextPreview(null);
            }
            clear("pickImageAttachment");
        } catch (reason) { report("pickImageAttachment", reason); }
        finally { pickerBusy.current = false; }
    }

    function discardSnapshot() {
        snapshotGeneration.current++;
        setCapturedSnapshot(null);
        setCaptureNotice("");
        clear("captureWindowSnapshot");
    }

    async function captureWindowSnapshot() {
        if (capturedSnapshot || choosingWindow) return;
        const generation = snapshotGeneration.current;
        setChoosingWindow(true);
        clear("captureWindowSnapshot");
        setCaptureNotice("");
        try {
            const snapshot = await invoke<CapturedSnapshot | null>("capture_window_snapshot");
            if (generation !== snapshotGeneration.current || conversationId !== activeConversation.current) return;
            if (snapshot) setCapturedSnapshot(snapshot);
            else setCaptureNotice("Снимок не создан. Если вы не отменяли выбор, проверьте разрешение «Запись экрана» в настройках macOS.");
        } catch (reason) {
            if (generation !== snapshotGeneration.current || conversationId !== activeConversation.current) return;
            report("captureWindowSnapshot", reason);
        } finally { setChoosingWindow(false); }
    }

    async function attachCapturedSnapshot() {
        if (dropBusy.current || pickerBusy.current || !capturedSnapshot || pendingAttachments.length + selectedMaterialIds.length >= 5) return;
        const generation = snapshotGeneration.current;
        pickerBusy.current = true;
        try {
            const attachment = await invoke<PendingAttachment>("add_captured_snapshot", {dataUrl: capturedSnapshot.preview});
            if (generation !== snapshotGeneration.current || conversationId !== activeConversation.current) {
                await invoke("remove_text_attachment", {id: attachment.id});
                return;
            }
            setPendingAttachments((current) => [...current, attachment]);
            setCapturedSnapshot(null);
            setContextPreview(null);
            clear("attachCapturedSnapshot");
        } catch (reason) { report("attachCapturedSnapshot", reason); }
        finally { pickerBusy.current = false; }
    }

    async function removeAttachment(id: number) {
        try {
            await invoke("remove_text_attachment", {id});
            setPendingAttachments((current) => current.filter((attachment) => attachment.id !== id));
            setContextPreview(null);
            clear("removeAttachment");
        } catch (reason) {
            report("removeAttachment", reason);
        }
    }

    async function selectBranch(messageId: number) {
        try {
            await invoke("select_branch", {conversationId, messageId});
            await reload();
            setContextPreview(null);
            clear("selectBranch");
        } catch (reason) {
            report("selectBranch", reason);
        }
    }

    async function changeCategory(category: string) {
        try {
            await invoke("set_model_category", {modelId, category});
            setCategories(await invoke<ModelCategory[]>("list_model_categories"));
            clear("changeCategory");
        } catch (reason) {
            report("changeCategory", reason);
        }
    }

    const liveContextSignature = useRef("");
    liveContextSignature.current = contextSignature();
    const previousContextSignature = useRef(liveContextSignature.current);
    useLayoutEffect(() => {
        if (previousContextSignature.current !== liveContextSignature.current) {
            previousContextSignature.current = liveContextSignature.current;
            contextRequest.current++;
            setContextPreview(null);
        }
    });

    async function checkContext() {
        if (!promptLength || promptLength > 2000 || dropBusy.current || contextCheckingRef.current || busy || movingProjectRef.current || !modelId) return;
        contextCheckingRef.current = true;
        setContextChecking(true);
        const request = ++contextRequest.current;
        const signature = contextSignature();
        setContextPreview(null);
        try {
            const ids = pendingAttachments.map((attachment) => attachment.id);
            const materialIds = selectedMaterialIds;
            const preview = await invoke<ContextPreview>("preview_context", {conversationId, prompt, attachmentIds: ids, projectMaterialIds: materialIds, modelId, agentMode, modelSource});
            if (request !== contextRequest.current || signature !== liveContextSignature.current) return;
            setContextPreview(preview);
            setPreviewSignature(signature);
            clear("checkContext");
        } catch (reason) {
            if (request !== contextRequest.current || signature !== liveContextSignature.current) return;
            setContextPreview(null);
            report("checkContext", reason);
        } finally {
            contextCheckingRef.current = false;
            setContextChecking(false);
        }
    }

    useEffect(() => {
        if (!checkAfterSlash.current) return;
        checkAfterSlash.current = false;
        if (prompt.trim() && !busy) void checkContext();
        else promptField.current?.focus();
    }, [prompt]);

    async function copyAnswer(content: string) {
        try {
            await navigator.clipboard.writeText(content);
            notify("Ответ скопирован", "copy-answer", 2000);
        } catch {
            notify("Не удалось скопировать ответ. Выделите текст и скопируйте вручную.", "copy-answer", 6000);
        }
    }

    async function openArtifact(messageId: number, kind: "code" | "html" | "svg", title: string, content: string, trigger: HTMLButtonElement) {
        artifactTrigger.current = trigger;
        try {
            const id = await invoke<number>("create_artifact", {messageId, kind, title, content});
            await reload();
            setSelectedArtifactId(id);
            clear("openArtifact");
        } catch (reason) {
            report("openArtifact", reason);
        }
    }

    async function exportArtifact(id: number) {
        try {
            await invoke("export_artifact", {id});
            clear("exportArtifact");
        } catch (reason) {
            report("exportArtifact", reason);
        }
    }

    function closeArtifact() {
        setSelectedArtifactId(null);
        requestAnimationFrame(() => (artifactTrigger.current?.isConnected ? artifactTrigger.current : promptField.current)?.focus({preventScroll: true}));
    }

    function runCommand(command: string) {
        if (command === "new") {
            void createConversation();
        } else if (command === "search") {
            navigation.setOpen(true);
            requestAnimationFrame(() => chatSearchField.current?.focus());
        } else if (command === "settings") {
            if (navigation.modal) navigation.setOpen(false);
            settingsTrigger.current = paletteTrigger.current;
            setSettingsOpen(true);
        } else if (command === "navigation") {
            navigation.setOpen(!navigation.open);
        } else if (command === "context") {
            if (prompt.trim() && !busy) void checkContext();
            else promptField.current?.focus();
        } else if (command === "attach") {
            requestAnimationFrame(() => void pickAttachment());
        } else if (command === "attach-image") {
            requestAnimationFrame(() => void pickImageAttachment());
        } else if (command === "artifact") {
            const latest = history.artifacts.at(-1);
            if (!latest) { report("runPaletteCommand", "В этой беседе пока нет результатов."); return; }
            artifactTrigger.current = promptField.current;
            setSelectedArtifactId(latest.id);
        }
    }

    const paletteCommands = [
        ...(!busy && !dropLoading ? [{id: "new", label: "Новая беседа", shortcut: "⌘N / Ctrl+N"}] : []),
        {id: "search", label: "Найти беседу"},
        {id: "settings", label: "Настройки", shortcut: "⌘, / Ctrl+,"},
        {id: "navigation", label: "Показать или скрыть навигацию", shortcut: "⌘B / Ctrl+B"},
        ...(!busy && !dropLoading && !contextChecking && modelId && promptLength && promptLength <= 2000 ? [{id: "context", label: "Проверить контекст"}] : []),
        ...(!busy && !dropLoading ? [{id: "attach", label: "Прикрепить текстовый файл"}, {id: "attach-image", label: "Прикрепить изображение"}] : []),
        ...(history.artifacts.length ? [{id: "artifact", label: "Открыть последний результат"}] : []),
    ].filter((command) => command.label.toLocaleLowerCase().includes(paletteQuery.trim().toLocaleLowerCase())).slice(0, paletteQuery.trim() ? undefined : 3);
    const paletteConversations = paletteQuery.trim() ? (paletteMatches.query === paletteQuery.trim() ? paletteMatches.items : []) : recentIds.map((id) => conversations.find((item) => item.id === id && !item.archived)).filter((item): item is Conversation => !!item).slice(0, 10);
    const paletteProjects = paletteQuery.trim() ? projects.filter((item) => !item.archived && item.title.toLocaleLowerCase().includes(paletteQuery.trim().toLocaleLowerCase())) : [];

    function paletteResultKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
        const buttons = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        const index = buttons.indexOf(event.currentTarget);
        if (event.key === "ArrowDown") { event.preventDefault(); buttons[(index + 1) % buttons.length]?.focus(); }
        else if (event.key === "ArrowUp") { event.preventDefault(); if (index === 0) paletteInput.current?.focus(); else buttons[index - 1]?.focus(); }
    }

    function runSlashCommand(command: string, slashRemainder: string) {
        if (command === "new") { void createConversation(slashRemainder); return; }
        if (command === "context") checkAfterSlash.current = true;
        setPrompt(slashRemainder);
        setContextPreview(null);
        if (command !== "context") runCommand(command);
    }

    const byId = new Map(history.messages.map((message) => [message.id, message]));
    const activeIds = new Set<number>();
    for (let id = history.active_leaf_id; id !== null;) {
        const message = byId.get(id);
        if (!message || activeIds.has(id)) break;
        activeIds.add(id);
        id = message.parent_id;
    }
    const modelHint = isMac ? "Выберите SimpleClaw или локальную модель Ollama без ключа." : "Выберите модель для проверки состава запроса.";
    const showingDraft = runningHere || !!draft;
    const visible = history.messages.filter((message) => activeIds.has(message.id) && (!showingDraft || message.status !== "streaming"));
    const image = useImageGeneration({catalog, setCatalog, confirmAction, clear, report});
    const selectedArtifact = history.artifacts.find((artifact) => artifact.id === selectedArtifactId);
    const artifactSide = navigation.viewport >= 48 + (navigation.open && !navigation.modal ? navigation.width : 0) + 560 + 360;
    const selectedConversation = conversations.find((item) => item.id === conversationId);
    const selectedModel = catalog?.models.find((model) => model.id === modelId);
    const hasImage = pendingAttachments.some((attachment) => attachment.mime.startsWith("image/"));
    const imageModelSupported = modelSource === "simpleclaw" && modelId === "gpt-6-luna";
    const selectedCategory = categories.find((item) => item.model_id === modelId);
    function follows(message: Message, ancestorId: number): boolean {
        for (let parentId = message.parent_id; parentId !== null;) {
            if (parentId === ancestorId) return true;
            parentId = byId.get(parentId)?.parent_id ?? null;
        }
        return false;
    }
    function operationErrors(area: ErrorArea, operations?: string[]) {
        return errors.filter((error) => error.area === area && (!operations || operations.some((operation) => error.id.endsWith(`:${operation}`)))).map((error) => <OperationNotice key={error.id} error={error}>
            {area === "connection" && !settingsOpen && <Button type="button" onClick={openConnectionSettings}>Настройки подключения</Button>}
            {area === "catalog" && error.id.endsWith(":catalog") && <>
                {catalog && <p>Доступен сохранённый список от {new Date(catalog.fetched_at * 1000).toLocaleString()}. Цены могли измениться.</p>}
                <Button type="button" onClick={() => void refreshModelCatalog()}>Обновить каталог</Button>
            </>}
            {error.id.endsWith(":categories") && <Button type="button" onClick={() => void invoke<ModelCategory[]>("list_model_categories").then((items) => {
                setCategories(items); clear("categories");
            }).catch((reason) => report("categories", reason))}>Загрузить категории</Button>}
            {error.id.endsWith(":changeCategory") && <p>Выберите категорию ещё раз в сведениях модели.</p>}
            {error.id.endsWith(":history") && <Button type="button" onClick={() => void reload().catch((reason) => report("history", reason))}>Загрузить историю заново</Button>}
        </OperationNotice>);
    }
    const runningTitle = conversations.find((item) => item.id === runningId)?.title ?? "другой беседе";
    const sidebar = <ProjectSidebar runningId={runningId} conversations={conversations} projects={projects} groups={projectGroups} selectedId={conversationId}
        projectFilter={projectFilter} busy={busy} query={conversationSearch} matches={searchMatches} recentIds={recentIds}
        searchRef={chatSearchField} onQuickOpen={(trigger) => { paletteTrigger.current = trigger; setPaletteQuery(""); setPaletteOpen(true); }} onQuery={setConversationSearch} onFilter={(id) => { setProjectFilter(id); setSearchMatches(null); }}
        onSelect={openConversation} onNew={() => void createConversation()} onNewProject={() => void createProject()}
        onNewGroup={(trigger) => { renameTrigger.current = trigger; setRenameTarget({kind: "group", id: 0, title: ""}); }} onDeleteGroup={(group) => void deleteProjectGroup(group)} onMoveProject={(id, groupId) => void moveProjectToGroup(id, groupId)}
        onRename={(target, trigger) => { renameTrigger.current = trigger; setRenameTarget(target); }} onArchive={(item) => void archiveConversation(item)} onPin={(item) => void togglePin(item)}
        onArchiveProject={(item) => void archiveProject(item)} onMove={(id, projectId) => void moveConversation(projectId, id)}>
        {operationErrors("navigation")}
    </ProjectSidebar>;
    return (
        <main className={`app-shell${tasksView || imageView ? " tasks-view-open" : ""}${selectedArtifact && !tasksView && !imageView ? ` with-artifact${artifactSide ? " artifact-side" : ""}` : ""}${navigation.open && !navigation.modal ? " navigation-open" : ""}`}
              style={{"--navigation-width": `${navigation.width}px`} as React.CSSProperties}>
            <nav className="app-dock" aria-label="Разделы приложения">
                <button type="button" className={`dock-button${view === "chat" ? " dock-current" : ""}`} aria-label="Беседы" aria-current={view === "chat" ? "page" : undefined} title="Беседы · ⌘B / Ctrl+B"
                        onClick={(event) => { if (view !== "chat") setTasksView(false); else navigation.setOpen(!navigation.open, event.currentTarget); }}><ShellIcon name="chat"/></button>
                <button type="button" className={`dock-button${tasksView ? " dock-current" : ""}`} aria-label={scheduledTasks.some((task) => task.status === "awaiting_confirmation") ? "Задачи: ожидают подтверждения" : "Задачи"} aria-current={tasksView ? "page" : undefined} title="Задачи" onClick={() => { setTasksView(true); requestAnimationFrame(() => tasksBack.current?.focus()); }}><ShellIcon name="clock"/>{scheduledTasks.some((task) => task.status === "awaiting_confirmation") && <span className="task-indicator" aria-hidden="true"/>}</button>
                <button type="button" className={`dock-button${imageView ? " dock-current" : ""}`} aria-label="Генерация изображений" aria-current={imageView ? "page" : undefined} title="Генерация изображений" onClick={() => { setView("image"); requestAnimationFrame(() => imageBack.current?.focus()); }}><ShellIcon name="image"/></button>
                <button type="button" className="dock-button dock-theme" title="Сменить тему" aria-label="Сменить тему"
                        onClick={() => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark")}>
                    <ShellIcon name="sun"/><ShellIcon name="moon"/>
                </button>
                <button ref={settingsButton} type="button" className="dock-button dock-settings" aria-label="Настройки" title="Настройки · ⌘, / Ctrl+,"
                        onClick={() => setSettingsOpen(true)}><ShellIcon name="settings"/></button>
            </nav>
            {!navigation.modal && navigation.open && <aside className="project-sidebar" aria-label="Навигация">
                <div className="navigation-heading"><strong className="app-brand">AIDC</strong></div>
                {sidebar}
                <div className="navigation-resizer" role="separator" aria-label="Ширина навигации" aria-orientation="vertical" tabIndex={0}
                     aria-valuemin={220} aria-valuemax={320} aria-valuenow={navigation.width}
                     onKeyDown={(event) => {
                         if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                         event.preventDefault(); navigation.resizeWidth(event.key === "Home" ? 220 : event.key === "End" ? 320 : navigation.width + (event.key === "ArrowRight" ? 10 : -10));
                     }} onPointerDown={(event) => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId); }}
                     onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) navigation.resizeWidth(event.clientX - 48); }}
                     onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}/>
            </aside>}
            <Dialog open={navigation.modal && navigation.open} onOpenChange={navigation.setOpen}>
                <DialogContent className="navigation-sheet top-0 left-12 translate-x-0 translate-y-0" aria-describedby={undefined}
                               onOpenAutoFocus={(event) => { event.preventDefault(); chatSearchField.current?.focus(); }}
                               onCloseAutoFocus={(event) => {
                                   event.preventDefault();
                                   if (tasksView) tasksBack.current?.focus();
                                   else if (imageView) imageBack.current?.focus();
                                   else if (focusPromptOnSheetClose.current) promptField.current?.focus();
                                   else navigation.restoreFocus();
                                   focusPromptOnSheetClose.current = false;
                               }}>
                    <div className="navigation-heading"><DialogTitle className="app-brand">AIDC · Беседы</DialogTitle><button type="button" className="navigation-menu" aria-label="Закрыть навигацию" onClick={() => navigation.setOpen(false)}><ShellIcon name="close"/></button></div>
                    {navigation.modal && sidebar}
                    <button type="button" className="secondary-button" onClick={() => { navigation.setOpen(false); setTasksView(true); }}>Задачи{scheduledTasks.some((task) => task.status === "awaiting_confirmation") ? " · ожидают подтверждения" : ""}</button>
                    <button type="button" className="secondary-button" onClick={() => { navigation.setOpen(false); setView("image"); }}>Генерация изображений</button>
                    <button type="button" className="secondary-button sheet-settings" onClick={() => { navigation.setOpen(false); setSettingsOpen(true); }}>Настройки</button>
                </DialogContent>
            </Dialog>
            <Dialog open={renameTarget !== null} onOpenChange={(open) => { if (!open) setRenameTarget(null); }}>
                <DialogContent className="navigation-actions" aria-describedby={undefined} onCloseAutoFocus={(event) => { event.preventDefault(); (renameTrigger.current?.isConnected ? renameTrigger.current : chatSearchField.current ?? navigation.trigger.current)?.focus(); }}>
                    <DialogTitle>{renameTarget?.kind === "group" && renameTarget.id === 0 ? "Создать группу" : `Переименовать ${renameTarget?.kind === "project" ? "проект" : renameTarget?.kind === "group" ? "группу" : "беседу"}`}</DialogTitle>
                    {renameTarget && <form className="rename-form" onSubmit={(event) => { event.preventDefault(); void saveRename(); }}>
                        <label htmlFor="rename-title">Название</label><input id="rename-title" maxLength={80} value={renameTarget.title} onChange={(event) => setRenameTarget({...renameTarget, title: event.target.value})}/>
                        <Button type="submit" disabled={!renameTarget.title.trim()}>Сохранить</Button><Button type="button" onClick={() => setRenameTarget(null)}>Отмена</Button>
                    </form>}
                </DialogContent>
            </Dialog>
            <section ref={chatPanel} className={`chat-panel${draggingFiles ? " file-dragging" : ""}`} aria-label={selectedConversation?.title ?? "Беседа"}>
                {draggingFiles && <div className="file-drop-hint" role="status">Добавить файлы в сообщение</div>}
                <header className="chat-header">
                    <button ref={navigation.trigger} type="button" className="navigation-menu navigation-toggle" aria-label={navigation.open ? "Скрыть навигацию" : scheduledTasks.some((task) => task.status === "awaiting_confirmation") ? "Открыть навигацию: задачи ожидают подтверждения" : "Открыть навигацию"} aria-expanded={navigation.open} title="Навигация · ⌘B / Ctrl+B"
                            onClick={(event) => navigation.setOpen(!navigation.open, event.currentTarget)}><ShellIcon name="panel"/>{scheduledTasks.some((task) => task.status === "awaiting_confirmation") && <span className="compact-task-indicator" aria-hidden="true"/>}</button>
                    <h1>{selectedConversation?.title ?? "Беседа"}</h1>
                    {runningId !== null && !runningHere && <button type="button" className="secondary-button running-chat"
                            title={runningTitle} onClick={() => void openConversation(runningId)}>
                        <span role="status">Идёт ответ в «{runningTitle}»</span> Перейти
                    </button>}
                    {conversationProjectId !== null && <button ref={materialsTrigger} type="button" className="secondary-button" aria-expanded={materialsOpen}
                            onClick={() => materialsOpen ? closeMaterials() : void openMaterials()}>Материалы</button>}
                    <button ref={compactSettingsButton} type="button" className="secondary-button compact-settings"
                            onClick={() => setSettingsOpen(true)}>Настройки</button>
                </header>
                    {materialsOpen && conversationProjectId !== null && <section className="project-materials" aria-label="Материалы проекта">
                        <div className="project-materials-heading"><button ref={materialsBack} type="button" className="secondary-button" onClick={closeMaterials}>Назад к беседе</button><button type="button" className="secondary-button" disabled={materialsLoading || busy} onClick={() => void refreshMaterials()}>Обновить материалы</button></div>
                        <h2>{projects.find((item) => item.id === conversationProjectId)?.title} · Материалы</h2>
                        <p>Выберите версии для следующего запроса. Вместе с вложениями — не больше пяти. Добавление в библиотеку само по себе ничего не отправляет.</p>
                        {operationErrors("attachment")}
                        {materialsLoading && <p role="status">Загрузка материалов…</p>}
                        <div className="project-materials-heading">
                            <h3>Библиотека версий</h3>
                            <button type="button" className="secondary-button" disabled={busy || materialsLoading}
                                    onClick={() => void addProjectMaterial()}>Добавить материал</button>
                        </div>
                        <div className="project-folder-heading">
                            <span>{projectFolderView ? `Папка: ${projectFolderView.folder_name} · только первый уровень · максимум ${projectFolderView.max_entries} элементов, ${Math.round(projectFolderView.max_file_bytes / 1024)} КБ на файл` : "Папка проекта не выбрана"}</span>
                            <button type="button" className="secondary-button" disabled={busy || materialsLoading} onClick={() => void chooseProjectFolder()}>
                                {projectFolderView ? "Сменить папку" : "Выбрать папку"}
                            </button>
                        </div>
                        {projectFolderView?.files.map((file) => <div className="project-folder-file" key={file.relative_path}>
                            <span>{file.relative_path} · {file.size === null ? "размер неизвестен" : `${file.size} Б`}{file.blocked_reason ? ` · ${file.blocked_reason}` : ""}</span>
                            {file.blocked_reason === null && <button type="button" className="secondary-button" disabled={busy || materialsLoading}
                                    onClick={() => void previewProjectFile(file.relative_path)}>Просмотр</button>}
                        </div>)}
                        {projectFolderView && !projectFolderView.files.length && <p>Поддерживаемых файлов в корне папки нет.</p>}
                        {folderPreview && <details open className="folder-preview">
                            <summary>{folderPreview.name} · {folderPreview.size} Б · SHA-256 {folderPreview.sha256}</summary>
                            <pre>{folderPreview.preview}</pre>
                            <button type="button" className="secondary-button" disabled={busy || materialsLoading} onClick={() => void saveFolderPreview()}>
                                Добавить эту версию в материалы
                            </button>
                        </details>}
                        {projectMaterials.map((material) => <div className="project-material" key={material.id}><label>
                            <input type="checkbox" checked={selectedMaterialIds.includes(material.id)} disabled={busy || dropLoading || materialsLoading || (!selectedMaterialIds.includes(material.id) && pendingAttachments.length + selectedMaterialIds.length >= 5)}
                                   onChange={(event) => {
                                       setSelectedMaterialIds((ids) => event.target.checked ? (pendingAttachments.length + ids.length < 5 && !ids.includes(material.id) ? [...ids, material.id] : ids) : ids.filter((id) => id !== material.id));
                                       setContextPreview(null);
                                   }}/>
                            <span>{material.name} · версия {material.version} · {material.size} Б · SHA-256 {material.sha256}</span>
                        </label><button type="button" className="secondary-button" disabled={busy || materialsLoading} onClick={() => void previewMaterial(material.id)}>Просмотр {material.name} · версия {material.version}</button></div>)}
                        {!projectMaterials.length && <p>В проекте пока нет материалов.</p>}
                        {materialPreview && <section className="folder-preview" aria-label="Сохранённая версия">
                            <h3>{materialPreview.name}</h3><p>{materialPreview.size} Б · SHA-256 {materialPreview.sha256}</p>
                            <pre>{materialPreview.preview}</pre>
                        </section>}
                    </section>}
                <div className={`conversation-view${visible.length === 0 && !busy ? " conversation-empty" : ""}`} hidden={materialsOpen}>
                <div className="history" aria-label="История сообщений" role="region" ref={historyRef} onScroll={(event) => {
                    const element = event.currentTarget;
                    historyAtBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 48;
                    setShowNewMessages(!historyAtBottom.current);
                }}>
                    <div className="history-content">
                    {visible.length === 0 && !busy && (
                        <div className="empty-state">
                            <h2>Начните разговор</h2>
                            <p>{modelId ? "Напишите сообщение." : modelHint} История хранится на этом компьютере.</p>
                        </div>
                    )}
                    {visible.map((message) => {
                        const attempt = history.attempts.find((item) => item.assistant_id === message.id);
                        const context = history.contexts.find((item) => item.assistant_id === message.id)?.context;
                        const source = answerSource(attempt?.model_id ?? (context?.model_id === "local-mock" ? "local-mock" : undefined), context?.model_source);
                        const localAttempt = source === "ollama" || source === "mock";
                        return (
                        <article className={`message message-${message.role}`} key={message.id}>
                            <strong>{message.role === "user" ? "Вы" : "Ответ"}</strong>
                            {message.role === "assistant" && message.status === "completed" ?
                                <RenderBoundary key={message.id} sourceText={message.content}><MarkdownMessage content={message.content} messageId={message.id} onArtifact={(id, kind, title, content, trigger) => void openArtifact(id, kind, title, content, trigger)}/></RenderBoundary> :
                                <p>{message.content}</p>}
                            {history.attachments.filter((attachment) => attachment.message_id === message.id).map((attachment) => (
                                <small
                                    key={attachment.sha256 + attachment.name}>{attachment.mime.startsWith("image/") ? "Изображение" : "Файл"}: {attachment.name} · {attachment.size} Б
                                    · SHA-256 {attachment.sha256.slice(0, 12)}…</small>
                            ))}
                            {message.role !== "assistant" && message.status !== "completed" &&
                                <small>{statusLabel[message.status] ?? message.status}</small>}
                            {message.role === "assistant" && <small>
                                Модель: {attempt?.model_id ?? context?.model_id ?? "неизвестна"}
                                {source === "mock" ? " · Исторический тест" : source === "unknown" ? " · Источник неизвестен" : source === "ollama" ? " · Локально · Ollama" : ""}
                                {message.status === "completed" ? " · Завершено" : ` · ${statusLabel[message.status] ?? message.status}`}
                            </small>}
                            {message.role === "assistant" && (message.status === "interrupted" || message.status === "failed" || message.status === "stopped") && <AnswerFailure key={`${message.id}:${message.status}`} assistantId={message.id} status={message.status}
                                    code={attempt?.error_code ?? null} httpStatus={attempt?.http_status ?? null} requestId={attempt?.server_request_id ?? null}
                                    source={source}
                                    ollamaStatus={ollamaStatus} onConnection={() => { setConnectionFailure(`Ответ #${message.id}. Ключ не принят сервером.`); openConnectionSettings(); }} onOllama={() => void refreshOllamaCatalog()}/>}
                            {retryError?.assistantId === message.id && retryError.error.conversation === conversationId && <OperationNotice error={retryError.error}>
                                {retryError.error.area === "connection" && <Button type="button" onClick={() => { setConnectionFailure(retryError.error.message); openConnectionSettings(); }}>Настройки подключения</Button>}
                            </OperationNotice>}
                            {attempt?.agent_run && <AgentSteps run={attempt.agent_run}/>}
                            {message.role === "assistant" && !attempt?.agent_run && (() => {
                                const sources = context?.agent_sources ?? [];
                                const filesRead = context?.agent_files_read ?? [];
                                return filesRead.length > 0 && <details className="agent-sources">
                                    <summary>Папка проекта: прочитано файлов {filesRead.length}, фрагментов передано {sources.length}</summary>
                                    <p>Прочитанные файлы:</p>
                                    <ul>{filesRead.map((file) => <li key={file}>{file}</li>)}</ul>
                                    {sources.length === 0 && <p>Совпадений по запросу нет.</p>}
                                    {sources.map((source, index) => <div key={`${source.relative_path}:${source.line}:${index}`}>
                                        <strong>{source.relative_path}:{source.line}</strong>
                                        <pre>{source.excerpt}</pre>
                                    </div>)}
                                </details>;
                            })()}
                            {message.role === "assistant" && (
                                <div className="branch-actions">
                                    {history.artifacts.filter((artifact) => artifact.message_id === message.id).map((artifact) =>
                                        <button type="button" className="secondary-button artifact-link" key={artifact.id}
                                                onClick={(event) => { artifactTrigger.current = event.currentTarget; setSelectedArtifactId(artifact.id); }}><ShellIcon name="file"/>Artifact #{artifact.id} · {artifact.title}</button>)}
                                    <details className="answer-details">
                                        <summary>Детали ответа</summary>
                                        <p>Источник: {source === "ollama" ? "Локально · Ollama" : source === "mock" ? "Тест · без сети" : source === "cloud" ? "SimpleClaw · платный API" : "Источник неизвестен"}</p>
                                        <p>Модель: {attempt?.model_id ?? context?.model_id ?? "неизвестна"}</p>
                                        <p>Статус суммы: {localAttempt ? "не применяется" : attempt?.usage ? "usage получен; сумма не подтверждена" : context?.model_source === "simpleclaw" ? "списание неизвестно" : "неизвестен"}</p>
                                        <p>HTTP: {attempt?.http_status ?? "неизвестен"}</p>
                                        <p>Код ошибки: {attempt?.error_code ?? (message.status === "completed" ? "нет" : "неизвестен")}</p>
                                        <p>Request ID: {attempt?.server_request_id ?? "неизвестен"}</p>
                                        <p>Response ID: {attempt?.server_response_id ?? "неизвестен"}</p>
                                        <p>Usage сервера: {attempt?.usage ? [
                                            ["Входные токены", attempt.usage.prompt_tokens],
                                            ["Выходные токены", attempt.usage.completion_tokens],
                                            ["Всего токенов", attempt.usage.total_tokens],
                                        ].filter(([, value]) => value !== undefined).map(([label, value]) => `${label}: ${value}`).join(" · ") || "частичные данные" : "неизвестен"}</p>
                                        {!context && <p>Отправленный контекст: неизвестен</p>}
                                        {context && <details>
                                            <summary>Отправленный контекст</summary>
                                            {context.messages.map((part, index) =>
                                                <pre
                                                    key={index}>{part.role} · {part.source_message_id ?? (part.role === "system" ? "система" : "новое сообщение")}{part.attachment_ids.length ? ` · файлы ${part.attachment_ids.join(", ")}` : ""}{"\n"}{part.content}</pre>)}
                                        </details>}
                                        {history.messages.filter((candidate) => candidate.role === "assistant" && follows(candidate, message.id)).length > 0 && <details>
                                            <summary>Продолжения этой ветки</summary>
                                            {history.messages.filter((candidate) => candidate.role === "assistant" && follows(candidate, message.id)).map((candidate) =>
                                                <button type="button" className="secondary-button" key={candidate.id} disabled={busy || activeIds.has(candidate.id)}
                                                        onClick={() => void selectBranch(candidate.id)}>Ответ #{candidate.id}</button>)}
                                        </details>}
                                    </details>
                                    {history.messages.filter((candidate) => candidate.role === "assistant" && candidate.parent_id === message.parent_id).length > 1 && history.messages.filter((candidate) => candidate.role === "assistant" && candidate.parent_id === message.parent_id).map((candidate, index) => (
                                        <button type="button" className="secondary-button" key={candidate.id}
                                                disabled={busy || candidate.id === message.id}
                                                onClick={() => void selectBranch(candidate.id)}>
                                            Ответ {index + 1}{candidate.id === message.id ? " · выбран" : ""}
                                        </button>
                                    ))}
                                    {message.content && <button type="button" className="secondary-button"
                                            onClick={() => void copyAnswer(message.content)}>Копировать ответ</button>}
                                    <button type="button" className="secondary-button" disabled={busy}
                                            onClick={() => {
                                                if (source !== "mock" && source !== "unknown") { void retry(message.id); return; }
                                                const original = history.messages.find((item) => item.id === message.parent_id && item.role === "user");
                                                if (!original || prompt.trim()) { report("send", "Очистите текущий черновик; исходное сообщение должно быть доступно."); return; }
                                                setPrompt(original.content);
                                                setModelId("");
                                                setAgentMode(false);
                                                setContextPreview(null);
                                                notify("Текст перенесён в черновик. Выберите модель и проверьте вложения перед отправкой.", "historical-draft", 8000);
                                                requestAnimationFrame(() => promptField.current?.focus());
                                            }}>{source === "mock" || source === "unknown" ? "Создать черновик" : "Повторить · новый ответ"}
                                    </button>
                                </div>
                            )}
                        </article>
                    ); })}
                    {showingDraft && <article className="message message-assistant"><strong>Ответ</strong>
                        {draft ? <RenderBoundary sourceText={draft}><StreamingMarkdown content={draft}/></RenderBoundary> : <p>Ожидание ответа…</p>}
                        {runningHere ? <small>Модель: {modelId} · Ответ продолжается</small> : <>
                            <small>Загрузка сохранённого ответа не завершена. Проверьте историю. Расход без usage неизвестен.</small>
                            <details><summary>Полученный текст</summary><p>{draft}</p></details>
                        </>}
                        <AgentSteps live={runningHere} run={history.attempts.find((attempt) => history.messages.some((m) => m.id === attempt.assistant_id && m.status === "streaming"))?.agent_run}/>
                    </article>}
                    </div>
                {showNewMessages && <button type="button" className="history-latest secondary-button" onClick={() => {
                    historyAtBottom.current = true;
                    historyRef.current?.scrollTo({top: historyRef.current.scrollHeight});
                    setShowNewMessages(false);
                }}>К новым сообщениям</button>}
                </div>
                <span className="sr-only" role="status">{streamAnnouncement}</span>
                <MessageComposer prompt={prompt} promptLength={promptLength} promptField={promptField} busy={runningHere} dropLoading={dropLoading}
                    conversationProjectId={conversationProjectId} materialsAvailable={materialListProject.current === conversationProjectId}
                    projectMaterials={projectMaterials} pendingAttachments={pendingAttachments} selectedMaterialIds={selectedMaterialIds}
                    onPromptChange={(value) => { setPrompt(value); setBoardInputSource((source) => source && source.text !== value ? null : source); setContextPreview(null); }}
                    onMentionPromptChange={(value) => { setPrompt(value); setContextPreview(null); }}
                    onSelectMaterial={(id) => setSelectedMaterialIds((ids) => ids.includes(id) ? ids : [...ids, id])}
                    onSlashCommand={runSlashCommand} pickAttachment={pickAttachment} pickImageAttachment={pickImageAttachment}
                    openVoice={() => {
                        setVoiceOpen(true);
                        requestAnimationFrame(() => promptField.current?.form?.querySelector<HTMLButtonElement>(".voice-controls button:not(:disabled)")?.focus());
                    }} openSettings={() => setComposerSettingsOpen(true)}
                    choosingWindow={choosingWindow} hasSnapshot={!!capturedSnapshot} isMac={isMac} captureWindowSnapshot={captureWindowSnapshot}
                    submitPrompt={submitPrompt} stop={stop} contextChecking={contextChecking}
                    contextReady={!!contextPreview?.confirmation_id && previewSignature === contextSignature()}
                    actionDisabled={busy || movingProject || contextChecking || dropLoading || !modelId || !promptLength || promptLength > 2000 || (!!contextPreview?.confirmation_id && previewSignature === contextSignature() && ((modelSource === "simpleclaw" && modelId !== "local-mock" && !keySaved) || (hasImage && !imageModelSupported)))}
                    beforeInput={<>
                    {recovery && <div role="status">
                        {recovery.uncertain ? "Не удалось проверить отправку. Сначала сверьтесь с историей." : "Предыдущий запрос не отправлен."}
                        {prompt && " Текст добавится после черновика."}
                        <Button type="button" onClick={() => {
                            setPrompt((current) => current ? `${current}\n${recovery.text}` : recovery.text);
                            setContextPreview(null);
                            setBoardInputSource(null);
                            setRecoveries((items) => items.filter((item) => item !== recovery));
                            promptField.current?.focus();
                        }}>Восстановить запрос</Button>
                        <Button type="button" onClick={() => setRecoveries((items) => items.filter((item) => item !== recovery))}>Убрать</Button>
                    </div>}
                    {operationErrors("attachment")}
                    {dropResults.length > 0 && <div className="file-drop-results" aria-live="polite">{dropResults.map((item, index) => <div key={index}>{item.name}: {item.status}</div>)}</div>}
                    <div className="composer-project">
                        <button type="button" className="secondary-button" disabled={busy || movingProject || !selectedConversation} aria-expanded={projectPickerOpen} onClick={() => { setProjectPickerOpen(!projectPickerOpen); setProjectQuery(""); }}>Проект: {projects.find((project) => project.id === conversationProjectId)?.title ?? "Без проекта"}</button>
                        <Dialog>
                            <DialogTrigger className="secondary-button">План и очередь · {agentBoard.plan.length + agentBoard.queue.length + agentBoard.steering.length}</DialogTrigger>
                            <DialogContent className="agent-board-panel p-4" aria-describedby={undefined} onCloseAutoFocus={(event) => {
                                if (!focusAfterBoardInsert.current) return;
                                event.preventDefault();
                                focusAfterBoardInsert.current = false;
                                promptField.current?.focus();
                            }}>
                                <DialogTitle>План и очередь этой беседы</DialogTitle>
                                {operationErrors("agent", ["agentBoard", "addPlanStep", "completePlanStep", "addBoardInput"])}
                                <p>Локальные записи сохраняются в этой беседе. Использование очереди или уточнения только вставляет текст в черновик; запрос отправится лишь после проверки контекста и нажатия «Отправить».</p>
                                <p>Текст добавляется к текущему черновику. Если превышен предел 2000 символов, сократите черновик.</p>
                                <section>
                                    <h2>План</h2>
                                    <div className="agent-board-entry">
                                        <input value={planDraft} maxLength={200} placeholder="Следующий шаг плана" onChange={(event) => setPlanDraft(event.target.value)}/>
                                        <button type="button" className="secondary-button" disabled={!planDraft.trim()} onClick={() => void addPlanStep()}>Сохранить шаг</button>
                                    </div>
                                    {agentBoard.plan.map((step) => <div className="agent-board-item" key={step.id}>
                                        <span>{step.ordinal + 1}. {step.action} · {step.status === "completed" ? "выполнено" : "ожидает"}</span>
                                        {step.status === "pending" && <button type="button" className="secondary-button" onClick={() => void completePlanStep(step.id)}>Отметить выполненным</button>}
                                    </div>)}
                                    {!agentBoard.plan.length && <p>Шаги ещё не добавлены.</p>}
                                </section>
                                <section>
                                    <h2>Очередь</h2>
                                    <div className="agent-board-entry">
                                        <input value={queueDraft} maxLength={2000} placeholder="Следующая просьба" onChange={(event) => setQueueDraft(event.target.value)}/>
                                        <button type="button" className="secondary-button" disabled={!queueDraft.trim()} onClick={() => void addBoardInput("queue")}>Добавить</button>
                                    </div>
                                    {agentBoard.queue.map((item) => <div className="agent-board-item" key={item.id}>
                                        <span>{item.text} · {item.status === "submitted" ? "отправлено" : "ожидает"}</span>
                                        {item.status === "queued" && <DialogClose className="secondary-button" disabled={!canAppend(item.text)} onClick={() => useBoardInput("queue", item)}>Вставить в черновик</DialogClose>}
                                    </div>)}
                                    {!agentBoard.queue.length && <p>Очередь пуста.</p>}
                                </section>
                                <section>
                                    <h2>Уточнения</h2>
                                    <div className="agent-board-entry">
                                        <input value={steeringDraft} maxLength={1000} placeholder="Уточнить направление" onChange={(event) => setSteeringDraft(event.target.value)}/>
                                        <button type="button" className="secondary-button" disabled={!steeringDraft.trim()} onClick={() => void addBoardInput("steering")}>Сохранить уточнение</button>
                                    </div>
                                    {agentBoard.steering.map((item) => <div className="agent-board-item" key={item.id}>
                                        <span>{item.text} · {item.status === "submitted" ? "отправлено" : "ожидает"}</span>
                                        {item.status === "pending" && <DialogClose className="secondary-button" disabled={!canAppend(item.text)} onClick={() => useBoardInput("steering", item)}>Вставить в черновик</DialogClose>}
                                    </div>)}
                                    {!agentBoard.steering.length && <p>Уточнений нет.</p>}
                                </section>
                                <DialogClose className="secondary-button">Закрыть</DialogClose>
                            </DialogContent>
                        </Dialog>
                        {projectPickerOpen && <div className="project-picker">
                            <label>Поиск проекта<input onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} value={projectQuery} onChange={(event) => setProjectQuery(event.target.value)} autoFocus/></label>
                            {[{id: null, title: "Без проекта"}, ...projects.filter((item) => !item.archived)].filter((item) => item.title.toLocaleLowerCase().includes(projectQuery.trim().toLocaleLowerCase())).map((item) => <button type="button" className="secondary-button" key={item.id ?? 0} disabled={movingProject} aria-current={item.id === conversationProjectId ? "true" : undefined} onClick={() => item.id === conversationProjectId ? setProjectPickerOpen(false) : void moveConversation(item.id)}>{item.title}{item.id === conversationProjectId ? " ✓" : ""}</button>)}
                        </div>}
                        {transferDraft && !prompt && <button type="button" className="secondary-button" onClick={() => { setPrompt(transferDraft.text); delete projectDrafts.current[`${conversationId}:${transferDraft.projectId ?? 0}`]; setTransferDraft(null); promptField.current?.focus(); }}>Перенести черновик из прежнего проекта</button>}
                        {operationErrors("navigation", ["moveConversation"])}
                    </div>
                    {(pendingAttachments.length + selectedMaterialIds.length > 0) && <div className="composer-chips" aria-label="Выбранный контекст">
                        {pendingAttachments.slice(0, 2).map((item) => <span key={item.id}><span>{item.name} · {item.mime} · {item.size} Б</span> <button type="button" disabled={busy} aria-label={`Убрать ${item.name}`} onClick={() => void removeAttachment(item.id)}>×</button></span>)}
                        {selectedMaterialIds.slice(0, Math.max(0, 2 - pendingAttachments.length)).map((id) => {
                            const item = projectMaterials.find((material) => material.id === id);
                            return <span key={id}><span>{item?.name ?? "Материал недоступен"} · версия {item?.version} · {item?.size} Б</span> <button type="button" disabled={busy} aria-label={`Убрать ${item?.name ?? "материал"}`} onClick={() => { setSelectedMaterialIds((ids) => ids.filter((value) => value !== id)); setContextPreview(null); }}>×</button></span>;
                        })}
                        <button type="button" className="secondary-button" onClick={() => setComposerSettingsOpen(true)}>{pendingAttachments.length + selectedMaterialIds.length > 2 ? `Ещё ${pendingAttachments.length + selectedMaterialIds.length - 2}` : "Просмотреть / убрать"}</button>
                    </div>}
                    {choosingWindow && <p role="status">Выберите окно для снимка или нажмите Escape.</p>}
                    {captureNotice && <p role="status">{captureNotice}</p>}
                    {!voiceOpen && (recording || voicePreparing || recordedAudio || transcriptionText || transcribing) && <button type="button" className="secondary-button" onClick={() => setVoiceOpen(true)}>Открыть голосовой ввод · {recording ? "идёт запись" : "есть несохранённые данные"}</button>}
                    {!selectedArtifact && operationErrors("artifact")}
                    </>}
                    afterInput={<>
                    {voiceOpen && <section className="voice-input" aria-label="Голосовой ввод">
                        {operationErrors("voice")}
                        <div className="voice-controls">
                            {recording ? <button type="button" className="secondary-button" onClick={stopVoiceRecording}>Остановить запись</button> :
                                <button type="button" className="secondary-button" disabled={busy || transcribing || voicePreparing} onClick={() => void startVoiceRecording()}>Записать голос</button>}
                            {voicePreparation === "microphone" && <>
                                <span role="status">Ожидаем доступ к микрофону. Проверьте системный запрос разрешения.</span>
                                <button type="button" className="secondary-button" onClick={cancelVoicePermission}>Отменить ожидание</button>
                            </>}
                            {recording && <><span role="status">Идёт запись · {Math.floor(recordingSeconds / 60)}:{String(recordingSeconds % 60).padStart(2, "0")} / 10:00</span><button type="button" className="secondary-button" onClick={cancelVoiceRecording}>Отменить запись</button></>}
            {recordedAudio && <span>Запись: {recordedAudio.seconds.toFixed(1)} с · {(recordedAudio.base64.length * 0.75 / 1024).toFixed(0)} КБ</span>}
                        </div>
                        {transcriptionModels.length > 0 && <>
                            <div className="voice-controls">
                                <label htmlFor="transcription-model">Распознавание</label>
                                <select id="transcription-model" value={selectedTranscriptionModel?.id ?? ""} onChange={(event) => setTranscriptionModelId(event.target.value)}>
                                    {transcriptionModels.map((model) => <option key={model.id} value={model.id}>{model.name} · {model.audio_rubles_per_minute} ₽/мин</option>)}
                                </select>
                                <button type="button" className="secondary-button" disabled={!recordedAudio || voicePreparing || recording || transcribing || !keySaved || !selectedTranscriptionModel || uncertainTranscription === recordedAudio?.id} onClick={() => void transcribeVoice()}>
                                    {transcribing ? "Распознавание…" : "Распознать"}
                                </button>
                            </div>
                            <small>SimpleClaw · тариф из <a href="https://simple-claw.ru/docs/provider-api" target="_blank" rel="noreferrer">Provider API</a>, каталог от {catalog ? new Date(catalog.fetched_at * 1000).toLocaleString() : "неизвестной даты"}. Сначала покажем оценку и запросим подтверждение. Аудио временно хранится в памяти этого окна.</small>
                        </>}
                        {!transcriptionModels.length && <small>Нет моделей распознавания с опубликованным тарифом.</small>}
                        {recordedAudio && <button type="button" className="secondary-button" disabled={transcribing} onClick={() => setRecordedAudio(null)}>Удалить запись</button>}
                        {transcriptionAvailable && <div className="transcription-result">
                            <label htmlFor="transcription-text">Распознанный текст — проверьте и исправьте</label>
                            <textarea id="transcription-text" value={transcriptionText} maxLength={2000} onChange={(event) => setTranscriptionText(event.target.value)}/>
                            <button type="button" className="secondary-button" disabled={!transcriptionText.trim() || !canAppend(transcriptionText.trim())} onClick={() => {
                                setPrompt((current) => current ? `${current}\n${transcriptionText.trim()}` : transcriptionText.trim());
                                setContextPreview(null);
                                setTranscriptionText("");
                                setTranscriptionAvailable(false);
                                promptField.current?.focus();
                            }}>Вставить в сообщение</button>
                        </div>}
                    <button type="button" className="secondary-button" onClick={() => setVoiceOpen(false)}>Скрыть голосовой ввод</button>
                    </section>}
                    <div className="attachment-controls">
                        {capturedSnapshot && <div className="snapshot-preview">
                            <img src={capturedSnapshot.preview} alt="Предпросмотр снимка окна"/>
                            <div><strong>Снимок пока не прикреплён</strong>
                                <small>{capturedSnapshot.size} Б · SHA-256 {capturedSnapshot.sha256.slice(0, 12)}…</small>
                                <div className="actions">
                                    <button type="button" disabled={busy || pendingAttachments.length + selectedMaterialIds.length >= 5} onClick={() => void attachCapturedSnapshot()}>Прикрепить снимок</button>
                                    <button type="button" className="secondary-button" onClick={() => setCapturedSnapshot(null)}>Удалить снимок</button>
                                </div>
                            </div>
                        </div>}
                        {pendingAttachments.map((attachment) => (
                            <div className="attachment-item" key={attachment.id}>
                                <span title={attachment.name}>{attachment.name} · {attachment.size} Б · SHA-256 {attachment.sha256.slice(0, 12)}…</span>
                                <button type="button" className="secondary-button" disabled={busy}
                                        onClick={() => void removeAttachment(attachment.id)}>Убрать
                                </button>
                                {attachment.mime.startsWith("image/") ? <img className="image-attachment-preview" src={attachment.preview} alt={attachment.name}/> : <details>
                                    <summary>Содержимое</summary>
                                    <pre>{attachment.preview}</pre>
                                </details>}
                            </div>
                        ))}
                    </div>
                    {composerSettingsOpen && <section className="composer-extra" aria-label="Дополнительные настройки">
                    <button autoFocus type="button" className="secondary-button" onClick={() => setComposerSettingsOpen(false)}>Скрыть дополнительные настройки</button>
                    {conversationProjectId !== null && <div className="agent-skill-picker">
                            {operationErrors("agent", ["agentSkill", "saveAgentSkill"])}
                            <h3>Локальный навык</h3>
                            <p>Выберите Markdown-материал этого проекта. Инструкция попадёт только в агентный запрос после явного включения; навык не добавляет доступ к файлам, командам или сети.</p>
                            <label htmlFor="agent-skill-source">Источник</label>
                            <select id="agent-skill-source" value={agentSkill?.material_id ?? ""} disabled={busy}
                                    onChange={(event) => void saveAgentSkill(event.target.value ? Number(event.target.value) : null, false)}>
                                <option value="">Не выбран</option>
                                {eligibleSkills.map((material) => <option key={material.id} value={material.id}>{material.name} · версия {material.version}</option>)}
                            </select>
                            <label className="agent-skill-toggle">
                                <input type="checkbox" checked={agentSkill?.enabled ?? false} disabled={busy || !agentSkill}
                                       onChange={(event) => agentSkill && void saveAgentSkill(agentSkill.material_id, event.target.checked)}/>
                                Включить этот навык для агентных запросов
                            </label>
                            {agentSkill && <details>
                                <summary>{agentSkill.name} · версия {agentSkill.version} · {agentSkill.size} Б · SHA-256 {agentSkill.sha256}</summary>
                                <pre>{agentSkill.instructions}</pre>
                            </details>}
                            {!eligibleSkills.length && <small>В библиотеке проекта нет Markdown-файлов до 16 КиБ.</small>}
                    </div>}
                            <small>Агент может выполнить два действия. Одно подтверждение разрешает до трёх платных обращений к модели.</small>
                    {selectedMaterialIds.map((id) => { const item = projectMaterials.find((material) => material.id === id); return <div key={id}>
                        <span>{item?.name ?? "Материал недоступен"} · версия {item?.version} · {item?.size} Б</span>
                        <button type="button" disabled={busy} aria-label={`Убрать ${item?.name ?? "материал"} · версия ${item?.version ?? id}`} onClick={() => { setSelectedMaterialIds((ids) => ids.filter((value) => value !== id)); setContextPreview(null); }}>Убрать</button>
                    </div>; })}
                    {selectedMaterialIds.length > 0 && <button type="button" onClick={() => void openMaterials()}>Просмотреть выбранные версии</button>}
                    </section>}
                    {operationErrors("send")}
                    {!settingsOpen && operationErrors("connection")}
                    {!modelId && visible.length > 0 && <p role="status">{modelHint}</p>}
                    {hasImage && !imageModelSupported && <p role="alert">{modelSource === "ollama" ? "Изображения в Ollama пока не поддерживаются. Удалите изображение из запроса." : "Изображения поддерживаются только для gpt-6-luna по документации SimpleClaw. Выберите эту модель или удалите изображение."}</p>}
                    {modelSource === "simpleclaw" && modelId && modelId !== "local-mock" && !keySaved && <p role="alert">Для SimpleClaw нужен API-ключ. <Button type="button" onClick={openConnectionSettings}>Настройки подключения</Button></p>}
                    {agentMode && <span className="agent-mode-chip">Агент · калькулятор{conversationProjectId !== null ? ", поиск и чтение в выбранной области" : ""}</span>}
                    {modelSource === "simpleclaw" && operationErrors("catalog")}
                    </>}
                    summary={contextPreview && previewSignature === contextSignature() && <div className="composer-summary">
                        <Dialog>
                            <DialogTrigger className="secondary-button">Состав запроса</DialogTrigger>
                            <DialogContent className="context-preview p-4" aria-describedby={undefined}>
                                <DialogTitle>Состав запроса</DialogTitle>
                                {agentMode && <p>{agentScope(contextPreview)}</p>}
                                <p>{contextPreview.model_id} · стиль: {{concise: "кратко", balanced: "сбалансированно", detailed: "подробно"}[contextPreview.response_style]} · текст {contextPreview.bytes} Б · запрос {contextPreview.request_bytes} Б · пропущено завершённых обменов: {contextPreview.omitted_exchanges}</p>
                                <p>{contextPreview.warning}</p>
                                {contextPreview.agent_skill && <p>В этом снимке включён навык «{contextPreview.agent_skill.name}», версия {contextPreview.agent_skill.version}, SHA-256 {contextPreview.agent_skill.sha256}. Текст инструкции показан ниже в составе сообщений.</p>}
                                {contextPreview.messages.map((part, index) => <pre
                                    key={index}>{part.role} · {part.source_message_id ?? "новое сообщение или система"} · вложения: {part.attachment_ids.join(", ") || "нет"}{"\n"}{part.content}</pre>)}
                                <DialogClose className="secondary-button">Закрыть</DialogClose>
                            </DialogContent>
                        </Dialog>
                        <span role="status">
                            {contextPreview.model_source === "simpleclaw" && contextPreview.model_id !== "local-mock" ? "Точная стоимость неизвестна" : "Без оплаты SimpleClaw"}
                            {pendingAttachments.length + selectedMaterialIds.length > 0 && ` · Вложений ${pendingAttachments.length + selectedMaterialIds.length}`}
                            {contextPreview.omitted_exchanges > 0 && ` · История сокращена на ${formatExchangeCount(contextPreview.omitted_exchanges)}`}
                            {agentMode && " · До трёх платных обращений"}
                            {contextPreview.agent_skill && " · Навык включён"}
                        </span>
                    </div>}
                    tools={<>
                        <div className="composer-model">
                            <ModelPicker models={catalog?.models ?? []} categories={categories} value={modelId} source={modelSource} ollamaModels={ollamaModels} ollamaStatus={ollamaStatus} onRefreshOllama={() => void refreshOllamaCatalog()} disabled={busy}
                                         fetchedAt={catalog?.fetched_at ?? null} catalogFailed={errors.some((error) => error.area === "catalog")} onRefreshCatalog={() => void refreshModelCatalog()}
                                         onChange={(id, source) => { setModelSource(source); setModelId(id); try { localStorage.setItem("model.source", source); localStorage.setItem("model.id", id); } catch { /* Selection still works for this session. */ } if (source === "ollama" || id !== "gpt-oss-20b") setAgentMode(false); setContextPreview(null); }}/>
                            {modelId && <span className="composer-route">{modelSource === "ollama" ? "Локально · Ollama" : modelId === "local-mock" ? "Тест · без сети" : "SimpleClaw · платный API"}</span>}
                        </div>
                        <select aria-label="Режим следующего запроса" value={agentMode ? "agent" : "chat"} disabled={busy} onChange={(event) => { setAgentMode(event.target.value === "agent"); setContextPreview(null); }}>
                            <option value="chat">Чат</option>
                            <option value="agent" disabled={modelSource === "ollama" || modelId !== "gpt-oss-20b"}>Агент · только gpt-oss-20b</option>
                        </select>
                        <Dialog>
                            <DialogTrigger className="secondary-button">О модели</DialogTrigger>
                            <DialogContent className="model-details p-4" aria-describedby={undefined}>
                                <DialogTitle>О модели{modelId && ` · ${modelId}`}</DialogTitle>
                                {modelSource === "simpleclaw" && <p>{catalog ? `Каталог: ${new Date(catalog.fetched_at * 1000).toLocaleString()}` : "Каталог ещё не загружен"}</p>}
                                {modelSource === "ollama" && <p>Источник: Локально · Ollama. Сообщения обрабатываются на этом компьютере.</p>}
                                {modelSource === "simpleclaw" && modelId !== "local-mock" && <>
                                    <p>Цена: {selectedModel?.input_rubles_per_million ?? "неизвестна"} ₽/млн входных; {selectedModel?.output_rubles_per_million ?? "неизвестна"} ₽/млн выходных. Источник и дата каталога: <a href="https://simple-claw.ru/docs/provider-api" target="_blank" rel="noreferrer">Provider API, GET /v1/models</a>, {catalog ? new Date(catalog.fetched_at * 1000).toLocaleString() : "неизвестны"}.</p>
                                    <p>Окно контекста и токенизатор: неизвестны — каталог их не сообщает. Возможность работы с текстом отдельно для этой модели не подтверждена.</p>
                                    <p>Изображения: пример с gpt-6-luna опубликован в <a href="https://simple-claw.ru/docs/provider-api" target="_blank" rel="noreferrer">документации Provider API</a>, проверено 9 ноября 2026. Для остальных моделей поддержка неизвестна.</p>
                                    <label htmlFor="model-category">Ваша категория модели</label>
                                    <select id="model-category" disabled={!modelId} value={selectedCategory?.category ?? "other"} onChange={(event) => void changeCategory(event.target.value)}>
                                        <option value="other">Остальные</option><option value="thinking">Мышление</option>
                                        <option value="speed">Скорость</option><option value="economy">Экономия</option>
                                    </select>
                                    <p>{selectedCategory ? `Помечено вами: ${new Date(selectedCategory.updated_at * 1000).toLocaleString()}. ` : ""}Свойства модели не проверены.</p>
                                </>}
                                <DialogClose className="secondary-button">Закрыть</DialogClose>
                            </DialogContent>
                        </Dialog>
                    </>}/>

                </div>
            </section>
            {imageView && <ImageGenerationView image={image} catalog={catalog} backRef={imageBack}
                onBack={() => { setSelectedArtifactId(null); setView("chat"); requestAnimationFrame(() => promptField.current?.focus()); }}
                onRefresh={() => void refreshModelCatalog()} errors={<>{operationErrors("image")}{operationErrors("connection", ["generateImage"])}{operationErrors("catalog")}</>}/>}
            {tasksView && <TasksView tasks={tasks.view} busy={busy} conversations={conversations} selectedConversation={selectedConversation}
                backRef={tasksBack} onBack={() => { setSelectedArtifactId(null); setTasksView(false); requestAnimationFrame(() => promptField.current?.focus()); }}
                onPrepare={prepareScheduledTask} navigationErrors={operationErrors("navigation")} scheduleErrors={operationErrors("schedule")}/>}
            {selectedArtifact && !tasksView && !imageView && <ArtifactPanel artifact={selectedArtifact} versions={history.artifacts}
                                                 onSelect={setSelectedArtifactId} onClose={closeArtifact}
                                                 onExport={(id) => void exportArtifact(id)} side={artifactSide} errorNotice={operationErrors("artifact")}/>}
            <Dialog open={confirmationMessage !== null} onOpenChange={(open) => { if (!open) finishConfirmation(false); }}>
                <DialogContent aria-describedby="confirmation-message" onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    if (confirmationTrigger.current?.isConnected) confirmationTrigger.current.focus();
                }}>
                    <DialogTitle>Подтвердить действие</DialogTitle>
                    <p id="confirmation-message">{confirmationMessage}</p>
                    <button type="button" className="secondary-button" onClick={() => finishConfirmation(false)}>Отмена</button>
                    <button type="button" onClick={() => finishConfirmation(true)}>Подтвердить</button>
                </DialogContent>
            </Dialog>
            <Dialog open={createConversationConfirm} onOpenChange={setCreateConversationConfirm}>
                <DialogContent aria-describedby={undefined} onCloseAutoFocus={(event) => { event.preventDefault(); promptField.current?.focus(); }}>
                    <DialogTitle>Создать беседу?</DialogTitle>
                    <p>Текст черновика сохранится до закрытия приложения. Несохранённые записи плана и выбранные файлы будут убраны.</p>
                    <button type="button" className="secondary-button" onClick={() => setCreateConversationConfirm(false)}>Отмена</button>
                    <button type="button" onClick={() => { setCreateConversationConfirm(false); void createConversation(undefined, true); }}>Создать беседу</button>
                </DialogContent>
            </Dialog>
            <Dialog open={paletteOpen} onOpenChange={setPaletteOpen}>
              <DialogContent className="command-palette" aria-describedby={undefined}
                    onOpenAutoFocus={(event) => { event.preventDefault(); paletteInput.current?.focus(); }}
                    onCloseAutoFocus={(event) => { event.preventDefault(); (paletteTrigger.current?.isConnected ? paletteTrigger.current : promptField.current)?.focus(); }}>
                <DialogTitle id="command-palette-title">Быстрое открытие</DialogTitle>
                <input ref={paletteInput} type="search" aria-label="Поиск бесед, проектов и команд" placeholder="Поиск бесед и проектов…"
                       value={paletteQuery} onChange={(event) => { setPaletteQuery(event.target.value); }}
                       onKeyDown={(event) => {
                           if (event.nativeEvent.isComposing) return;
                           const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(".command-list button:not(:disabled)");
                           if (event.key === "ArrowDown" && buttons?.length) { event.preventDefault(); buttons[0].focus(); }
                           else if (event.key === "Enter" && buttons?.length) { event.preventDefault(); buttons[0].click(); }
                       }}/>
                <div className="command-list">
                    {paletteConversations.map((item) => <button key={`conversation-${item.id}`} type="button" className="secondary-button"
                        onKeyDown={paletteResultKeyDown} onClick={() => { paletteTrigger.current = promptField.current; closePalette(); void openConversation(item.id); }}>Беседа · {item.title}</button>)}
                    {paletteProjects.map((item) => <button key={`project-${item.id}`} type="button" className="secondary-button"
                        onKeyDown={paletteResultKeyDown} onClick={() => { closePalette(); setConversationSearch(""); setSearchMatches(null); setProjectFilter(item.id); setTasksView(false); navigation.setOpen(true); }}>Проект · {item.title}</button>)}
                    {paletteCommands.map((command) => <button key={command.id} type="button" className="secondary-button"
                        onKeyDown={paletteResultKeyDown}
                        onClick={() => { closePalette(); requestAnimationFrame(() => runCommand(command.id)); }}>{command.label}{command.shortcut && <span>{command.shortcut}</span>}</button>)}
                    {!paletteCommands.length && !paletteConversations.length && !paletteProjects.length && <p>Ничего не найдено.</p>}
                </div>
                <p className="palette-hint">↑ ↓ выбрать · Enter открыть · Esc закрыть · ⌘K / Ctrl+K</p>
              </DialogContent>
            </Dialog>
            <Dialog open={replaceVoiceConfirm} onOpenChange={setReplaceVoiceConfirm}>
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>Начать новую запись?</DialogTitle>
                    <p>Текущая запись и распознанный текст будут удалены.</p>
                    <div className="actions"><button type="button" className="secondary-button" onClick={() => setReplaceVoiceConfirm(false)}>Отмена</button>
                        <button type="button" onClick={() => { setReplaceVoiceConfirm(false); void startVoiceRecording(true); }}>Удалить и записать</button></div>
                </DialogContent>
            </Dialog>
            <Dialog open={transcriptionConfirm} onOpenChange={setTranscriptionConfirm}>
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>Отправить запись на распознавание?</DialogTitle>
                    {recordedAudio && selectedTranscriptionModel && <p>SimpleClaw · {selectedTranscriptionModel.name} ({selectedTranscriptionModel.id}) · {recordedAudio.seconds.toFixed(1)} с · {selectedTranscriptionModel.audio_rubles_per_minute} ₽/мин. Оценка с запасом 1 с: {((Math.ceil(recordedAudio.seconds) + 1) / 60 * (selectedTranscriptionModel.audio_rubles_per_minute ?? 0)).toFixed(2)} ₽. Итог может отличаться; автоматического повтора не будет.</p>}
                    <div className="actions"><button type="button" className="secondary-button" onClick={() => setTranscriptionConfirm(false)}>Отмена</button>
                        <button type="button" onClick={() => { setTranscriptionConfirm(false); void transcribeVoice(true); }}>Подтвердить отправку</button></div>
                </DialogContent>
            </Dialog>
            <Dialog open={closeVoiceConfirm} onOpenChange={setCloseVoiceConfirm}>
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>Закрыть приложение?</DialogTitle>
                    <p>Запись и распознанный текст будут потеряны. Если распознавание выполняется, запрос мог быть оплачен.</p>
                    <div className="actions">
                        <button type="button" className="secondary-button" onClick={() => setCloseVoiceConfirm(false)}>Вернуться</button>
                        <button type="button" onClick={() => void getCurrentWindow().destroy()}>Закрыть и потерять данные</button>
                    </div>
                </DialogContent>
            </Dialog>
            <Dialog open={settingsOpen} onOpenChange={(open) => { if (open) setSettingsOpen(true); else closeSettings(); }}>
                <DialogContent className={`settings-content${settingsSection === null ? " w-[min(360px,calc(100%-32px))]" : ""}`} aria-describedby={undefined}
                               onCloseAutoFocus={(event) => {
                                   event.preventDefault();
                                   (settingsTrigger.current?.isConnected && settingsTrigger.current.offsetParent ? settingsTrigger.current : compactSettingsButton.current?.offsetParent ? compactSettingsButton.current : settingsButton.current)?.focus();
                                   settingsTrigger.current = null;
                               }}>
                <header className="settings-header"><DialogTitle className="text-base font-semibold">Настройки</DialogTitle>
                    <Button type="button" onClick={closeSettings}>Закрыть</Button></header>
                <div className={`settings-layout${settingsSection === null ? " settings-list" : " settings-detail"}`}>
                <nav className="settings-section settings-nav" aria-label="Разделы настроек">
                    <Button ref={settingsFirstSection} type="button" autoFocus onClick={() => setSettingsSection("connection")}>Подключение</Button>
                    <Button type="button" onClick={() => setSettingsSection("appearance")}>Внешний вид</Button>
                    <Button type="button" onClick={() => setSettingsSection("response")}>Ответы</Button>
                    <Button type="button" onClick={() => setSettingsSection("data")}>Данные</Button>
                </nav>
                <div className="settings-pane">
                {settingsSection !== null && <div className="settings-section settings-back"><Button type="button" autoFocus onClick={() => { setSettingsSection(null); requestAnimationFrame(() => settingsFirstSection.current?.focus()); }}>Назад к разделам</Button></div>}
                {settingsSection === "connection" && <section className="settings-section" aria-labelledby="connection-title">
                    <h3 id="connection-title">Подключение</h3>
                    {connectionFailure && <p role="alert">{connectionFailure}</p>}
                    {operationErrors("connection")}
                    {operationErrors("catalog", ["catalog"])}
                    <p>Ключ начинается с sc_. Сохранение не проверяет его действительность и соединение с SimpleClaw.</p>
                    <label htmlFor="api-key">Ключ SimpleClaw · {keySaved ? "сохранён" : "не сохранён"}</label>
                    <input id="api-key" type="password" value={key} autoComplete="off"
                           onChange={(event) => setKey(event.target.value)} placeholder="Введите ключ"/>
                    <div className="settings-actions">
                        <Button type="button" disabled={!key.trim() || busy}
                                onClick={() => void saveKey()}>Сохранить ключ</Button>
                        {keySaved && <Button type="button" disabled={busy}
                                             onClick={() => void deleteKey()}>Удалить ключ</Button>}
                    </div>
                </section>}
                {settingsSection === "appearance" && <section className="settings-section" aria-labelledby="appearance-title">
                    <h3 id="appearance-title">Внешний вид</h3>
                    <label htmlFor="theme">Тема</label>
                    <NativeSelect id="theme" value={theme} onChange={(event) => setTheme(event.target.value as Theme)}>
                        <option value="system">Системная</option><option value="light">Светлая</option><option value="dark">Тёмная</option>
                    </NativeSelect>
                </section>}
                {settingsSection === "response" && <section className="settings-section" aria-labelledby="response-style-title">
                    <h3 id="response-style-title">Стиль ответа</h3>
                    <label htmlFor="response-style">Для следующих запросов</label>
                    <NativeSelect id="response-style" value={responseStyle} disabled={busy}
                            onChange={(event) => void updateResponseStyle(event.target.value as ContextPreview["response_style"])}>
                        <option value="concise">Кратко</option><option value="balanced">Сбалансированно</option>
                        <option value="detailed">Подробно</option>
                    </NativeSelect>
                </section>}
                {settingsSection === "data" && <section className="settings-section" aria-labelledby="data-title">
                    <h3 id="data-title">Данные</h3>
                    {operationErrors("data")}
                    <Button type="button" disabled={busy}
                            onClick={() => void createBackup()}>Создать копию</Button>
                    <label htmlFor="backup">Резервные копии</label>
                    <NativeSelect id="backup" value={selectedBackup} onChange={(event) => setSelectedBackup(event.target.value)}>
                        <option value="">Выберите копию</option>
                        {backups.map((name) => <option key={name} value={name}>{name}</option>)}
                    </NativeSelect>
                    <Button type="button" disabled={busy || !selectedBackup}
                            onClick={() => void restoreBackup()}>Восстановить</Button>
                </section>}
                </div>
                </div>
                </DialogContent>
            </Dialog>
        </main>
    );
}
