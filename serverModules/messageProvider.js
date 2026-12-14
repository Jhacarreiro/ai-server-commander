const { execFile } = require('node:child_process');

// Fixed argv only. Conversation data stays on stdin, outside the terminal activity log.
module.exports = function createMessageProvider([executable, ...args]) {
    let active = 0;
    return async function request(payload) {
        if (active >= 2) throw new Error('Messaging provider is busy');
        active++;
        try {
            return await new Promise((resolve, reject) => {
                const fail = () => reject(new Error('Messaging provider unavailable'));
                const child = execFile(executable, args, {
                    shell: false,
                    timeout: 40000,
                    killSignal: 'SIGKILL',
                    maxBuffer: 1024 * 1024,
                    env: { PATH: process.env.PATH, HOME: process.env.HOME }
                }, (error, stdout) => {
                    if (error) return fail();
                    try {
                        const result = JSON.parse(stdout);
                        if (!result || typeof result !== 'object' || Array.isArray(result)) return fail();
                        resolve(result);
                    } catch { fail(); }
                });
                if (!child.stdin) return fail();
                child.stdin.on('error', () => child.kill('SIGKILL'));
                child.stdin.end(JSON.stringify(payload) + '\n');
            });
        } finally {
            active--;
        }
    };
};
