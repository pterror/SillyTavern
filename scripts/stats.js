#!/usr/bin/env node

const TOP_N = 10;

function getArg(args, name, fallback) {
    const index = args.indexOf(`--${name}`);
    return index !== -1 && args[index + 1] !== undefined ? args[index + 1] : fallback;
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex++;
    }
    return `${value.toFixed(unitIndex === 0 ? 0 : 2)} ${units[unitIndex]}`;
}

function formatDate(epochMs) {
    if (!epochMs) return '(never)';
    return new Date(epochMs).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

function line(label, value, labelWidth = 28) {
    return `  ${label.padEnd(labelWidth)} ${value}`;
}

function heading(title) {
    console.log('');
    console.log(title);
    console.log('-'.repeat(title.length));
}

function table(headers, rows) {
    const widths = headers.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i] ?? '').length)));
    const renderRow = (cells) => '  ' + cells.map((c, i) => String(c).padEnd(widths[i])).join('  ');
    console.log(renderRow(headers));
    console.log('  ' + widths.map(w => '-'.repeat(w)).join('  '));
    for (const row of rows) {
        console.log(renderRow(row));
    }
}

/**
 * @param {string} base
 */
async function openSession(base) {
    const res = await fetch(`${base}/csrf-token`);
    if (!res.ok) throw new Error(`${base}/csrf-token answered ${res.status}`);
    const { token } = await res.json();
    const cookie = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    return { base, token, cookie };
}

/**
 * @param {{ base: string, token: string, cookie: string }} session
 * @param {string} route
 * @param {object} body
 */
async function post(session, route, body) {
    const res = await fetch(`${session.base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.token, Cookie: session.cookie },
        body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${route} answered ${res.status}: ${await res.text()}`);
    return res.json();
}

const totalOf = ({ count, approximate }) => `${count}${approximate ? ' (~)' : ''}`;

async function main() {
    const args = process.argv.slice(2);
    const url = getArg(args, 'url', null);
    if (url === null) {
        console.error('usage: node scripts/stats.js --url <the running server, e.g. http://127.0.0.1:8000>');
        process.exitCode = 2;
        return;
    }
    const session = await openSession(url.replace(/\/+$/, ''));
    console.log(`SillyTavern corpus stats - server: ${session.base}`);

    const { value: { totals, tags, added, chatted, byDataSize, byChatSize } } = await post(session, '/api/ui/usageStats.library', { limit: TOP_N });
    const { value: { counts } } = await post(session, '/api/ui/usageStats.get', { of: 'all' });

    heading('Totals');
    console.log(line('Total characters:', totalOf(totals.characters)));
    console.log(line('Total histories:', totalOf(totals.histories)));
    console.log(line('Total favorites:', `${totalOf(totals.favoriteCharacters)} characters, ${totalOf(totals.favoriteHistories)} histories`));
    console.log(line('Messages counted:', `${counts.userMessages} user, ${counts.characterMessages} character`));

    const list = (title, headers, ranked, shown, none = '') => {
        heading(title);
        if (ranked.length === 0 && none) console.log(`  (${none})`);
        else table(headers, ranked.map(({ name, value }) => [name, shown(value)]));
    };
    list(`Top ${TOP_N} tags by usage`, ['Tag', 'Uses'], tags, String, 'no tag usage recorded');
    list(`${TOP_N} most recently added characters`, ['Name', 'Date added'], added, formatDate);
    list(`${TOP_N} most recently chatted characters`, ['Name', 'Date last chat'], chatted, formatDate, 'no chat activity recorded');
    list(`Top ${TOP_N} characters by data size`, ['Name', 'Data size'], byDataSize, formatBytes);
    list(`Top ${TOP_N} characters by chat size`, ['Name', 'Chat size'], byChatSize, formatBytes);

    console.log('');
}

await main();
