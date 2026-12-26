/** @jsxImportSource @st/kit */
import { chooseFiles } from '@st/kit';
import type { View } from '@st/kit';
import type { ActionResult, AppClient, AppNotices } from '@st/page/app';
import type { Payload } from '@st/protocol';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Crop, Details, PutInPersonas, actions } from '../protocol.ts';
import { Confirmation, CropQuestion, ReplaceQuestion, StylesQuestion } from './CardQuestions.tsx';
import type { Replacement } from './CardQuestions.tsx';
import type { Imports } from './imports.ts';
import { SwapQuestion } from './Questions.tsx';

type Actions = typeof actions;

export type ExportFormat = 'png' | 'webp' | 'jpeg' | 'json';

export type CardWork = ReturnType<typeof createCardWork>;

/**
 * What is done to one character from its page or that of a persona, with what has to be asked first. Each settles once
 * it is done or given up, and rejects with why it failed, a Text, for the control to show. `character`: an id.
 */
export function createCardWork(options: {
    client: AppClient;
    notices: AppNotices;
    /** Draws what `draw` gives over the page until it answers. */
    ask: <A>(draw: (answer: (value: A) => void) => View) => Promise<A>;
    imports: Pick<Imports, 'choose' | 'download'>;
    /** In a new browser tab. */
    openUrl: (url: string) => void;
    /** Saves the character's card as a file named after it. */
    exportCard: (character: string, name: string, format: ExportFormat) => Promise<void>;
}) {
    const { client, notices, ask, imports } = options;
    const done = (result: ActionResult, why: (error: Data) => Text): unknown => {
        if (!result.ok) throw why(result.error as Data);
        return result.outcome;
    };
    const send = async <T extends keyof Actions>(
        type: T,
        payload: Payload<Actions, T>,
        file?: Parameters<AppClient['send']>[2],
    ) => done(await client.send(type, payload, file), (error) => text`Not saved: ${error}`);
    const details = async (character: string) =>
        done(await client.send('characters.details', { character }), (error) => text`${error}`) as Details;

    const askCrop = (image: string, crop: Crop | null) =>
        ask<{ crop: Crop | null } | null>((answer) => <CropQuestion image={image} crop={crop} answer={answer} />);
    const cropPicture = async (character: string) => {
        const { picture, crop } = await details(character);
        if (picture === null) throw text`It has no image.`;
        const chosen = await askCrop(picture, crop);
        if (chosen !== null) await send('characters.crop', { character, crop: chosen.crop });
    };

    return {
        askCrop,
        cropPicture,
        async favorite(character: string, favorite: boolean) {
            await send('characters.favorite', { character, favorite });
        },
        async rename(character: string, name: string) {
            await send('characters.rename', { character, name, pastMessages: true });
        },
        async duplicate(character: string) {
            await send('characters.duplicate', { character });
            notices.show({ tone: 'ok', text: text`Character Duplicated` });
        },
        /** Asks for the picture, then for what to show of it. */
        async changePicture(character: string) {
            const [chosen] = await chooseFiles({ accept: 'image/*' });
            if (chosen === undefined) return;
            await send('characters.picture', { character }, chosen);
            await cropPicture(character);
        },
        async removePicture(character: string) {
            if ((await details(character)).picture === null) return;
            const isSure = await ask<boolean>((answer) => (
                <Confirmation
                    title={text`Remove the character's avatar?`}
                    what={text`It will show the default image until you upload a new one.`}
                    label={text`Remove`}
                    danger
                    answer={answer}
                />
            ));
            if (isSure) await send('characters.removePicture', { character });
        },
        /** `lorebook`: its id; null: none. */
        async linkLorebook(character: string, lorebook: string | null) {
            await send('characters.lorebook', { character, lorebook });
        },
        async linkLorebooks(character: string, lorebooks: readonly string[]) {
            await send('characters.lorebooks', { character, lorebooks: [...lorebooks] });
        },
        async putInPersonas(character: string) {
            const put = async (swap?: boolean) =>
                (await send('characters.putInPersonas', {
                    character,
                    ...(swap === undefined ? {} : { swap }),
                })) as PutInPersonas;
            let answer = await put();
            if (answer.done === 'asks') {
                const { name } = answer;
                const swap = await ask<boolean | null>((chosen) => <SwapQuestion name={name} only answer={chosen} />);
                if (swap === null) return;
                answer = await put(swap);
            }
            notices.show(
                answer.done === 'already'
                    ? { tone: 'info', text: text`It is in Personas already.` }
                    : { tone: 'ok', text: text`It is in Personas now. You can pick it on the Personas page.` },
            );
        },
        async openSource(character: string) {
            const { source } = await details(character);
            if (source === null) throw text`It isn’t known where this character came from.`;
            await ask<boolean>((answer) => (
                <Confirmation
                    title={text`Open Source`}
                    what={text`Do you want to open this link in a new tab?\n${source as Data}`}
                    label={text`Open`}
                    act={() => {
                        options.openUrl(source);
                    }}
                    answer={answer}
                />
            ));
        },
        /** With another card. What happened with the character stays. */
        async replace(character: string) {
            const { source } = await details(character);
            const replacement = await ask<Replacement | null>((answer) => (
                <ReplaceQuestion source={source} answer={answer} />
            ));
            if (replacement === null) return;
            if (replacement === 'file') {
                await imports.choose({ over: character });
                return;
            }
            const why = await imports.download([replacement.url], { over: character });
            if (why !== null) throw text`Not replaced: ${why as Data}`;
        },
        async globalStyles(character: string) {
            const { globalStyles } = await details(character);
            const allowed = await ask<boolean | null>((answer) => (
                <StylesQuestion allowed={globalStyles} answer={answer} />
            ));
            if (allowed !== null) await send('characters.globalStyles', { character, allowed });
        },
        exportCard: options.exportCard,
    };
}
