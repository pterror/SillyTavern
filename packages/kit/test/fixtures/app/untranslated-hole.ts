import { text } from '@st/protocol/text';

export const literal = text`${'Save'}`;
export const raw = (name: string) => text`Connected: ${name}`;
