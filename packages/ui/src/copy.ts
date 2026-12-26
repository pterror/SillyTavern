/** Puts `text` on the clipboard. */
export async function copyText(text: string): Promise<void> {
    // Browsers have no `navigator.clipboard` on a page over plain HTTP from another device.
    if ((navigator.clipboard as Clipboard | undefined) !== undefined) return navigator.clipboard.writeText(text);
    const focused = document.activeElement;
    const area = document.createElement('textarea');
    area.value = text;
    // Nothing outside an open modal dialog takes the focus.
    (focused?.closest('dialog, [role=dialog], [popover]') ?? document.body).append(area);
    area.select();
    const isCopied = document.execCommand('copy');
    area.remove();
    if (focused instanceof HTMLElement) focused.focus();
    if (!isCopied) throw new Error('The browser refused to copy.');
}
