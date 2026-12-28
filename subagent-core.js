'use strict';

// Bounded sub-agent runner for the spawn_agent tool.
//
// The sub-agent gets its own model loop with hard step and time limits, the
// same workspace as the parent run, and a reduced tool list: it can never
// spawn further sub-agents, ask the user questions or edit the parent task
// list. Everything the model needs (callModel) and the workspace (executeTool)
// is injected, so this module stays unit-testable without API keys or a VM.

const SUBAGENT_LIMITS = {
    maxSteps: 8,              // model round-trips, including the final answer
    timeLimitMs: 180000,      // 3 minutes wall clock per sub-agent
    maxToolResultChars: 8000, // tool output kept in the sub-agent's history
    maxSummaryChars: 4000     // summary handed back to the parent model
};

// Excluded from every sub-agent tool list. spawn_agent prevents recursion;
// ask_user/task_* would mutate the parent conversation's UI state.
const SUBAGENT_EXCLUDED_TOOLS = new Set([
    'spawn_agent', 'ask_user', 'task_create', 'task_update'
]);

function buildSubAgentSystemPrompt(name) {
    const safeName = String(name || 'Sub-agent').slice(0, 60);
    return [
        `You are ${safeName}, a focused sub-agent working inside the AETHER assistant.`,
        'Complete the single task you are given and then reply with a short plain-text summary of what you found, made or decided.',
        'You cannot ask the user questions and you cannot start further sub-agents; make sensible decisions yourself and keep going.',
        'Prefer the smallest number of tool calls that finishes the task.',
        'The final reply must be under 300 words and include any important file paths, numbers or conclusions for the main assistant.'
    ].join('\n');
}

// Built-in tools only: MCP connector tools stay with the parent conversation
// (their sessions are per-workspace and user-facing).
function subAgentToolList(tools) {
    return (tools || []).filter(tool => {
        const toolName = tool?.function?.name ?? tool?.name;
        return typeof toolName === 'string'
            && !SUBAGENT_EXCLUDED_TOOLS.has(toolName)
            && !toolName.startsWith('mcp_');
    });
}

function stripThinking(text) {
    return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

// Runs the loop. Resolves with:
//   { status: 'complete' | 'steps_exhausted' | 'time_exhausted' | 'cancelled' | 'model_error',
//     summary, steps, lastError? }
async function runSubAgent({
    task,
    name = 'Sub-agent',
    callModel,
    executeTool,
    tools = [],
    isToolBlocked = () => false,
    signal = null,
    onEvent = null,
    limits = SUBAGENT_LIMITS
} = {}) {
    if (typeof task !== 'string' || !task.trim()) {
        return { status: 'model_error', summary: '', steps: 0, lastError: 'Sub-agent task must be non-empty.' };
    }
    if (typeof callModel !== 'function' || typeof executeTool !== 'function') {
        return { status: 'model_error', summary: '', steps: 0, lastError: 'Sub-agent is not wired to a model or tools.' };
    }
    const allowedTools = subAgentToolList(tools);
    const history = [{ role: 'user', content: task.slice(0, 4000) }];
    const startedAt = Date.now();
    let steps = 0;
    let summary = '';
    const cancelled = () => !!signal?.aborted;

    while (true) {
        if (cancelled()) return { status: 'cancelled', summary, steps };
        steps += 1;
        if (steps > limits.maxSteps) {
            return { status: 'steps_exhausted', summary, steps: steps - 1 };
        }
        if (Date.now() - startedAt > limits.timeLimitMs) {
            return { status: 'time_exhausted', summary, steps: steps - 1 };
        }

        let response;
        try {
            response = await callModel(history, allowedTools);
        } catch (error) {
            if (cancelled()) return { status: 'cancelled', summary, steps: steps - 1 };
            return { status: 'model_error', summary, steps: steps - 1, lastError: error?.message || String(error) };
        }
        if (cancelled()) return { status: 'cancelled', summary, steps: steps - 1 };

        const toolCalls = Array.isArray(response?.toolCalls) ? response.toolCalls : [];
        const visible = stripThinking(response?.content);
        if (visible) summary = visible;

        if (!toolCalls.length) {
            const finalSummary = (visible || 'Sub-agent finished without a summary.').slice(0, limits.maxSummaryChars);
            return { status: 'complete', summary: finalSummary, steps: steps - 1 };
        }

        history.push({
            role: 'assistant',
            content: String(response?.content || '').trim() || null,
            tool_calls: toolCalls
        });

        for (const call of toolCalls) {
            if (cancelled()) return { status: 'cancelled', summary, steps };
            call.id = call.id || `sub-${steps}-${Math.random().toString(36).slice(2, 10)}`;
            const toolName = call.function?.name;
            let toolArgs = {};
            let argError = null;
            try {
                toolArgs = JSON.parse(call.function?.arguments || '{}');
                if (toolArgs && typeof toolArgs === 'object') delete toolArgs.progress_note;
            } catch {
                argError = 'Arguments were not valid JSON.';
            }

            let result;
            if (!toolName || typeof toolName !== 'string') {
                result = { error: 'Tool call was missing a tool name.' };
            } else if (SUBAGENT_EXCLUDED_TOOLS.has(toolName)) {
                // Defense in depth: the tool list already excludes these.
                result = { error: `Sub-agents cannot use ${toolName}.` };
            } else if (isToolBlocked(toolName)) {
                result = { error: 'That tool is turned off in Settings.' };
            } else if (argError) {
                result = { error: argError };
            } else {
                onEvent?.({ type: 'tool_call', tool: toolName, args: toolArgs });
                try {
                    result = await executeTool(toolName, toolArgs);
                } catch (error) {
                    result = { error: error?.message || String(error) };
                }
            }

            let resultJson;
            try {
                resultJson = JSON.stringify(result ?? { error: 'Tool returned nothing.' });
            } catch {
                resultJson = JSON.stringify({ error: 'Tool result could not be serialized.' });
            }
            if (resultJson.length > limits.maxToolResultChars) {
                resultJson = resultJson.slice(0, limits.maxToolResultChars)
                    + `...[truncated ${resultJson.length - limits.maxToolResultChars} chars]`;
            }
            history.push({ role: 'tool', tool_call_id: call.id, content: resultJson });
        }
    }
}

module.exports = {
    SUBAGENT_LIMITS,
    SUBAGENT_EXCLUDED_TOOLS,
    buildSubAgentSystemPrompt,
    subAgentToolList,
    runSubAgent
};
