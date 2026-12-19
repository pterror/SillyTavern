import { view as cmView } from '../../live-editor-lib.js';
import { unclippedSpace } from '../util/unclipped-space.js';

const { tooltips } = cmView;

/**
 * Keeps tooltips (suggestions) within unclippedSpace(view.dom), so overflow-clipping ancestors don't cut them off.
 * @returns {import('@codemirror/state').Extension}
 */
export function editorTooltips() {
    return tooltips({ tooltipSpace: view => unclippedSpace(view.dom) });
}
