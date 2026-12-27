import { resolveTokenizer, createTokenizerOutcome, tokenizerIdentity } from '../tokenizer-resolve.js';
import { createLlamaCppPropsCheck } from '../llamacpp-props.js';
import { createStoredCounter, writeBack } from '../token-count-store.js';

/**
 * @param {import('../tokenizer-resolve.js').TokenizerState & { explicitTokenizer?: any }} state
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {{ settingsContext: import('../settings-reads.js').SettingsContext, recount?: boolean }} options
 *   settingsContext: resolves settings the tokenizer reads, e.g. a custom endpoint's headers
 */
export async function openTokenizer(state, directories, { settingsContext, recount = false }) {
    const llamaCppProps = createLlamaCppPropsCheck({ reuse: true });
    const resolved = await resolveTokenizer(state, { directories, settingsContext, llamaCppProps });
    const outcome = createTokenizerOutcome();
    /** @type {import('../tokenizer-resolve.js').EncodeWithTokenizerTypeOptions} */
    const options = {
        request: /** @type {any} */ ({ body: { api_type: state.type, secret_id: state.secretId }, user: { directories } }),
        textgenBaseUrl: state.url,
        textgenModel: state.model,
        textgenApiType: state.type,
        koboldBaseUrl: state.url,
        directories,
        outcome,
    };
    const tokenizerConnection = { textgenApiType: state.type, llamaCppProps: llamaCppProps.props };
    /** @type {Promise<string|null> | null} */
    let identity = null;
    /** @type {import('../token-count-store.js').StoredCounter | null} */
    let counter = null;
    return {
        resolved,
        options,
        outcome,
        identity: () => (identity ??= tokenizerIdentity(resolved, tokenizerConnection)),
        storedCounter: async () => {
            if (!counter) {
                identity ??= tokenizerIdentity(resolved, tokenizerConnection);
                counter = createStoredCounter({ resolved, identity: await identity, directories, encodeOptions: options, tokenizerConnection, recount });
            }
            return counter;
        },
        writeTokenCounts: async () => {
            if (counter) await writeBack(directories, counter.pending);
        },
    };
}
