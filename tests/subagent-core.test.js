'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    runSubAgent,
    subAgentToolList,
    SUBAGENT_EXCLUDED_TOOLS,
    SUBAGENT_LIMITS,
    buildSubAgentSystemPrompt
} = require('../subagent-core');

function call(args) {
    return { function: { name: args.name, arguments: JSON.stringify(args.args || {}) } };
}

test('sub-agent tool list excludes recursion, ask_user, task tools and MCP connectors', () => {
    const tools = [
        { function: { name: 'read_file' } },
        { function: { name: 'write_file' } },
        { function: { name: 'spawn_agent' } },
        { function: { name: 'ask_user' } },
        { function: { name: 'task_create' } },
        { function: { name: 'task_update' } },
        { function: { name: 'mcp_weather_get' } },
        { type: 'function', function: { name: 'run_command' } },
        { function: { name: undefined } },
        'garbage'
    ];
    const names = subAgentToolList(tools).map(t => t.function.name);
    assert.deepEqual(names.sort(), ['read_file', 'run_command', 'write_file']);
    for (const excluded of SUBAGENT_EXCLUDED_TOOLS) assert.ok(!names.includes(excluded));
});

test('runSubAgent finishes with a summary when the model just answers', async () => {
    const calls = [];
    const result = await runSubAgent({
        task: 'check the thing',
        callModel: async history => {
            calls.push(history);
            return { content: 'All good, 3 files verified.', toolCalls: [] };
        },
        executeTool: async () => { throw new Error('should not run tools'); },
        tools: [{ function: { name: 'read_file' } }]
    });
    assert.equal(result.status, 'complete');
    assert.equal(result.summary, 'All good, 3 files verified.');
    assert.equal(result.steps, 0);
    assert.equal(calls[0][0].role, 'user');
    assert.equal(calls[0][0].content, 'check the thing');
});

test('runSubAgent runs its own loop with tools, events and history', async () => {
    const modelCalls = [];
    const executed = [];
    const events = [];
    const result = await runSubAgent({
        task: 'count files',
        name: 'Counter',
        callModel: async (history, allowedTools) => {
            modelCalls.push({ history: history.map(m => ({ ...m })), allowedTools });
            if (modelCalls.length === 1) {
                return {
                    content: '',
                    toolCalls: [call({ name: 'run_command', args: { command: 'ls | wc -l', description: 'count files', progress_note: 'counting' } })]
                };
            }
            return { content: 'There are 4 files.', toolCalls: [] };
        },
        executeTool: async (toolName, toolArgs) => {
            executed.push({ toolName, toolArgs });
            return { stdout: '4', exit_code: 0 };
        },
        tools: [{ function: { name: 'run_command' } }, { function: { name: 'spawn_agent' } }],
        onEvent: e => events.push(e)
    });
    assert.equal(result.status, 'complete');
    assert.equal(result.summary, 'There are 4 files.');
    assert.deepEqual(executed, [{ toolName: 'run_command', toolArgs: { command: 'ls | wc -l', description: 'count files' } }]);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'tool_call');
    assert.equal(events[0].tool, 'run_command');
    // progress_note was stripped; the tool result is in the sub-agent history for the second call.
    const second = modelCalls[1].history;
    assert.equal(second[1].role, 'assistant');
    assert.equal(second[2].role, 'tool');
    assert.equal(JSON.parse(second[2].content).stdout, '4');
    // The sub-agent tool list it was handed excludes spawn_agent.
    assert.ok(modelCalls[0].allowedTools.every(t => t.function.name !== 'spawn_agent'));
});

test('runSubAgent enforces the step limit when the model never stops calling tools', async () => {
    let modelCalls = 0;
    const result = await runSubAgent({
        task: 'loop forever',
        callModel: async () => {
            modelCalls++;
            return { content: '', toolCalls: [call({ name: 'run_command', args: { command: 'true', description: 'x' } })] };
        },
        executeTool: async () => ({ exit_code: 0 }),
        tools: [{ function: { name: 'run_command' } }],
        limits: { ...SUBAGENT_LIMITS, maxSteps: 3 }
    });
    assert.equal(result.status, 'steps_exhausted');
    assert.equal(modelCalls, 3);
    assert.equal(result.steps, 3);
});

