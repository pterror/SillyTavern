import { For } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { Topic } from '../protocol.ts';

export type T = (text: string, key?: string) => string;

/** The text as written here and its key in the locale files. */
export type Text = readonly [text: string, key?: string];

export const said = (t: T, [text, key]: Text) => (key === undefined ? t(text) : t(text, key));

export const TITLES: Record<Topic, Text> = {
    overview: ['Overview'],
    slash: ['Slash Commands'],
    format: ['Formatting'],
    hotkeys: ['Hotkeys'],
    macros: ['Macros'],
};

export type HelpLine = { search: string; body: () => JSX.Element };

export function overviewLines(t: T, onTopic: (topic: Topic) => void): HelpLine[] {
    const topics: { topic: Topic; label: Text }[] = [
        { topic: 'slash', label: ['Slash Commands', 'help_2'] },
        { topic: 'format', label: ['Formatting', 'help_3'] },
        { topic: 'hotkeys', label: ['Hotkeys', 'help_4'] },
        { topic: 'macros', label: ['{{Macros}}', 'help_5'] },
    ];
    return [
        ...topics.map(({ topic, label }) => ({
            search: `${said(t, label)} ${t('or', 'help_or')} /help ${topic}`,
            body: () => (
                <li>
                    <a
                        href="#"
                        onClick={(event) => {
                            event.preventDefault();
                            onTopic(topic);
                        }}
                    >
                        {said(t, label)}
                    </a>{' '}
                    ({t('or', 'help_or')} <code>/help {topic}</code>)
                </li>
            ),
        })),
        {
            search: `${t('More in the', 'help_6')} ${t('SillyTavern documentation', 'help_7')}`,
            body: () => (
                <li>
                    <b>
                        {t('More in the', 'help_6')}{' '}
                        <a target="_blank" href="https://docs.sillytavern.app/">
                            {t('SillyTavern documentation', 'help_7')}
                        </a>
                        .
                    </b>
                </li>
            ),
        },
    ];
}

export function formattingLines(t: T): HelpLine[] {
    const line = (code: Text, says: Text, example?: Text, sample?: (text: string) => JSX.Element): HelpLine => ({
        search: [said(t, code), said(t, says), example === undefined ? '' : said(t, example)].join(' '),
        body: () => (
            <li>
                <code>{said(t, code)}</code> - <span>{said(t, says)}</span>
                {example === undefined ? null : sample?.(said(t, example))}
            </li>
        ),
    });
    const like: Text = ['like this', 'help_format_like_this'];
    return [
        line(['*text*', 'help_format_2'], ['displays as ', 'help_format_3'], ['italics', 'help_format_4'], (text) => (
            <i>{text}</i>
        )),
        line(['**text**', 'help_format_5'], ['displays as ', 'help_format_6'], ['bold', 'help_format_7'], (text) => (
            <b>{text}</b>
        )),
        line(
            ['***text***', 'help_format_8'],
            ['displays as ', 'help_format_9'],
            ['bold italics', 'help_format_10'],
            (text) => (
                <b>
                    <i>{text}</i>
                </b>
            ),
        ),
        line(
            ['__text__', 'help_format_11'],
            ['displays as an ', 'help_format_12'],
            ['underline', 'help_format_13'],
            (text) => <u>{text}</u>,
        ),
        line(
            ['~~text~~', 'help_format_14'],
            ['displays as a ', 'help_format_15'],
            ['strikethrough', 'help_format_16'],
            (text) => <del>{text}</del>,
        ),
        line(
            ['[text](url)', 'help_format_17'],
            ['displays as a ', 'help_format_18'],
            ['hyperlink', 'help_format_19'],
            (text) => (
                <a href="#" onClick={(event) => event.preventDefault()}>
                    {text}
                </a>
            ),
        ),
        line(['![text](url)', 'help_format_20'], ['displays as an image', 'help_format_21']),
        line(
            ['```text```', 'help_format_22'],
            ['displays as a code block (new lines allowed between the backticks)', 'help_format_23'],
            like,
            (text) => (
                <pre>
                    <code>{text}</code>
                </pre>
            ),
        ),
        line(
            ['`text`', 'help_format_24'],
            ['displays as ', 'help_format_25'],
            ['inline code', 'help_format_26'],
            (text) => <code>{text}</code>,
        ),
        line(
            ['> text', 'help_format_27'],
            ['displays as a blockquote (note the space after >)', 'help_format_28'],
            like,
            (text) => <blockquote>{text}</blockquote>,
        ),
        line(
            ['# text', 'help_format_29'],
            ['displays as a large header (note the space)', 'help_format_30'],
            like,
            (text) => <h1>{text}</h1>,
        ),
        line(
            ['## text', 'help_format_32'],
            ['displays as a medium header (note the space)', 'help_format_33'],
            like,
            (text) => <h2>{text}</h2>,
        ),
        line(
            ['### text', 'help_format_35'],
            ['displays as a small header (note the space)', 'help_format_36'],
            like,
            (text) => <h3>{text}</h3>,
        ),
    ];
}

export function matchingLines(lines: HelpLine[], query: string) {
    return lines.filter((line) => line.search.toLowerCase().includes(query.trim().toLowerCase()));
}

export function Overview(props: { t: T; onTopic: (topic: Topic) => void }) {
    return (
        <>
            <span>{props.t('Choose a topic:', 'help_1')}</span>
            <ul>
                <For each={overviewLines(props.t, props.onTopic)}>{(line) => line.body()}</For>
            </ul>
        </>
    );
}
export function Formatting(props: { t: T }) {
    return (
        <>
            <span>{props.t('Text formatting commands:', 'help_format_1')}</span>
            <ul>
                <For each={formattingLines(props.t)}>{(line) => line.body()}</For>
            </ul>
        </>
    );
}
