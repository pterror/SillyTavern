// The kit as app code sees it: every component hands out a View, and every prop that reaches the screen is a Text.
import { Button as DrawButton } from './button.tsx';
import { Checkbox as DrawCheckbox } from './checkbox.tsx';
import { ChipsField as DrawChipsField } from './chips-field.tsx';
import { Collection as DrawCollection } from './collection.tsx';
import { PictureGrid as DrawPictureGrid } from './picture-grid.tsx';
import { TreeGrid as DrawTreeGrid } from './tree-grid.tsx';
import { Feed as DrawFeed } from './feed.tsx';
import { ColorField as DrawColorField } from './color-field.tsx';
import { Dialog as DrawDialog } from './dialog.tsx';
import { Popover as DrawPopover } from './popover.tsx';
import { DateTime as DrawDateTime, Facts as DrawFacts, RelativeTime as DrawRelativeTime } from './facts.tsx';
import { Edit as DrawEdit } from './edit.tsx';
import { Field as DrawField } from './field.tsx';
import { focusable as makeFocusable } from './focus.ts';
import { reference as makeReference } from './reference.ts';
import { Help as DrawHelp } from './help.tsx';
import {
    Form as DrawForm,
    Grid as DrawGrid,
    Inline as DrawInline,
    Page as DrawPage,
    Push as DrawPush,
    Row as DrawRow,
    Scroll as DrawScroll,
    Section as DrawSection,
    Split as DrawSplit,
    Stack as DrawStack,
} from './layout.tsx';
import { LevelRange as DrawLevelRange } from './level-range.tsx';
import { Media as DrawMedia } from './media.tsx';
import { MenuButton as DrawMenuButton } from './menu-button.tsx';
import { Name as DrawName } from './name.tsx';
import {
    Card as DrawCard,
    KeyHighlight as DrawKeyHighlight,
    NameSample as DrawNameSample,
    StyleSample as DrawStyleSample,
} from './name-sample.tsx';
import { PictureCrop as DrawPictureCrop } from './picture-crop.tsx';
import { ShapedCrop as DrawShapedCrop } from './shaped-crop.tsx';
import { NumberField as DrawNumberField } from './number-field.tsx';
import { Picker as DrawPicker } from './picker.tsx';
import { RangeField as DrawRangeField } from './range-field.tsx';
import { Select as DrawSelect } from './select.tsx';
import { Status as DrawStatus } from './status.tsx';
import { Switch as DrawSwitch } from './switch.tsx';
import { TextEditor as DrawTextEditor } from './text-editor.tsx';
import { TextField as DrawTextField } from './text-field.tsx';
import { UserText as DrawUserText, markdown as markdownTag } from './user-text.tsx';
import { UserTextEditor as DrawUserTextEditor } from './user-text-editor.tsx';
import { Avatar as DrawAvatar } from './avatar.tsx';
import { Deck as DrawDeck } from './deck.tsx';
import { Tabs as DrawTabs } from './tabs.tsx';
import { ToggleButton as DrawToggleButton } from './toggle-button.tsx';
import { Toolbar as DrawToolbar } from './toolbar.tsx';
import { Badge as DrawBadge, Link as DrawLink, Note as DrawNote } from './note.tsx';
import {
    chooseFiles as platformChooseFiles,
    download as platformDownload,
    whenShown as platformWhenShown,
} from './platform.ts';
import { useTextMatch as textMatch } from './search.ts';
import { Shortcut as DrawShortcut } from './shortcut.tsx';
import { UndoScope as DrawUndoScope, undoScopes as makeUndoScopes } from './undo-scope.tsx';
import { component, drawChild } from './view.ts';
import { piece as makePiece } from '@st/protocol/text';
import type * as Api from './api.ts';

// Each export is assigned its declaration in api.ts (what app code is checked against), so the two can't drift.

export type * from './api.ts';
export { For, Show } from './flow.ts';
export { useSeen } from './reach.ts';

export const Stack: typeof Api.Stack = component(DrawStack);
export const Row: typeof Api.Row = component(DrawRow);
export const Inline: typeof Api.Inline = component(DrawInline);
export const Push: typeof Api.Push = component(DrawPush);
export const Grid: typeof Api.Grid = component(DrawGrid);
export const Split: typeof Api.Split = component(DrawSplit);
export const Scroll: typeof Api.Scroll = component(DrawScroll);
export const Page: typeof Api.Page = component(DrawPage);
export const Section: typeof Api.Section = component(DrawSection);
export const Form: typeof Api.Form = component(DrawForm);

