export type AgentRun = {
    attempt_id: number;
    steps: {step_id: string; tool: string; status: string; result: {
        result?: number;
        matches?: {file: string; line: number; excerpt: string}[];
        text?: string;
        first_line?: number;
        last_line?: number;
        truncated?: boolean;
    } | null}[];
    post_count: number;
};

const tools: Record<string, string> = {search_project: "Поиск по проекту", read_excerpt: "Чтение фрагмента", calculate: "Вычисление"};
const statuses: Record<string, string> = {running: "выполняется", completed: "готово", interrupted: "прервано", failed: "ошибка", stopped: "остановлено"};

export function AgentSteps({run, live = false}: {run?: AgentRun | null; live?: boolean}) {
    if (!run?.steps.length) return null;
    const current = run.steps[run.steps.length - 1];
    return <div className="agent-sources">
        {live && <small role="status">{tools[current.tool] ?? current.tool} · {statuses[current.status] ?? current.status}</small>}
        <details>
            <summary>Действия агента · {run.steps.length}</summary>
            <ol>{run.steps.map((step) => <li key={step.step_id}>
                {tools[step.tool] ?? step.tool} · {statuses[step.status] ?? step.status}
                {step.result?.result !== undefined && <p>Результат · {step.result.result}</p>}
                {step.result?.matches?.length === 0 && <p>Совпадений нет</p>}
                {step.result?.matches?.map((match, index) => <details key={index}>
                    <summary>{match.file} · строка {match.line}</summary><pre>{match.excerpt}</pre>
                </details>)}
                {step.result?.text !== undefined && <details>
                    <summary>Открыть сохранённый фрагмент · строки {step.result.first_line}–{step.result.last_line}</summary>
                    <pre>{step.result.text}</pre>
                    {step.result.truncated && <small>Фрагмент ограничен по размеру.</small>}
                </details>}
            </li>)}</ol>
            <small>Обращений к модели · {run.post_count}</small>
        </details>
    </div>;
}
