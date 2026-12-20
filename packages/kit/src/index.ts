// The kit as app code sees it: every component hands out a View, and every prop that reaches the screen is a Text.
import { Button as DrawButton } from './button.tsx';
import type { ButtonProps } from './button.tsx';
import { ChipsField as DrawChipsField } from './chips-field.tsx';
import { ColorField as DrawColorField } from './color-field.tsx';
import { Field as DrawField } from './field.tsx';
import { Help as DrawHelp } from './help.tsx';
import {
    Form as DrawForm,
    Grid as DrawGrid,
    Page as DrawPage,
    Push as DrawPush,
    Row as DrawRow,
    Scroll as DrawScroll,
    Section as DrawSection,
    Split as DrawSplit,
    Stack as DrawStack,
} from './layout.tsx';
import { LevelRange as DrawLevelRange } from './level-range.tsx';
import { NumberField as DrawNumberField } from './number-field.tsx';
import { Picker as DrawPicker } from './picker.tsx';
import { RangeField as DrawRangeField } from './range-field.tsx';
import { Select as DrawSelect } from './select.tsx';
import { Status as DrawStatus } from './status.tsx';
import { Switch as DrawSwitch } from './switch.tsx';
import { TextEditor as DrawTextEditor } from './text-editor.tsx';
import { TextField as DrawTextField } from './text-field.tsx';
import { component } from './view.ts';
import type { View } from './view.ts';
import type { Text } from '@st/protocol/text';

export type { Child, View } from './view.ts';
export type { OnChange } from './change.ts';
export type { IconName } from './icons.tsx';
export type { ButtonProps, Tone } from './button.tsx';
export type { StatusTone } from './status.tsx';
export type { SelectOption } from './select.tsx';
export type { PickerOption, PickerSource } from './picker.tsx';
export type { Stop } from './level-range.tsx';
export type { Syntax } from './text-editor.tsx';
export { For, Show } from './flow.ts';

export const Stack = component(DrawStack);
export const Row = component(DrawRow);
export const Push = component(DrawPush);
export const Grid = component(DrawGrid);
export const Split = component(DrawSplit);
export const Scroll = component(DrawScroll);
export const Page = component(DrawPage);
export const Section = component(DrawSection);
export const Form = component(DrawForm);

export const Field = component(DrawField);
export const Switch = component(DrawSwitch);
export const TextField = component(DrawTextField);
export const NumberField = component(DrawNumberField);
export const RangeField = component(DrawRangeField);
export const LevelRange = component(DrawLevelRange);
export const TextEditor = component(DrawTextEditor);
export const Select = component(DrawSelect);
export const Picker = component(DrawPicker);
export const ChipsField = component(DrawChipsField);
export const ColorField = component(DrawColorField);

export const Button: (props: ButtonProps) => View = component(DrawButton);
export const Status = component(DrawStatus);
export const Help: (props: { about: Text; text: Text }) => View = component(DrawHelp);