export const Field: typeof Api.Field = component(DrawField);
export const Switch: typeof Api.Switch = component(DrawSwitch);
export const Checkbox: typeof Api.Checkbox = component(DrawCheckbox);
export const TextField: typeof Api.TextField = component(DrawTextField);
export const NumberField: typeof Api.NumberField = component(DrawNumberField);
export const RangeField: typeof Api.RangeField = component(DrawRangeField);
export const LevelRange: typeof Api.LevelRange = component(DrawLevelRange);
export const TextEditor: typeof Api.TextEditor = component(DrawTextEditor);
export const Select: typeof Api.Select = component(DrawSelect);
export const Picker: typeof Api.Picker = component(DrawPicker);
export const ChipsField: typeof Api.ChipsField = component(DrawChipsField);
export const ColorField: typeof Api.ColorField = component(DrawColorField);

export const Button: typeof Api.Button = component(DrawButton);
export const ToggleButton: typeof Api.ToggleButton = component(DrawToggleButton);
export const Toolbar: typeof Api.Toolbar = component(DrawToolbar);
export const MenuButton: typeof Api.MenuButton = component(DrawMenuButton);
export const Status: typeof Api.Status = component(DrawStatus);
export const Help: typeof Api.Help = component(DrawHelp);
export const Note: typeof Api.Note = component(DrawNote);
export const Facts: typeof Api.Facts = component(DrawFacts);
export const RelativeTime: typeof Api.RelativeTime = component(DrawRelativeTime);
export const DateTime: typeof Api.DateTime = component(DrawDateTime);
export const Shortcut: typeof Api.Shortcut = component(DrawShortcut);
export const Collection: typeof Api.Collection = component(DrawCollection);
export const PictureGrid: typeof Api.PictureGrid = component(DrawPictureGrid);
export const TreeGrid: typeof Api.TreeGrid = component(DrawTreeGrid);
export const Feed: typeof Api.Feed = component(DrawFeed);
export const Deck: typeof Api.Deck = component(DrawDeck);
export const Tabs: typeof Api.Tabs = component(DrawTabs);
export const Dialog: typeof Api.Dialog = component(DrawDialog);
export const Popover: typeof Api.Popover = component(DrawPopover);
export const Name: typeof Api.Name = component(DrawName);
export const NameSample: typeof Api.NameSample = component(DrawNameSample);
export const StyleSample: typeof Api.StyleSample = component(DrawStyleSample);
export const KeyHighlight: typeof Api.KeyHighlight = component(DrawKeyHighlight);
export const Card: typeof Api.Card = component(DrawCard);
export const PictureCrop: typeof Api.PictureCrop = component(DrawPictureCrop);
export const ShapedCrop: typeof Api.ShapedCrop = component(DrawShapedCrop);
export const UserText: typeof Api.UserText = component(DrawUserText);
export const UserTextEditor: typeof Api.UserTextEditor = component(DrawUserTextEditor);
export const Edit: typeof Api.Edit = component(DrawEdit);
export const Avatar: typeof Api.Avatar = component(DrawAvatar);
export const markdown: typeof Api.markdown = markdownTag;
export const piece: typeof Api.piece = (child) => makePiece(drawChild(child));
export const focusable: typeof Api.focusable = makeFocusable;
export const reference: typeof Api.reference = makeReference;
export const undoScopes: typeof Api.undoScopes = makeUndoScopes;
export const UndoScope: typeof Api.UndoScope = component(DrawUndoScope) as typeof Api.UndoScope;
export const useTextMatch: typeof Api.useTextMatch = textMatch;
export const Badge: typeof Api.Badge = component(DrawBadge);
export const Link: typeof Api.Link = component(DrawLink);
export const Media: typeof Api.Media = component(DrawMedia);

export const whenShown: typeof Api.whenShown = platformWhenShown;
export const download: typeof Api.download = platformDownload;
// A File is the Upload the page's client sends (`@st/protocol/upload`).
export const chooseFiles: typeof Api.chooseFiles = platformChooseFiles as unknown as typeof Api.chooseFiles;