test('runSubAgent enforces the time limit', async () => {
    const result = await runSubAgent({
        task: 'too slow',
        callModel: async () => ({ content: '', toolCalls: [call({ name: 'run_command', args: { command: 'sleep 1', description: 'x' } })] }),
        executeTool: async () => ({ exit_code: 0 }),
        tools: [{ function: { name: 'run_command' } }],
        limits: { ...SUBAGENT_LIMITS, timeLimitMs: -1 }
    });
    assert.equal(result.status, 'time_exhausted');
});

test('runSubAgent stops when the signal is aborted, even mid-tool', async () => {
    const controller = new AbortController();
    const result = await runSubAgent({
        task: 'cancellable',
        signal: controller.signal,
        callModel: async () => ({ content: '', toolCalls: [call({ name: 'run_command', args: { command: 'sleep 60', description: 'x' } })] }),
        executeTool: async () => {
            controller.abort();
            return { exit_code: 0 };
        },
        tools: [{ function: { name: 'run_command' } }]
    });
    assert.equal(result.status, 'cancelled');
    assert.ok(!('summary' in result) || typeof result.summary === 'string');
});

test('runSubAgent refuses recursion and blocked tools, and reports bad JSON', async () => {
    const results = [];
    let modelCalls = 0;
    const result = await runSubAgent({
        task: 'try everything',
        isToolBlocked: name => name === 'web_search',
        callModel: async () => {
            modelCalls++;
            if (modelCalls === 1) {
                return {
                    content: '',
                    toolCalls: [
                        call({ name: 'spawn_agent', args: { task: 'nested' } }),
                        call({ name: 'web_search', args: { query: 'x' } }),
                        { function: { name: 'run_command', arguments: '{not json' } }
                    ]
                };
            }
            return { content: 'done', toolCalls: [] };
        },
        executeTool: async (toolName, toolArgs) => {
            results.push({ toolName, toolArgs });
            return { ok: true };
        },
        tools: [{ function: { name: 'run_command' } }, { function: { name: 'spawn_agent' } }]
    });
    assert.equal(result.status, 'complete');
    assert.equal(result.summary, 'done');
    assert.equal(results.length, 0, 'excluded and blocked tools never execute');
    assert.equal(modelCalls, 2);
    const result2 = await runSubAgent({
        task: 'bad json only',
        callModel: async () => {
            return { content: '', toolCalls: [{ function: { name: 'run_command', arguments: '{oops' } }] };
        },
        executeTool: async () => { throw new Error('must not be called'); },
        tools: [{ function: { name: 'run_command' } }],
        limits: { ...SUBAGENT_LIMITS, maxSteps: 2 }
    });
    assert.ok(['steps_exhausted', 'complete'].includes(result2.status));
});

test('runSubAgent model error surfaces as model_error, not a crash', async () => {
    const result = await runSubAgent({
        task: 'boom',
        callModel: async () => { throw new Error('provider down'); },
        executeTool: async () => ({}),
        tools: []
    });
    assert.equal(result.status, 'model_error');
    assert.equal(result.lastError, 'provider down');
});

test('runSubAgent caps the summary and requires a task', async () => {
    const result = await runSubAgent({
        task: 'x',
        callModel: async () => ({ content: 'z'.repeat(10000), toolCalls: [] }),
        executeTool: async () => ({}),
        tools: []
    });
    assert.equal(result.summary.length, SUBAGENT_LIMITS.maxSummaryChars);

    const empty = await runSubAgent({ task: '   ', callModel: async () => ({}), executeTool: async () => ({}) });
    assert.equal(empty.status, 'model_error');
    assert.match(empty.lastError, /non-empty/);

    const unwired = await runSubAgent({});
    assert.equal(unwired.status, 'model_error');
});

test('buildSubAgentSystemPrompt mentions the boundaries', () => {
    const prompt = buildSubAgentSystemPrompt('Researcher');
    assert.match(prompt, /Researcher/);
    assert.match(prompt, /cannot ask the user/i);
    assert.match(prompt, /cannot start further sub-agents/i);
});
