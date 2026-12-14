const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const { addOAuthRoutes } = require('../api/oauth');
const auth = require('../serverModules/auth');
const createMessaging = require('../api/messaging');

const command = [process.execPath, path.join(__dirname, 'fixtures/messaging.js')];
const sample = { channel: 'signal', recipient: '+15550102030', text: 'one\n"two" $HOME' };

test('only separately approved OAuth grants expose messaging on the existing MCP endpoint', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-messages-'));
    const trace = path.join(dir, 'requests.jsonl');
    const config = {
        authToken: crypto.randomBytes(32).toString('hex'),
        mcpToken: crypto.randomBytes(32).toString('hex'),
        port: 3000, productionDomain: 'https://commander.example.com',
        messaging: { enabled: true, command: [...command, trace] }
    };
    process.env.OAUTH_STATE_PATH = path.join(dir, 'oauth.json');
    process.env.CONFIG_FILE_PATH = path.join(dir, 'config.json');
    process.env.PRIVATE_TEST_VALUE = 'do not pass server variables to children';
    fs.writeFileSync(process.env.CONFIG_FILE_PATH, JSON.stringify(config));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { validateConfig, configPromise } = require('../serverModules/configHandler');
    await configPromise;
    assert.throws(() => validateConfig({ ...config, messaging: { enabled: true, command: ['relative'] } }));
    const app = express();
    app.use(express.json(), express.urlencoded({ extended: false }), auth(() => {}, config));
    addOAuthRoutes(app, config);
    app.all('/mcp', require('../api/mcp')(config));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const base = 'http://127.0.0.1:' + server.address().port;
    const post = (url, body, headers = {}) => fetch(base + url, {
        method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
    });
    const callback = 'https://example.com/callback';
    const { client_id } = await (await post('/oauth/register', { redirect_uris: [callback] })).json();
    const verifier = crypto.randomBytes(32).toString('base64url');
    const params = {
        client_id, redirect_uri: callback, response_type: 'code', scope: 'terminal',
        code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url')
    };
    const injected = new URLSearchParams({ ...params, message_read: 'yes', message_send: 'yes' });
    const form = await (await fetch(base + '/oauth/authorize?' + injected)).text();
    assert.match(form, /name="message_read"[^>]+type="checkbox"/);
    assert.match(form, /name="message_send"[^>]+type="checkbox"/);
    assert.doesNotMatch(form, /type="hidden" name="message_|checked/);
    async function authorize(permissions) {
        const response = await fetch(base + '/oauth/authorize', {
            method: 'POST', redirect: 'manual',
            body: new URLSearchParams({ ...params, approval_code: config.authToken, ...permissions })
        });
        assert.equal(response.status, 302);
        const code = new URL(response.headers.get('location')).searchParams.get('code');
        return (await post('/oauth/token', {
            grant_type: 'authorization_code', client_id, redirect_uri: callback, code, code_verifier: verifier
        })).json();
    }
    const refresh = async pair => (await post('/oauth/token', {
        client_id, grant_type: 'refresh_token', refresh_token: pair.refresh_token, message_send: 'yes'
    })).json();
    async function rpc(token, method, params) {
        const response = await post('/mcp', { jsonrpc: '2.0', id: 1, method, params }, { Authorization: 'Bearer ' + token });
        assert.equal(response.status, 200);
        return response.json();
    }
    const list = async token => (await rpc(token, 'tools/list')).result.tools.map(tool => tool.name);
    const call = (token, name, args) => rpc(token, 'tools/call', { name, arguments: args });
    const basic = await authorize({});
    const read = await refresh(await authorize({ message_read: 'yes' }));
    const write = await authorize({ message_send: 'yes' });
    const both = await authorize({ message_read: 'yes', message_send: 'yes' });
    for (const token of [config.mcpToken, basic.access_token, (await refresh(basic)).access_token]) {
        assert.deepEqual(await list(token), ['run_terminal_command']);
        assert.equal((await call(token, 'messaging_status', {})).error.code, -32602);
    }
    assert.deepEqual(await list(read.access_token), ['run_terminal_command', 'messaging_status', 'list_chats', 'search_messages']);
    assert.deepEqual(await list(write.access_token), ['run_terminal_command', 'prepare_message', 'send_message']);
    assert.equal((await call(write.access_token, 'search_messages', { channel: 'signal' })).error.code, -32602);
    assert.equal((await call(read.access_token, 'prepare_message', sample)).error.code, -32602);
    const readCall = (name, args) => call(read.access_token, name, args);
    for (const args of [{ channel: 'telegram' }, { channel: 'signal', limit: 26 },
        { channel: 'signal', action: 'send' }, { channel: 'telegram', chat: '42', before: 12 }]) {
        assert.equal((await readCall('search_messages', args)).result.isError, true);
    }
    assert.equal(fs.existsSync(trace), false);
    assert.equal((await readCall('messaging_status', {})).result.structuredContent.readers.whatsapp, false);
    assert.deepEqual((await readCall('list_chats', { channel: 'whatsapp' })).result.structuredContent.chats, []);
    const search = { channel: 'telegram', chat: '42', query: 'example' };
    await readCall('search_messages', JSON.stringify(search));
    const records = () => fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(records().at(-1), { ...search, action: 'search' });
    assert.equal((await readCall('search_messages', { ...search, query: 'too large' })).result.isError, true);

    const preview = (token, draft) => call(token, 'prepare_message', draft);
    const send = (token, draft) => call(token, 'send_message', draft);
    assert.equal((await preview(write.access_token, { ...sample, recipient: '-2' })).result.isError, true);
    const draft = (await preview(write.access_token, sample)).result.structuredContent;
    assert.equal(draft.sent, false);
    assert.equal(draft.text, sample.text);
    const confirmed = { ...sample, confirmationId: draft.confirmationId, confirmed: true };
    for (const change of [{ text: 'edited' }, { channel: 'whatsapp' }, { confirmed: false },
        { recipient: '+15550102031' }, { confirmed: 'yes' }]) {
        assert.equal((await send(write.access_token, { ...confirmed, ...change })).result.isError, true);
    }
    assert.equal((await send(both.access_token, confirmed)).result.isError, true);
    assert.equal(records().some(r => r.action === 'send'), false);
    const rotated = (await refresh(write)).access_token;
    const race = await Promise.all([send(rotated, confirmed), send(rotated, confirmed)]);
    assert.equal(race.filter(r => r.result.structuredContent?.sent).length, 1);
    assert.equal(race.filter(r => r.result.isError).length, 1);
    assert.deepEqual(records().filter(r => r.action === 'send'), [{
        ...sample, action: 'send', confirmed: true, operationId: draft.confirmationId
    }]);
    for (const data of [{ ...sample, channel: 'whatsapp' }, { channel: 'telegram', recipient: '42', text: 'example' }]) {
        const { confirmationId } = (await preview(rotated, data)).result.structuredContent;
        const receipt = await send(rotated, { ...data, confirmationId, confirmed: true });
        assert.equal(receipt.result.structuredContent.messageId, 'fixture');
    }
    const uncertain = { ...sample, text: 'ambiguous' };
    const { confirmationId } = (await preview(rotated, uncertain)).result.structuredContent;
    for (let i = 0; i < 2; i++) {
        const outcome = await send(rotated, { ...uncertain, confirmationId, confirmed: true });
        assert.equal(outcome.result.isError, true);
        assert.doesNotMatch(JSON.stringify(outcome), /private error/);
    }
    assert.equal(records().filter(r => r.text === 'ambiguous').length, 1);
    assert.doesNotMatch(fs.readFileSync(process.env.OAUTH_STATE_PATH, 'utf8'), /ambiguous|confirmationId/);
});

test('expired drafts and restarts fail closed even with both permissions', async t => {
    const grant = { grantId: crypto.randomUUID(), read: true, send: true };
    const config = { enabled: true, command };
    assert.deepEqual(createMessaging({ enabled: false }).tools(grant), []);
    const messaging = createMessaging(config);
    let time = Date.now();
    t.mock.method(Date, 'now', () => time);
    const { confirmationId } = (await messaging.call(grant, 'prepare_message', sample)).structuredContent;
    const args = { ...sample, confirmationId, confirmed: true };
    const attempt = service => service.call(grant, 'send_message', args);
    assert.match((await attempt(createMessaging(config))).content[0].text, /missing/);
    time += 300000;
    assert.match((await attempt(messaging)).content[0].text, /expired/);
});
