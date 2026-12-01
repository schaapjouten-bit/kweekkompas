const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateOpenAI } = require('../netlify/functions/_shared/lib/openai');
const { createOpenAIPersonal } = require('../scripts/openai-personal.cjs');

test('OpenAI save-test sends each model ID to /v1/responses with json in input and store:false', async () => {
    const oldFetch = global.fetch;
    const calls = [];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kweek-openai-test-'));
    const keyFile = path.join(tmpDir, 'openai.json');

    global.fetch = async (url, options = {}) => {
        const body = JSON.parse(options.body);
        calls.push({ url: String(url), body, auth: options.headers?.Authorization });
        if (body?.text?.format?.type === 'json_object' && !/\bjson\b/i.test(String(body.input || ''))) {
            return Response.json(
                { error: { message: "Input must contain the word 'json' in some form, to use 'text.format' of type 'json_object'.", type: 'invalid_request_error', param: 'input', code: null } },
                { status: 400 }
            );
        }
        return Response.json({
            status: 'completed',
            output: [{ content: [{ type: 'output_text', text: '{"ok":true}' }] }]
        });
    };

    try {
        const personal = createOpenAIPersonal(keyFile, () => {});
        for (const model of ['gpt-5-mini', 'gpt-6-luna']) {
            const result = await personal.handle({}, JSON.stringify({
                action: 'save-test',
                model,
                apiKey: 'sk-test-secret-key-123456'
            }));
            assert.equal(result.keyConfigured, true);
            assert.equal(result.message, `Verbinding geslaagd met ${model}.`);
        }

        assert.equal(calls.length, 2);
        assert.deepEqual(calls.map(c => c.url), ['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/responses']);
        assert.deepEqual(calls.map(c => c.body.model), ['gpt-5-mini', 'gpt-6-luna']);
        for (const call of calls) {
            assert.equal(call.body.store, false);
            assert.equal(call.body.text?.format?.type, 'json_object');
            assert.match(call.body.input, /\bjson\b/i);
        }

        // Also ensure generateOpenAI appends JSON keyword when caller omits it in prompt
        await generateOpenAI({ apiKey: 'sk-test-secret-key-123456', model: 'gpt-5-mini', system: 'Geef JSON.', prompt: 'Plant: Tomaat' });
        assert.match(calls[2].body.input, /\bjson\b/i);
    } finally {
        global.fetch = oldFetch;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('OpenAI HTTP 400 surfaces concrete sanitized error message without leaking API keys', async () => {
    const oldFetch = global.fetch;
    global.fetch = async () => Response.json({
        error: {
            message: 'Invalid request for sk-proj-secret1234567890: unsupported parameter max_output_tokens',
            type: 'invalid_request_error',
            param: 'max_output_tokens',
            code: null
        }
    }, { status: 400 });

    try {
        await assert.rejects(
            () => generateOpenAI({ apiKey: 'sk-proj-secret1234567890', model: 'gpt-5-mini', system: 'sys', prompt: 'json' }),
            err => {
                assert.equal(err.status, 400);
                assert.match(err.message, /HTTP 400/);
                assert.match(err.message, /unsupported parameter max_output_tokens/);
                assert.doesNotMatch(err.message, /sk-proj-secret1234567890/);
                assert.match(err.message, /\[sleutel\]/);
                return true;
            }
        );
    } finally {
        global.fetch = oldFetch;
    }
});
