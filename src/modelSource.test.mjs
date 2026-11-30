import {test} from "node:test";
import assert from "node:assert/strict";
import {answerSource, generationCommand, retryTarget} from "./modelSource.ts";

test("source keeps matching model names out of SimpleClaw for send and retry", () => {
    for (const model of ["same:latest", "local-mock", "gpt-oss-20b"]) {
        assert.equal(generationCommand("ollama", model, false), "start_ollama_generation");
        assert.equal(generationCommand("ollama", model, true), "retry_generation");
    }
    assert.equal(generationCommand("simpleclaw", "same:latest", false), "start_generation");
    assert.equal(generationCommand("simpleclaw", "same:latest", true), "retry_generation");
    assert.equal(generationCommand("simpleclaw", "local-mock", false), null);
    assert.equal(generationCommand("simpleclaw", "local-mock", true), null);
});

test("retry target uses the saved source and model", () => {
    const saved = {model_id: "same:latest"};
    assert.deepEqual(retryTarget(saved, "ollama"), {source: "ollama", model: "same:latest", command: "retry_generation"});
    assert.deepEqual(retryTarget(saved, "simpleclaw"), {source: "simpleclaw", model: "same:latest", command: "retry_generation"});
    assert.equal(retryTarget({model_id: null}, undefined), null);
});

test("answer details identify mock attempts independently of the stored cloud source", () => {
    assert.equal(answerSource("local-mock", "simpleclaw"), "mock");
    assert.equal(answerSource("local-mock", undefined), "mock");
    assert.equal(answerSource("local-mock", "ollama"), "ollama");
    assert.equal(answerSource("gpt-oss-20b", "simpleclaw"), "cloud");
    assert.equal(answerSource(null, undefined), "unknown");
});
