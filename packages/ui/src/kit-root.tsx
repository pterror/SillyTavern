import type { JSX } from '@solidjs/web';
import { KitProvider, SyntaxProvider } from '@st/kit/host';
import type { Kit, Syntaxes } from '@st/kit/host';
import kitStyle from '@st/kit/style.css?inline';
import type { Commands } from '@st/page/commands';
import type { Translation } from '@st/page/translation';
import { PersonaPicker } from '@st/personas/page';
import { fromWire } from '@st/protocol/text-wire';
import { EditorsProvider, LayoutEditor, TokenPreviewProvider } from '@st/settings/page';
import type { Editors } from '@st/settings/page';
import type { TokenPreview } from '@st/settings/tokens';

// What the app's views on the kit get from the composition root: the kit's text and command context, each syntax's
// support, each setting editor and the token settings' preview.

// TODO: each syntax's highlighting and suggestions (prompt macros first); until then they edit as plain text.
const SYNTAXES: Syntaxes = { prompt: {}, json: {}, css: {}, yaml: {}, grammar: {}, tokens: {} };

// Those without one on the kit aren't on the settings pages.
const EDITORS: Editors = {
    'prompt-layout': LayoutEditor,
    'sampler-order': null,
    'sampler-select': null,
    'logit-bias': null,
    'regex-scripts': null,
    keybindings: null,
    toolbar: null,
    'macro-colors': null,
    'auto-continue': null,
    'pick:personas': PersonaPicker,
};

export const editorOf = (editor: keyof Editors) => EDITORS[editor] ?? null;

/** The kit's context from the user's language and the command registry. */
export function kitOf(
    commands: Commands,
    { language, translate }: Translation,
    drawers: Pick<Kit, 'userText' | 'userTextEditor' | 'editKeys' | 'iconsOnly'>,
): Kit {
    return {
        ...drawers,
        translate,
        locale: language,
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

/** Adds the kit's stylesheet: the server links only the build's script, so the styles come with it. */
export function addKitStyle(document: Document): void {
    const style = document.createElement('style');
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
