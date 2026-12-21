import { Show, createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import type { JSX } from '@solidjs/web';
import { KitProvider, SyntaxProvider } from '@st/kit/host';
import type { Kit, Syntaxes } from '@st/kit/host';
import kitStyle from '@st/kit/style.css?inline';
import { AvatarImage } from '@st/page/avatar';
import type { Commands } from '@st/page/commands';
import type { Avatar } from '@st/protocol';
import type { Text } from '@st/protocol/text';
import { fromWire } from '@st/protocol/text-wire';
import { EditorsProvider, TokenPreviewProvider } from '@st/settings/page';
import type { Editors } from '@st/settings/page';
import type { TokenPreview } from '@st/settings/tokens';

// What the app's views on the kit get from the composition root: the kit's text and command context, each syntax's
// support, each setting editor and the token settings' preview.

// TODO: each syntax's highlighting and suggestions (prompt macros first); until then they edit as plain text.
const SYNTAXES: Syntaxes = { prompt: {}, json: {}, css: {}, yaml: {}, grammar: {}, tokens: {} };

// No editor is on the kit yet, so the settings they edit aren't on the settings pages.
const EDITORS: Editors = {
    prompts: null,
    'prompt-order': null,
    'sampler-order': null,
    'sampler-select': null,
    'logit-bias': null,
    'regex-scripts': null,
    keybindings: null,
    toolbar: null,
    'macro-colors': null,
    'auto-continue': null,
};

/** The kit's context from old code's translator and command registry. */
export function kitOf(
    commands: Commands,
    t: (text: string | Text) => string,
    locale: string,
    drawers: Pick<Kit, 'userText' | 'userTextEditor' | 'avatar' | 'date' | 'iconsOnly'> = {},
): Kit {
    return {
        ...drawers,
        translate: (key) => {
            const translated = t(key);
            return translated === key ? undefined : translated;
        },
        locale,
        keys: () => undefined,
        command: (id) => {
            const command = commands.all().find((each) => each.id === id);
            if (command === undefined) return undefined;
            return {
                // Old commands' labels are already translated strings: the Text's key, shown as it is.
                label: fromWire({ text: command.label, holes: [] }),
                run: () => void command.run(new Event('command')),
            };
        },
    };
}

/** Draws a picture as the character list does, for the kit's `Avatar`; the kit's element names it. */
export const avatarDrawer: NonNullable<Kit['avatar']> = (host) => {
    const [shown, setShown] = createSignal<{ of: Avatar; animated: boolean } | null>(null);
    const stop = render(
        () => (
            <Show when={shown()}>{(now) => <AvatarImage avatar={now().of} animated={now().animated} title="" />}</Show>
        ),
        host,
    );
    return { show: (of, animated) => setShown({ of, animated }), stop };
};

/** Adds the kit's stylesheet: the server links only the build's script, so the styles come with it. */
export function addKitStyle(document: Document): void {
    const style = document.createElement('style');
    style.dataset['kit'] = '';
    style.textContent = kitStyle;
    document.head.append(style);
}

export function KitRoot(props: { kit: Kit; tokenPreview?: TokenPreview | undefined; children: JSX.Element }) {
    return (
        <KitProvider value={props.kit}>
            <SyntaxProvider value={SYNTAXES}>
                <EditorsProvider value={EDITORS}>
                    <TokenPreviewProvider value={props.tokenPreview ?? null}>{props.children}</TokenPreviewProvider>
                </EditorsProvider>
            </SyntaxProvider>
        </KitProvider>
    );
}
