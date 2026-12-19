/**
 * Shows jQuery UI autocomplete menus and select2 dropdowns as manual popovers anchored to their field while open, so
 * they render in the top layer like other floating surfaces.
 */

/** @param {Element} element */
function isInTopLayer(element) {
    return element.parentElement?.closest(':popover-open, dialog:modal') != null;
}

/**
 * @param {HTMLElement} element
 * @param {Element} source
 */
function showFrom(element, source) {
    if (!element.isConnected || isInTopLayer(element)) return;
    element.popover = 'manual';
    if (!element.matches(':popover-open')) element.showPopover({ source: /** @type {HTMLElement} */ (source) });
}

/** @param {HTMLElement | null | undefined} element */
function hide(element) {
    if (element?.matches(':popover-open')) element.hidePopover();
}

/**
 * Finds a select2 dropdown via the `aria-controls` of the select's `.select2-selection`.
 * @param {Element} select
 * @returns {HTMLElement | null}
 */
function select2Dropdown(select) {
    const controlled = select.nextElementSibling?.querySelector('.select2-selection')?.getAttribute('aria-controls');
    const results = controlled ? document.getElementById(controlled) : null;
    return /** @type {HTMLElement | null} */ (results?.closest('.select2-container') ?? null);
}

export function initWidgetPopovers() {
    $(document).on('autocompleteopen', (event) => {
        const field = $(event.target);
        const menu = field.autocomplete('widget')[0];
        showFrom(menu, event.target);
        // jQuery UI positioned the menu before it entered the top layer; reposition it relative to the viewport.
        $(menu).position({ ...field.autocomplete('option', 'position'), of: event.target });
    });
    $(document).on('autocompleteclose', (event) => hide($(event.target).autocomplete('widget')[0]));
    $(document).on('select2:open', (event) => {
        // select2:open may fire before select2 attaches the dropdown.
        queueMicrotask(() => {
            const dropdown = select2Dropdown(event.target);
            if (dropdown) showFrom(dropdown, event.target);
        });
    });
    $(document).on('select2:close', (event) => hide(select2Dropdown(event.target)));
}
