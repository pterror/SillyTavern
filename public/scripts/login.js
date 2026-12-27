// The login page: the accounts to choose from, or, where the server doesn't list them, a field for the handle.

/** @typedef {{ handle: string, name: string, avatar: string, password: boolean }} Account */

/**
 * @param {string} id
 * @returns {HTMLElement}
 */
const element = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/**
 * @param {string} id
 * @returns {HTMLInputElement}
 */
const field = (id) => /** @type {HTMLInputElement} */ (document.getElementById(id));

const loginForm = element('loginForm');
const recoveryForm = element('recoveryForm');

/** @param {string} message */
function displayError(message) {
    element('errorMessage').textContent = message;
}

const csrfToken = (await (await fetch('/csrf-token')).json()).token;

/**
 * @param {string} route of `/api/users`
 * @param {object} [body]
 * @returns {Promise<Response | null>} null once the server's error is shown
 */
async function post(route, body) {
    const response = await fetch(`/api/users/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.ok) return response;
    const answer = await response.json().catch(() => ({}));
    displayError(answer.error || 'An error occurred');
    return null;
}

/** @param {boolean} recovering */
function show(recovering) {
    loginForm.hidden = recovering;
    recoveryForm.hidden = !recovering;
    displayError('');
}

/**
 * @param {string} handle
 * @param {string} password
 */
async function logIn(handle, password) {
    try {
        const response = await post('login', { handle, password });
        if (response === null || !(await response.json()).handle) return;
        const home = new URL(location.href);
        home.searchParams.delete('noauto');
        home.pathname = '/';
        location.href = home.toString();
    } catch (error) {
        console.error('Error logging in:', error);
        displayError(String(error));
    }
}

/** The handle the forms act for: the chosen account's, else the one typed. */
let chosen = () => field('userHandle').value;

loginForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void logIn(chosen(), field('userPassword').value);
});
element('recoverPassword').addEventListener('click', async () => {
    if ((await post('recover-step1', { handle: chosen() })) !== null) show(true);
});
recoveryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const newPassword = field('newPassword').value;
    const recovered = await post('recover-step2', { handle: chosen(), code: field('recoveryCode').value, newPassword });
    if (recovered !== null) await logIn(chosen(), newPassword);
});
element('cancelRecovery').addEventListener('click', () => show(false));

const listed = await post('list');
// 204: the server doesn't say who has an account.
if (listed !== null && listed.status === 204) {
    element('normalLoginPrompt').hidden = true;
    element('discreetLoginPrompt').hidden = false;
    element('userList').hidden = true;
    field('userHandle').hidden = false;
    show(false);
} else if (listed !== null) {
    for (const account of /** @type {Account[]} */ (await listed.json())) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'userSelect';
        const avatar = document.createElement('img');
        avatar.src = account.avatar;
        avatar.alt = '';
        const name = document.createElement('span');
        name.className = 'userName';
        name.textContent = account.name;
        const handle = document.createElement('small');
        handle.className = 'userHandle';
        handle.textContent = account.handle;
        button.append(avatar, name, handle);
        button.addEventListener('click', () => {
            if (!account.password) return void logIn(account.handle, '');
            chosen = () => account.handle;
            show(false);
            field('userPassword').focus();
        });
        element('userList').append(button);
    }
}
element('userSelectBlock').hidden = false;
