import { afterEach } from 'vite-plus/test';
import { oldClassesIn, oldClassesOn } from '@st/kit/old-classes';

// Fails each test in which the kit drew an element with a class the old stylesheets select (@st/kit/old-classes):
// the kit's own tests and the kit pages'. Watches the whole document, so what a test draws and removes is seen too.

const found = new Set<string>();

const record = (records: readonly MutationRecord[]) => {
    for (const each of records) {
        if (each.type === 'attributes') {
            const on = each.target instanceof Element ? oldClassesOn(each.target) : null;
            if (on !== null) found.add(on);
        } else {
            for (const node of each.addedNodes) {
                if (node instanceof Element) for (const on of oldClassesIn(node)) found.add(on);
            }
        }
    }
};

const observer = new MutationObserver(record);
observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });

afterEach(() => {
    record(observer.takeRecords());
    if (found.size === 0) return;
    const drawn = [...found];
    found.clear();
    throw new Error(`The kit drew elements with classes the old stylesheets select:\n${drawn.join('\n')}`);
});
