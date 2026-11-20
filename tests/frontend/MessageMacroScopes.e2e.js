import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { openCharacter, startLlamaCpp, connectLlamaCpp } from './llamacpp-mock.js';
import { startOpenAICompat, connectOpenAICompat } from './openai-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test.beforeEach(testSetup.awaitST);

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string} greeting
 * @returns {Promise<string>}
 */
function createCharacter(page, name, greeting) {
    return page.evaluate(async ({ name, greeting }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', greeting);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.text()).trim();
    }, { name, greeting });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function usePersona(page, name) {
    await page.evaluate(async (name) => {
        // @ts-ignore
        const commands = stTest.context().SlashCommandParser.commands;
        const id = String(await commands['persona-create'].callback({ name, select: 'false' }));
        const { setUserAvatar } = await import('/scripts/personas.js');
        await setUserAvatar(id);
    }, name);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 */
const shown = (page, mesId) => page.locator(`#chat .mes[mesid="${mesId}"] .mes_text`);

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 * @param {number} count the messages the chat then has
 */
async function send(page, text, count) {
    await chatBox(page).fill(text);
    await page.keyboard.press('Escape');
    await page.locator('#send_but').click();
    await expect(page.locator('#chat .mes')).toHaveCount(count, { timeout: 20000 });
    await expect(page.locator('#send_but')).toBeVisible({ timeout: 20000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @returns {Promise<Record<string, any>>}
 */
function messageAt(page, mesId) {
    // @ts-ignore
    return page.evaluate(mesId => structuredClone(stTest.context().chat[mesId]), mesId);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function reopen(page, avatar) {
    await page.reload();
    await testSetup.awaitST({ page });
    await openCharacter(page, avatar);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @param {string} typed added at the end of its text
 */
async function editAppending(page, mesId, typed) {
    const mes = page.locator(`#chat .mes[mesid="${mesId}"]`);
    await mes.locator('.mes_edit').dispatchEvent('click');
    await mes.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(typed);
    await mes.locator('.mes_edit_done').click();
    await expect(mes.locator('.cm-content')).toHaveCount(0);
}

test('chat completion: each message is sent and drawn from its own scope, a reply a model wrote as written, a varying macro as chosen when stored', async ({ page }) => {
    const mock = await startOpenAICompat({ reply: 'Reply for {{user}}.' });
    try {
        await connectOpenAICompat(page, mock.url);
        const s = stamp();
        const char = `Quill ${s}`;
        const avatar = await createCharacter(page, char, 'Welcome, {{user}}. You drew {{roll:1d1000000}}.');
        await openCharacter(page, avatar);
        const ann = `Ann ${s}`;
        await usePersona(page, ann);
        await expect(shown(page, 0)).toHaveText(new RegExp(`^Welcome, ${ann}\\. You drew `));
        await expect(shown(page, 0).locator('[data-macro-name="roll"]')).toHaveAttribute('data-macro-note', 'Filled in when sent');

        await send(page, 'I am {{user}}, I picked {{random::red,green,blue,cyan,amber,olive,plum,teal}} and {{roll:1d1000000}}.', 3);
        const requests = () => mock.log.filter(entry => entry.url.endsWith('/chat/completions'));
        await expect.poll(() => requests().length).toBe(1);
        /**
         * @param {number} n
         * @param {string[]} texts
         */
        const sendsEach = (n, texts) => {
            const contents = /** @type {{ content: string }[]} */ (requests()[n].body.messages).map(m => String(m.content));
            for (const text of texts) expect(contents.some(content => content === text || content.endsWith(`: ${text}`)), `request ${n} sends "${text}": ${JSON.stringify(contents)}`).toBe(true);
        };

        const greeting = await messageAt(page, 0);
        const sent = await messageAt(page, 1);
        const [drawn] = greeting.extra.fixed_macros['{{roll:1d1000000}}'];
        const [picked] = sent.extra.fixed_macros['{{random::red,green,blue,cyan,amber,olive,plum,teal}}'];
        const [rolled] = sent.extra.fixed_macros['{{roll:1d1000000}}'];
        const greetingText = `Welcome, ${ann}. You drew ${drawn}.`;
        const sentText = `I am ${ann}, I picked ${picked} and ${rolled}.`;
        sendsEach(0, [greetingText, sentText]);
        await expect(shown(page, 0)).toHaveText(greetingText);
        await expect(shown(page, 1)).toHaveText(sentText);
        await expect(shown(page, 2)).toHaveText('Reply for {{user}}.');
        await expect(page.locator('#chat [data-macro-note="Filled in when sent"]')).toHaveCount(0);

        const bo = `Bo ${s}`;
        await usePersona(page, bo);
        await expect(shown(page, 0)).toHaveText(greetingText);
        await expect(shown(page, 1)).toHaveText(sentText);
        await expect(shown(page, 2)).toHaveText('Reply for {{user}}.');

        await send(page, 'Now {{user}} asks {{char}}.', 5);
        await expect.poll(() => requests().length).toBe(2);
        sendsEach(1, [greetingText, sentText, 'Reply for {{user}}.', `Now ${bo} asks ${char}.`]);

        await reopen(page, avatar);
        await expect(shown(page, 0)).toHaveText(greetingText);
        await expect(shown(page, 1)).toHaveText(sentText);
        await expect(shown(page, 2)).toHaveText('Reply for {{user}}.');
        await expect(shown(page, 3)).toHaveText(`Now ${bo} asks ${char}.`);

        await connectOpenAICompat(page, mock.url);
        await editAppending(page, 2, ' And {{char}}.');
        await expect(shown(page, 2)).toHaveText(`Reply for ${bo}. And ${char}.`);
        expect((await messageAt(page, 2)).persona).toBe((await messageAt(page, 3)).persona);
        await send(page, 'Again.', 7);
        await expect.poll(() => requests().length).toBe(3);
        sendsEach(2, [greetingText, sentText, `Reply for ${bo}. And ${char}.`, 'Reply for {{user}}.']);
    } finally {
        await mock.close();
    }
});

test('text completion: a reply, a continuation, an impersonation and a quiet generation all send history as its writers wrote it', async ({ page }) => {
    const replies = ['Hi {{user}}.', ' More for {{user}}.', 'Impersonated {{user}}.', 'Quiet {{user}}.'];
    const mock = await startLlamaCpp({ reply: n => replies[n - 1] ?? 'Done.' });
    try {
        await connectLlamaCpp(page, mock.url);
        const s = stamp();
        const char = `Tess ${s}`;
        const avatar = await createCharacter(page, char, 'Hello {{user}}.');
        await openCharacter(page, avatar);
        const cy = `Cy ${s}`;
        await usePersona(page, cy);
        await send(page, 'Hey {{char}}, I am {{user}}.', 3);
        const prompts = () => mock.log.filter(entry => entry.url.startsWith('/completion')).map(entry => String(entry.body.prompt));
        await expect.poll(() => prompts().length).toBe(1);
        expect(prompts()[0]).toContain(`Hello ${cy}.`);
        expect(prompts()[0]).toContain(`Hey ${char}, I am ${cy}.`);
        await expect(shown(page, 2)).toHaveText('Hi {{user}}.');

        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().executeSlashCommandsWithOptions('/continue');
        });
        await expect.poll(() => prompts().length, { timeout: 20000 }).toBe(2);
        await expect(shown(page, 2)).toHaveText('Hi {{user}}. More for {{user}}.');

        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().executeSlashCommandsWithOptions('/impersonate');
        });
        await expect.poll(() => prompts().length, { timeout: 20000 }).toBe(3);
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().executeSlashCommandsWithOptions('/gen Say {{user}}.');
        });
        await expect.poll(() => prompts().length, { timeout: 20000 }).toBe(4);
        for (const prompt of prompts()) {
            expect(prompt).toContain(`Hello ${cy}.`);
            expect(prompt).toContain(`Hey ${char}, I am ${cy}.`);
            expect(prompt).not.toContain('{{char}}');
        }
        expect(prompts()[1]).toContain('Hi {{user}}.');
        for (const prompt of prompts().slice(2)) expect(prompt).toContain('Hi {{user}}. More for {{user}}.');
        expect(prompts()[3]).toContain(`Say ${cy}.`);
    } finally {
        await mock.close();
    }
});

test('a group\'s history sends the person\'s macros from each message\'s scope and a member\'s reply as written', async ({ page }) => {
    const mock = await startLlamaCpp({ reply: () => 'Group hi {{user}}.' });
    try {
        await connectLlamaCpp(page, mock.url);
        const s = stamp();
        const first = await createCharacter(page, `Gale ${s}`, 'Gale greets {{user}}.');
        const second = await createCharacter(page, `Rook ${s}`, 'Rook greets {{user}}.');
        const dee = `Dee ${s}`;
        await usePersona(page, dee);
        await page.evaluate(async (members) => {
            // @ts-ignore
            const context = stTest.context();
            await context.getCharacters();
            const response = await fetch('/api/groups/create', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ name: 'Crew', members }) });
            if (!response.ok) throw new Error(`group create failed: ${response.status}`);
            const { openGroupById } = await import('/scripts/group-chats.js');
            await openGroupById(String((await response.json()).id));
        }, [first, second]);
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        const greetings = await page.locator('#chat .mes').count();
        await send(page, 'Hello {{user}} here.', greetings + 2);
        const prompts = () => mock.log.filter(entry => entry.url.startsWith('/completion')).map(entry => String(entry.body.prompt));
        await expect.poll(() => prompts().length).toBeGreaterThan(0);
        expect(prompts()[0]).toContain(`Hello ${dee} here.`);
        expect(prompts()[0]).toMatch(new RegExp(`(Gale|Rook) greets ${dee}\\.`));
        await expect(shown(page, greetings + 1)).toHaveText('Group hi {{user}}.');
    } finally {
        await mock.close();
    }
});

