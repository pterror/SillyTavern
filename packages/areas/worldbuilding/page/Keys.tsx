import { Show } from 'solid-js';
import { useUi } from '@st/page/context';
import type { CardSettings, OpenEntryView } from '../protocol.ts';
import { useWb } from './context.ts';
import { KeyChips } from './KeyChips.tsx';
import { LOGICS, LogicToken } from './EntrySettings.tsx';
import { count, fill } from './format.ts';

// The words that are the entry's name: what it is called, linked and drawn in its look where they are written.
export function Names(props: { entry: OpenEntryView }) {
    const { t } = useUi();
    return (
        <div class="wb-keys wb-names">
            <span class="wb-keys-label">{t('Also called')}</span>
            <KeyChips
                book={props.entry.book}
                entry={props.entry.entry}
                version={props.entry.version}
                kind="name"
                chips={props.entry.keys.filter((key) => key.isName)}
                showsKeyEntries
            />
        </div>
    );
}

// What brings the entry up besides its names: its keys, then its secondary keys with their logic; or that it is constant.
export function Triggers(props: { entry: OpenEntryView }) {
    const { t } = useUi();
    const wb = useWb();
    const at = () => ({ book: props.entry.book, entry: props.entry.entry, version: props.entry.version });
    const settings = () => props.entry.settings;
    const constant = () => settings().constant && !settings().disable;
    return (
        <div class="wb-keys wb-triggers">
            <span class="wb-keys-label">{t('Triggers')}</span>
            <Show
                when={!constant()}
                fallback={
                    <>
                        <span class="wb-always">
                            {props.entry.tokens === null
                                ? t('Constant')
                                : fill(t('Constant · ${0} tokens'), count(props.entry.tokens))}
                        </span>
                        <button
                            type="button"
                            class="menu_button margin0 whitespacenowrap wb-key-add"
                            onClick={() =>
                                void wb.edit('worldbuilding.setEntrySettings', { ...at(), fields: { constant: false } })
                            }
                        >
                            {t('Make normal')}
                        </button>
                    </>
                }
            >
                <KeyChips
                    book={props.entry.book}
                    entry={props.entry.entry}
                    version={props.entry.version}
                    kind="trigger"
                    chips={props.entry.keys.filter((key) => !key.isName)}
                    showsKeyEntries
                />
                <Show when={settings().keysecondary.length > 0}>
                    <LogicToken
                        settings={settings()}
                        onSet={(fields) => void wb.edit('worldbuilding.setEntrySettings', { ...at(), fields })}
                    />
                </Show>
                <KeyChips
                    book={props.entry.book}
                    entry={props.entry.entry}
                    version={props.entry.version}
                    kind="secondary"
                    chips={settings().keysecondary.map((text) => ({ text }))}
                    addLabel={settings().keysecondary.length === 0 ? t('+ Secondary') : undefined}
                />
            </Show>
        </div>
    );
}

// The keys of an entry that bring it up, as a card or a row draws them: its trigger keys, then its secondary keys with
// their logic; a constant entry's card says that instead. The names are not among them.
export function TriggerLine(props: {
    book: string;
    entry: string;
    keys: string[];
    names: string[];
    cardSettings: CardSettings | undefined;
    constantInstead?: boolean;
}) {
    const { t } = useUi();
    const secondary = () => props.cardSettings?.keysecondary ?? [];
    const triggers = () => props.keys.filter((key) => !props.names.includes(key));
    return (
        <Show
            when={!(props.constantInstead === true && props.cardSettings?.comesIn === 'always')}
            fallback={<span class="wb-card-triggers-text">{t('Constant')}</span>}
        >
            <Show when={triggers().length === 0 && secondary().length === 0}>
                <span class="wb-dim">{t('No keys')}</span>
            </Show>
            <KeyChips
                book={props.book}
                entry={props.entry}
                version={props.cardSettings?.version ?? null}
                kind="trigger"
                chips={triggers().map((text) => ({ text }))}
                compact
            />
            <Show when={secondary().length > 0}>
                <span class="wb-trigger-logic">
                    +{' '}
                    {t(
                        LOGICS.find((one) => one.value === props.cardSettings?.selectiveLogic)?.label ?? '',
                    ).toLowerCase()}
                </span>
                <KeyChips
                    book={props.book}
                    entry={props.entry}
                    version={props.cardSettings?.version ?? null}
                    kind="secondary"
                    chips={secondary().map((text) => ({ text }))}
                    compact
                    canAdd={false}
                />
            </Show>
        </Show>
    );
}
