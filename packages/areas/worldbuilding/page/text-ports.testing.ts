import type { TextBoxPorts } from '@st/page/text-box';
import type { TextPorts } from './Text.tsx';

// Test stand-in for the app's text reader/editor: plain text, edited in a textarea.
export const testTextPorts: TextPorts = (): TextBoxPorts => ({
    changed: () => {},
    editAt: () => 0,
    image: () => false,
    reader: (host) => ({
        show: (text) => {
            host.textContent = text;
        },
        stop: () => {},
    }),
    editor: (host, text, _at, changed) => {
        const field = document.createElement('textarea');
        field.value = text;
        field.addEventListener('input', () => {
            changed(field.value);
        });
        host.append(field);
        return {
            update: (next) => {
                field.value = next;
            },
            stop: () => field.remove(),
        };
    },
    count: () => ({ show: () => {}, stop: () => {} }),
});
