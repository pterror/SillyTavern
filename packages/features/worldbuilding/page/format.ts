// Fills `${0}`, `${1}`… placeholders in a translated string.
export const fill = (text: string, ...values: string[]): string =>
    values.reduce((filled, value, at) => filled.replaceAll(`\${${at}}`, value), text);

export const count = (n: number): string => n.toLocaleString('en-US');
