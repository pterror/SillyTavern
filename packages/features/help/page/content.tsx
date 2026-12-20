/** @jsxImportSource @st/kit */
import { Button, Link, Row, UserText, markdown } from '@st/kit';
import type { Markdown, View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { Topic } from '../protocol.ts';

export const TITLES: Record<Topic, Text> = {
    overview: text`Overview`,
    format: text`Formatting`,
    hotkeys: text`Hotkeys`,
};

/** A line of a topic: the words search reads, and how it is drawn. */
export type HelpLine = { readonly words: readonly Text[]; readonly body: () => View };

export function overviewLines(onTopic: (topic: Topic) => void): HelpLine[] {
    const topics: { topic: Topic; label: Text }[] = [
        { topic: 'format', label: text`Formatting` },
        { topic: 'hotkeys', label: text`Hotkeys` },
    ];
    const more = text`More in the`;
    const docs = text`SillyTavern documentation`;
    return [
        ...topics.map(({ topic, label }) => ({
            words: [label],
            body: () => <Button label={label} onPress={() => onTopic(topic)} />,
        })),
        {
            words: [more, docs],
            body: () => (
                <Row>
                    {more}
                    <Link label={docs} url="https://docs.sillytavern.app/" />
                </Row>
            ),
        },
    ];
}

// A formatting command: how it is written, what it does, and a sample drawn as chat draws it.
const line = (code: Text, says: Text, sample?: { words: Text; source: Markdown }): HelpLine => ({
    words: sample === undefined ? [code, says] : [code, says, sample.words],
    body: () => (
        <Row>
            {code}
            {says}
            {sample === undefined ? null : <UserText source={sample.source} />}
        </Row>
    ),
});

export function formattingLines(): HelpLine[] {
    const italics = text`italics`;
    const bold = text`bold`;
    const boldItalics = text`bold italics`;
    const underline = text`underline`;
    const strikethrough = text`strikethrough`;
    const hyperlink = text`hyperlink`;
    const inline = text`inline code`;
    const like = text`like this`;
    return [
        line(text`\`*text*\``, text`displays as`, { words: italics, source: markdown`*${italics}*` }),
        line(text`\`**text**\``, text`displays as`, { words: bold, source: markdown`**${bold}**` }),
        line(text`\`***text***\``, text`displays as`, { words: boldItalics, source: markdown`***${boldItalics}***` }),
        line(text`\`__text__\``, text`displays as an`, { words: underline, source: markdown`__${underline}__` }),
        line(text`\`~~text~~\``, text`displays as a`, { words: strikethrough, source: markdown`~~${strikethrough}~~` }),
        line(text`\`[text](url)\``, text`displays as a`, {
            words: hyperlink,
            source: markdown`[${hyperlink}](https://docs.sillytavern.app/)`,
        }),
        line(text`\`![text](url)\``, text`displays as an image`),
        line(
            text`\`\` \`\`\`text\`\`\` \`\``,
            text`displays as a code block (new lines allowed between the backticks)`,
            {
                words: like,
                source: markdown`\`\`\`\n${like}\n\`\`\``,
            },
        ),
        line(text`\`\` \`text\` \`\``, text`displays as`, { words: inline, source: markdown`\`${inline}\`` }),
        line(text`\`> text\``, text`displays as a blockquote (note the space after >)`, {
            words: like,
            source: markdown`> ${like}`,
        }),
        line(text`\`# text\``, text`displays as a large header (note the space)`, {
            words: like,
            source: markdown`# ${like}`,
        }),
        line(text`\`## text\``, text`displays as a medium header (note the space)`, {
            words: like,
            source: markdown`## ${like}`,
        }),
        line(text`\`### text\``, text`displays as a small header (note the space)`, {
            words: like,
            source: markdown`### ${like}`,
        }),
    ];
}