test('a macro in an HTML attribute holds its value as text, and one a model wrote stays as written', async ({ page }) => {
    const mock = await startOpenAICompat({ reply: '<span class="made" title="{{user}}">made</span>' });
    try {
        await connectOpenAICompat(page, mock.url);
        const s = stamp();
        const char = `Ivy ${s}`;
        const avatar = await createCharacter(page, char, 'Hi.');
        await openCharacter(page, avatar);
        const persona = `Eve <b>${s}</b> & "q"`;
        await usePersona(page, persona);
        await send(page, '<span class="mine" title="{{user}}">mine</span> ![{{char}}](/img/ai4.png "{{user}}") [go]({{char}} "{{user}} link")', 3);
        const mine = shown(page, 1);
        await expect(mine.locator('span.custom-mine')).toHaveAttribute('title', persona);
        await expect(mine.locator('span.custom-mine b')).toHaveCount(0);
        await expect(mine.locator('img')).toHaveAttribute('alt', char);
        await expect(mine.locator('img')).toHaveAttribute('title', persona);
        await expect(mine.locator('a')).toHaveAttribute('title', `${persona} link`);
        await expect(mine.locator('a')).toHaveAttribute('href', char);
        await expect(shown(page, 2).locator('span.custom-made')).toHaveAttribute('title', '{{user}}');
    } finally {
        await mock.close();
    }
});

test('a text stored with \\r\\n keeps it until an edit, which saves \\n', async ({ page }) => {
    const s = stamp();
    const avatar = await createCharacter(page, `Lines ${s}`, 'Hello.');
    await openCharacter(page, avatar);
    const written = 'One.\r\nTwo {{char}}.\r\nThree.';
    await page.evaluate(async (written) => {
        // @ts-ignore
        await stTest.context().SlashCommandParser.commands['send'].callback({}, written);
    }, written);
    const mes = page.locator('#chat .mes[mesid="1"]');
    await expect(mes.locator('.mes_text')).toContainText('Three.');
    await mes.locator('.mes_edit').click();
    await expect(mes.locator('.cm-content')).toBeVisible();
    await mes.locator('.mes_edit_done').click();
    await expect(mes.locator('.cm-content')).toHaveCount(0);
    await reopen(page, avatar);
    expect((await messageAt(page, 1)).mes).toBe(written);

    await editAppending(page, 1, ' Four.');
    await expect.poll(async () => (await messageAt(page, 1)).mes).toBe('One.\nTwo {{char}}.\nThree. Four.');
    await reopen(page, avatar);
    expect((await messageAt(page, 1)).mes).toBe('One.\nTwo {{char}}.\nThree. Four.');
});
