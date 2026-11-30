export type ModelSource = "simpleclaw" | "ollama";

export function answerSource(modelId: string | null | undefined, savedSource: ModelSource | undefined) {
    if (!modelId) return "unknown";
    if (savedSource === "ollama") return "ollama";
    if (modelId === "local-mock") return "mock";
    return savedSource === "simpleclaw" ? "cloud" : "unknown";
}

export function generationCommand(source: ModelSource, modelId: string, retry: boolean): string | null {
    if (source === "ollama") return retry ? "retry_generation" : "start_ollama_generation";
    if (!modelId || modelId === "local-mock") return null;
    return retry ? "retry_generation" : "start_generation";
}

export function retryTarget(attempt: {model_id: string | null}, savedSource: ModelSource | undefined) {
    if (!savedSource || !attempt.model_id || (savedSource !== "ollama" && attempt.model_id === "local-mock")) return null;
    return {source: savedSource, model: attempt.model_id, command: generationCommand(savedSource, attempt.model_id, true)!};
}
