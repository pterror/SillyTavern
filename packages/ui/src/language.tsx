/** @jsxImportSource @st/kit */
import { Button, Dialog, Field, Note, Select, Stack } from '@st/kit';
import type { View } from '@st/kit';
import type { Translation } from '@st/page/translation';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';

/** Asks which language the texts are in. A choice is kept in this browser and takes the page with it: it loads again. */
export function LanguageChoice(props: { translation: Translation; onClose: () => void }): View {
    return (
        <Dialog
            title={text`UI Language`}
            onClose={props.onClose}
            actions={<Button label={text`Close`} onPress={props.onClose} />}
        >
            <Stack>
                <Field label={text`UI Language`}>
                    <Select
                        value={props.translation.chosen ?? ''}
                        options={[
                            { value: '', label: text`Default` },
                            { value: 'en', label: text`${'English' as Data}` },
                            ...props.translation
                                .languages()
                                .map(({ lang, display }) => ({ value: lang, label: text`${display as Data}` })),
                        ]}
                        onChange={(lang) => {
                            props.translation.choose(lang === '' ? null : lang);
                            location.reload();
                        }}
                    />
                </Field>
                <Note text={text`The page loads again in the language chosen. Default is the browser’s language.`} />
            </Stack>
        </Dialog>
    );
}
