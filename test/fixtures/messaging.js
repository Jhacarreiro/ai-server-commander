// An offline process boundary for the messaging tests.
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
if (process.argv.length !== 3 || process.env.PRIVATE_TEST_VALUE) process.exit(2);
fs.appendFileSync(process.argv[2], JSON.stringify(payload) + '\n');
if (payload.text === 'ambiguous') {
    console.error('private error from provider');
    process.exit(1);
}
if (payload.query === 'too large') {
    console.log(JSON.stringify({ messages: ['x'.repeat(1024 * 1024)] }));
} else if (payload.action === 'send') {
    console.log(JSON.stringify({ sent: true, messageId: 'fixture' }));
} else if (payload.action === 'status') {
    console.log(JSON.stringify({ readers: { signal: true, whatsapp: false },
        telegram: { identity: 'primary bot', connected: true } }));
} else {
    console.log(JSON.stringify({ channel: payload.channel, [payload.action === 'list' ? 'chats' : 'messages']: [] }));
}
