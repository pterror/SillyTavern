export type Quiet = {
    /** Runs it once this wasn't called for `ms`. */
    ask: () => void;
    /** Runs it at once, if it was asked for. */
    now: () => void;
    drop: () => void;
};

/** `run` once something that is asked for again and again pauses: typing, scrolling. */
export function onceQuiet(run: () => void, ms: number): Quiet {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drop = () => {
        clearTimeout(timer);
        timer = undefined;
    };
    const go = () => {
        drop();
        run();
    };
    return {
        ask() {
            drop();
            timer = setTimeout(go, ms);
        },
        now() {
            if (timer !== undefined) go();
        },
        drop,
    };
}
