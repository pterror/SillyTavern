import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { format } from 'node:util';
import seedrandom from 'seedrandom';
import { buildFromRawEnv, captureWarnings, macroState } from './util/macro-env.js';
import { buildEnv } from '../src/macro-substitution.js';
import { getStringHash } from '/scripts/hash-utils.js';
import { MacroEngine } from '/scripts/macros/engine/MacroEngine.js';
import { MacroCategory, MacroRegistry } from '/scripts/macros/engine/MacroRegistry.js';

/** @type {Map<string, string>} the values the test macros keep, by name, for one test */
const kept = new Map();
beforeEach(() => kept.clear());

MacroRegistry.registerMacro('testset', {
    unnamedArgs: [{ name: 'name' }, { name: 'value' }],
    description: 'Keeps a value under a name.',
    handler: ({ unnamedArgs: [name, value] }) => {
        kept.set(name, value);
        return '';
    },
});
MacroRegistry.registerMacro('testget', {
    unnamedArgs: [{ name: 'name' }],
    description: 'The value kept under a name.',
    handler: ({ unnamedArgs: [name] }) => kept.get(name) ?? '',
});
MacroRegistry.registerMacro('testadd', {
    unnamedArgs: [{ name: 'name' }, { name: 'value' }],
    description: 'Adds a number to the one kept under a name.',
    handler: ({ unnamedArgs: [name, value] }) => {
        kept.set(name, String(Number(kept.get(name) ?? 0) + Number(value)));
        return '';
    },
});

describe('MacroEngine', () => {
    describe('Basic evaluation', () => {
        test('should return input unchanged when there are no macros', async () => {
            const input = 'Hello world, no macros here.';
            const output = await evaluateWithEngine(input);
            expect(output).toBe(input);
        });

        test('should evaluate a simple macro without arguments', async () => {
            const input = 'Start {{newline}} end.';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Start \n end.');
        });

        test('should evaluate multiple macros in order', async () => {
            const input = 'A {{testset::test::4}}{{testget::test}} B {{testset::test::2}}{{testget::test}} C';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('A 4 B 2 C');
        });
    });

    describe('Unnamed arguments', () => {
        test('should handle normal double-colon separated unnamed argument', async () => {
            const input = 'Reversed: {{reverse::abc}}!';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Reversed: cba!');
        });

        test('should handle (legacy) colon separated unnamed argument', async () => {
            const input = 'Reversed: {{reverse:abc}}!';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Reversed: cba!');
        });

        test('should handle (legacy) colon separated argument as only one, even with more separators (double colon)', async () => {
            const input = 'Reversed: {{reverse:abc::def}}!';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Reversed: fed::cba!');
        });

        test('should handle (legacy) colon separated argument as only one, even with more separators (single colon)', async () => {
            const input = 'Reversed: {{reverse:abc:def}}!';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Reversed: fed:cba!');
        });

        test('should handle (legacy) whitespace separated unnamed argument', async () => {
            const input = 'Values: {{roll 1d1}}!';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Values: 1!');
        });

        test('should handle (legacy) whitespace separated unnamed argument as only one, even with more separators (space)', async () => {
            const input = 'Values: {{reverse abc def}}!';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Values: fed cba!');
        });

        test('should support multi-line arguments for macros', async () => {
            const input = 'Result: {{reverse::first line\nsecond line}}'; // "\n" becomes a real newline in the macro argument
            const output = await evaluateWithEngine(input);

            const original = 'first line\nsecond line';
            const expectedReversed = Array.from(original).reverse().join('');
            expect(output).toBe(`Result: ${expectedReversed}`);
        });
    });

    describe('Nested macros', () => {
        test('should resolve nested macros inside arguments inside-out', async () => {
            const input = 'Result: {{testset::test::0}}{{reverse::{{testadd::test::100}}{{testget::test}}}}{{testset::test::0}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Result: 001');
        });

        // {{wrap::{{upper::x}}::[::]}} -> '[X]'
        test('should resolve nested macros across multiple arguments', async () => {
            const input = 'Result: {{testset::addvname::test}}{{testadd::{{testget::addvname}}::{{testset::test::5}}{{testget::test}}}}{{testget::test}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Result: 10');
        });
    });

    describe('Unknown macros', () => {
        test('should keep unknown macro syntax but resolve nested macros inside it', async () => {
            const input = 'Test: {{unknown::{{newline}}}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Test: {{unknown::\n}}');
        });

        test('should keep surrounding text inside unknown macros intact', async () => {
            const input = 'Test: {{unknown::my {{newline}} example}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Test: {{unknown::my \n example}}');
        });
    });

    describe('Comment macro', () => {
        test('should remove single-line comments with simple body', async () => {
            const input = 'Hello{{// comment}}World';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('HelloWorld');
        });

        test('should accept non-word characters immediately after //', async () => {
            const input = 'A{{//!@#$%^&*()_+}}B';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('AB');
        });

        test('should ignore additional // sequences inside the comment body', async () => {
            const input = 'X{{//comment with // extra // slashes}}Y';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('XY');
        });

        test('should support multi-line comment bodies', async () => {
            const input = 'Start{{// line one\nline two\nline three}}End';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('StartEnd');
        });

        describe('Scoped comment macro', () => {
            test('should remove scoped comment block (basic)', async () => {
                const input = 'Before{{//}}This entire block is a comment.{{///}}After';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('BeforeAfter');
            });

            test('should remove scoped comment block spanning multiple lines', async () => {
                const input = 'Start\n{{//}}\n  This entire block is a comment.\n  It can span multiple lines.\n{{///}}\nEnd';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Start\n\nEnd');
            });

            test('should remove scoped comment block with extra slashes in closing tag', async () => {
                const input = 'A{{//}}ignored{{////}}B';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('AB');
            });

            test('should remove scoped comment block with macros inside (macros not evaluated)', async () => {
                const input = 'X{{//}}{{user}} should be ignored{{///}}Y';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('XY');
            });

            test('should not treat bare {{//}} without matching closer as scoped', async () => {
                const input = 'A{{// just a comment}}B';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('AB');
            });

            test('should handle scoped comment adjacent to other text and macros', async () => {
                const input = '{{user}}{{//}}ignored block{{///}}{{user}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('UserUser');
            });
        });
    });

    describe('Trim macro', () => {
        test('should trim content inside scoped trim macro', async () => {
            const input = '{{trim}}  hello world  {{/trim}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('hello world');
        });

        test('should trim leading whitespace in scoped trim', async () => {
            const input = '{{trim}}\n\n  content{{/trim}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('content');
        });

        test('should trim trailing whitespace in scoped trim', async () => {
            const input = '{{trim}}content  \n\n{{/trim}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('content');
        });

        test('should handle scoped trim with macros inside', async () => {
            const input = '{{trim}}  Hello {{user}}  {{/trim}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Hello User');
        });

        test('should handle nested scoped trim', async () => {
            const input = '{{trim}}  outer {{trim}}  inner  {{/trim}} outer  {{/trim}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('outer inner outer');
        });
    });

    describe('Legacy compatibility', () => {
        test('should strip trim macro and surrounding newlines (legacy behavior)', async () => {
            const input = 'foo\n\n{{trim}}\n\nbar';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('foobar');
        });

        test('should handle multiple trim macros in a single string', async () => {
            const input = 'A\n\n{{trim}}\n\nB\n\n{{trim}}\n\nC';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('ABC');
        });

        test('should support legacy time macro with positive offset via pre-processing', async () => {
            const input = 'Time: {{time_UTC+2}}';
            const output = await evaluateWithEngine(input);

            // After pre-processing, this should behave like {{time::UTC+2}} and be resolved by the time macro.
            // We only assert that the placeholder was consumed and some non-empty value was produced.
            expect(output).not.toBe(input);
            expect(output.startsWith('Time: ')).toBeTruthy();
            expect(output.length).toBeGreaterThan('Time: '.length);
        });

        test('should support legacy time macro with negative offset via pre-processing', async () => {
            const input = 'Time: {{time_UTC-10}}';
            const output = await evaluateWithEngine(input);

            expect(output).not.toBe(input);
            expect(output.startsWith('Time: ')).toBeTruthy();
            expect(output.length).toBeGreaterThan('Time: '.length);
        });

        test('should support legacy <USER> marker via pre-processing', async () => {
            const input = 'Hello <USER>!';
            const output = await evaluateWithEngine(input);

            // In the default test env, name1Override is "User".
            expect(output).toBe('Hello User!');
        });

        test('should support legacy <BOT> and <CHAR> markers via pre-processing', async () => {
            const input = 'Bot: <BOT>, Char: <CHAR>.';
            const output = await evaluateWithEngine(input);

            // In the default test env, name2Override is "Character".
            expect(output).toBe('Bot: Character, Char: Character.');
        });

        test('should support legacy <GROUP> and <CHARIFNOTGROUP> markers via pre-processing (non-group fallback)', async () => {
            const input = 'Group: <GROUP>, CharIfNotGroup: <CHARIFNOTGROUP>.';
            const output = await evaluateWithEngine(input);

            // Without an active group, both markers fall back to the current character name.
            expect(output).toBe('Group: Character, CharIfNotGroup: Character.');
        });
    });

    describe('Bracket handling around macros', () => {
        test('should allow single opening brace inside macro arguments', async () => {
            const input = 'Test§ {{reverse::my { test}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            // "my { test" reversed becomes "tset { ym"
            expect(output).toBe('Test§ tset { ym');

            const EXPECT_WARNINGS = false;
            const EXPECT_ERRORS = false;
            expect(hasMacroWarnings).toBe(EXPECT_WARNINGS);
            expect(hasMacroErrors).toBe(EXPECT_ERRORS);
        });

        test('should allow single closing brace inside macro arguments', async () => {
            const input = 'Test§ {{reverse::my } test}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            // "my } test" reversed becomes "tset } ym"
            expect(output).toBe('Test§ tset } ym');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should treat unterminated macro with identifier at end of input as plain text', async () => {
            const input = 'Test {{ hehe';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe(input);

            expect(hasMacroWarnings).toBe(true);
            expect(hasMacroErrors).toBe(false);
        });

        test('should treat invalid macro start as plain text when followed by non-identifier characters', async () => {
            const input = 'Test {{§§ hehe';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe(input);

            expect(hasMacroWarnings).toBe(false); // Doesn't even try to recognize this as a macro, doesn't look like one. No warning is fine
            expect(hasMacroErrors).toBe(false);
        });

        test('should treat unterminated macro in the middle of the string as plain text', async () => {
            const input = 'Before {{ hehe After';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe(input);

            expect(hasMacroWarnings).toBe(true);
            expect(hasMacroErrors).toBe(false);
        });

        test('should treat dangling macro start as text and still evaluate subsequent macro', async () => {
            const input = 'Test {{ hehe {{user}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            // Default test env uses name1Override = "User" and name2Override = "Character".
            expect(output).toBe('Test {{ hehe User');

            expect(hasMacroWarnings).toBe(true);
            expect(hasMacroErrors).toBe(false);
        });

        test('should ignore invalid macro start but still evaluate following valid macro', async () => {
            const input = 'Test {{&& hehe {{user}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            // Default test env uses name1Override = "User" and name2Override = "Character".
            expect(output).toBe('Test {{&& hehe User');

            expect(hasMacroWarnings).toBe(false); // Doesn't even try to recognize this as a macro, doesn't look like one. No warning is fine
            expect(hasMacroErrors).toBe(false);
        });

        test('should allow single opening brace immediately before a macro', async () => {
            const input = '{{{char}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            // One literal '{' plus the resolved character name.
            expect(output).toBe('{Character');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should allow single closing brace immediately after a macro', async () => {
            const input = '{{char}}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('Character}');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should allow single braces around a macro', async () => {
            const input = '{{{char}}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('{Character}');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should allow double opening braces immediately before a macro', async () => {
            const input = '{{{{char}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('{{Character');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should allow double closing braces immediately after a macro', async () => {
            const input = '{{char}}}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('Character}}');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should allow double braces around a macro', async () => {
            const input = '{{{{char}}}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('{{Character}}');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should resolve nested macro inside argument with surrounding braces', async () => {
            const input = 'Result: {{reverse::pre-{ {{user}} }-post}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            // Argument "pre-{ User }-post" reversed becomes "tsop-} resU {-erp".
            expect(output).toBe('Result: tsop-} resU {-erp');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should handle adjacent macros with no separator', async () => {
            const input = '{{char}}{{user}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('CharacterUser');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should handle macros separated only by surrounding braces', async () => {
            const input = '{{char}}{ {{user}} }';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('Character{ User }');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should handle Windows newlines with braces near macros', async () => {
            const input = 'Line1 {{char}}\r\n{Line2}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('Line1 Character\r\n{Line2}');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should treat stray closing braces outside macros as plain text', async () => {
            const input = 'Foo }} bar';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe(input);

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should keep stray closing braces and still evaluate following macro', async () => {
            const input = 'Foo }} {{user}}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('Foo }} User');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });

        test('should handle stray closing braces before macros as plain text', async () => {
            const input = 'Foo {{user}} }}';
            const { output, hasMacroWarnings, hasMacroErrors } = await evaluateWithEngineAndCaptureMacroLogs(input);

            expect(output).toBe('Foo User }}');

            expect(hasMacroWarnings).toBe(false);
            expect(hasMacroErrors).toBe(false);
        });
    });

    describe('Arity errors', () => {
        test('should not resolve macro without arguments when called with arguments', async () => {
            /** @type {string[]} */
            const warnings = [];
            captureWarnings(warnings);

            const input = 'Start {{char::extra}} end.';
            const output = await evaluateWithEngine(input);

            // Macro text should remain unchanged
            expect(output).toBe(input);

            // Should have logged an arity warning for char
            expect(warnings.some(w => w.includes('Macro "char"') && w.includes('unnamed arguments'))).toBeTruthy();
        });

        test('should not resolve reverse when called without arguments', async () => {
            /** @type {string[]} */
            const warnings = [];
            captureWarnings(warnings);

            const input = 'Result: {{reverse}}';
            const output = await evaluateWithEngine(input);

            expect(output).toBe(input);

            expect(warnings.some(w => w.includes('Macro "reverse"') && w.includes('unnamed arguments'))).toBeTruthy();
        });

        test('should not resolve reverse when called with too many arguments', async () => {
            /** @type {string[]} */
            const warnings = [];
            captureWarnings(warnings);

            const input = 'Result: {{reverse::a::b}}';
            const output = await evaluateWithEngine(input);

            // Macro text should remain unchanged when extra unnamed args are provided
            expect(output).toBe(input);

            // Should have logged an arity warning for reverse
            expect(warnings.some(w => w.includes('Macro "reverse"') && w.includes('unnamed arguments'))).toBeTruthy();
        });

        test('should not resolve list-bounded macro when called outside list bounds', async () => {
            /** @type {string[]} */
            const warnings = [];
            captureWarnings(warnings);

            // Register a temporary macro with explicit list bounds: exactly 1 required + 1-2 list args
            MacroRegistry.unregisterMacro('test-list-bounds');
            MacroRegistry.registerMacro('test-list-bounds', {
                unnamedArgs: 1,
                list: { min: 1, max: 2 },
                description: 'Test macro for list bounds.',
                handler: ({ unnamedArgs, list }) => {
                    const all = [...unnamedArgs, ...(list ?? [])];
                    return all.join('|');
                },
            });


            // First macro: too few list args (only required arg)
            // Second macro: too many list args (required arg + 3 list entries)
            const input = 'A {{test-list-bounds::base}} B {{test-list-bounds::base::x::y::z}}';
            const output = await evaluateWithEngine(input);

            // Both macros should remain unchanged in the output
            expect(output).toBe(input);

            const testWarnings = warnings.filter(w => w.includes('Macro "test-list-bounds"') && w.includes('unnamed arguments'));
            // We expect one warning for each invalid invocation (too few and too many list args)
            expect(testWarnings.length).toBe(2);
        });

        test('should resolve nested macros in arguments, even though the outer macro has wrong number of arguments', async () => {
            // Macro {{user ....}} will fail, because it has no args, but {{char}} should still resolve
            const input = 'Result: {{user Something {{char}}}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Result: {{user Something Character}}');
        });

    });

    describe('Type validation', () => {
        test('should not resolve strict typed macro when argument type is invalid', async () => {
            /** @type {string[]} */
            const warnings = [];
            captureWarnings(warnings);

            MacroRegistry.unregisterMacro('test-int-strict');
            MacroRegistry.registerMacro('test-int-strict', {
                unnamedArgs: [
                    { name: 'value', type: 'integer', description: 'Must be an integer.' },
                ],
                strictArgs: true,
                description: 'Strict integer macro for testing type validation.',
                handler: ({ unnamedArgs: [value] }) => `#${value}#`,
            });


            const input = 'Value: {{test-int-strict::abc}}';
            const output = await evaluateWithEngine(input);

            // Strict typed macro should leave the text unchanged when the argument is invalid
            expect(output).toBe(input);

            // A runtime type validation warning should be logged
            expect(warnings.some(w => w.includes('Macro "test-int-strict"') && w.includes('expected type integer'))).toBeTruthy();
        });

        test('should resolve non-strict typed macro when argument type is invalid but still log warning', async () => {
            /** @type {string[]} */
            const warnings = [];
            captureWarnings(warnings);

            MacroRegistry.unregisterMacro('test-int-nonstrict');
            MacroRegistry.registerMacro('test-int-nonstrict', {
                unnamedArgs: [
                    { name: 'value', type: 'integer', description: 'Must be an integer.' },
                ],
                strictArgs: false,
                description: 'Non-strict integer macro for testing type validation.',
                handler: ({ unnamedArgs: [value] }) => `#${value}#`,
            });


            const input = 'Value: {{test-int-nonstrict::abc}}';
            const output = await evaluateWithEngine(input);

            // Non-strict typed macro should still execute, even with invalid type
            expect(output).toBe('Value: #abc#');

            // A runtime type validation warning should still be logged
            expect(warnings.some(w => w.includes('Macro "test-int-nonstrict"') && w.includes('expected type integer'))).toBeTruthy();
        });
    });

    describe('Environment', () => {
        test('should expose original content as env.content to macro handlers', async () => {
            const input = '{{env-content}}';
            const originalContent = 'This is the full original input string.';

            MacroRegistry.unregisterMacro('env-content');
            MacroRegistry.registerMacro('env-content', {
                description: 'Test macro that returns env.content.',
                handler: ({ env }) => env.content,
            });

            const rawEnv = {
                content: originalContent,
            };
            const env = buildFromRawEnv(rawEnv);

            const output = MacroEngine.evaluate(input, env);


            expect(output).toBe(originalContent);
        });
    });

    describe('Deterministic pick macro', () => {
        /** Fixed chat ID hash used across all pick tests for deterministic behavior */
        const TEST_CHAT_ID_HASH = 123456;

        /**
         * Registers a pick macro that returns the seed string it picks with, beside the pick.
         */
        function registerTestablePick() {
            if (MacroRegistry.getMacro('testablePick')) return;

            MacroRegistry.registerMacro('testablePick', {
                category: MacroCategory.RANDOM,
                list: true,
                description: 'Test version of pick that returns the seed string for verification.',
                handler: ({ list, globalOffset, env }) => {
                    const chatIdHash = env.state.chatMetadata.chat_id_hash ?? 0;
                    const rerollSeed = env.state.chatMetadata.pick_reroll_seed || null;
                    const combinedSeedString = [chatIdHash, env.contentHash, globalOffset, rerollSeed].filter(it => it !== null).join('-');
                    const rng = seedrandom(String(getStringHash(combinedSeedString)));
                    return `seed:${combinedSeedString}|pick:${list[Math.floor(rng() * list.length)]}`;
                },
            });
        }

        beforeEach(() => {
            macroState.chatMetadata.chat_id_hash = TEST_CHAT_ID_HASH;
        });

        test('seeds from the chat\'s opening, the same for a card greeting and the stored opening holding it', async () => {
            const input = 'Pick {{pick::a::b::c::d::e::f::g::h}} and {{pick::a::b::c::d::e::f::g::h}}.';
            /** @param {Record<string, any>} opening */
            const pickedUnder = async opening => {
                delete macroState.chatMetadata.chat_id_hash;
                return MacroEngine.evaluate(input, buildEnv(input, { chat: [opening], chatMetadata: macroState.chatMetadata }));
            };
            const greeting = { mes: 'Hello.', extra: { greeting_id: 2 } };
            const unstored = await pickedUnder({ ...greeting, node_id: 'card:2:ann.png' });
            expect(await pickedUnder({ ...greeting, node_id: '0190a1b2-0000-7000-8000-000000000a01' })).toBe(unstored);
            expect(macroState.chatMetadata.chat_id_hash).toBe(getStringHash('card:2'));

            await pickedUnder({ ...greeting, node_id: '0190a1b2-0000-7000-8000-000000000a01', original_avatar: 'bo.png' });
            expect(macroState.chatMetadata.chat_id_hash).toBe(getStringHash('card:2:bo.png'));
            await pickedUnder({ mes: 'Written.', extra: {}, node_id: '0190a1b2-0000-7000-8000-000000000a02' });
            expect(macroState.chatMetadata.chat_id_hash).toBe(getStringHash('0190a1b2-0000-7000-8000-000000000a02'));
        });

        test('should return stable results for the same chat and content', async () => {
            const input = 'Choices: {{pick::red::green::blue}}, {{pick::red::green::blue}}.';

            const output1 = await evaluateWithEngine(input);
            const output2 = await evaluateWithEngine(input);

            // Deterministic: same chat and same content should yield identical output
            expect(output1).toBe(output2);

            // Sanity check: both picks should resolve to one of the provided options
            const match = output1.match(/Choices: ([^,]+), ([^.]+)\./);
            expect(match).not.toBeNull();
            if (!match) return;

            const first = match[1].trim();
            const second = match[2].trim();
            const options = ['red', 'green', 'blue'];

            expect(options.includes(first)).toBeTruthy();
            expect(options.includes(second)).toBeTruthy();
        });

        test('should use different seeds for identical picks at different positions', async () => {
            await registerTestablePick();

            const input = '{{testablePick::A::B::C}}###{{testablePick::A::B::C}}';
            const env = buildFromRawEnv({ content: input });
            const output = MacroEngine.evaluate(input, env);


            const parts = output.split('###');
            expect(parts.length).toBe(2);

            // Extract seeds from both results
            const seed1 = parts[0].match(/seed:([^|]+)/)?.[1];
            const seed2 = parts[1].match(/seed:([^|]+)/)?.[1];

            expect(seed1).toBeTruthy();
            expect(seed2).toBeTruthy();
            // Seeds must be different because the macros are at different positions
            expect(seed1).not.toBe(seed2);

            // Verify picked values are valid options
            const pick1 = parts[0].match(/pick:(\w+)/)?.[1];
            const pick2 = parts[1].match(/pick:(\w+)/)?.[1];
            const options = ['A', 'B', 'C'];
            expect(options.includes(pick1 ?? '')).toBeTruthy();
            expect(options.includes(pick2 ?? '')).toBeTruthy();
        });

        test('should use different seeds for identical picks inside different scoped macros at the same offset', async () => {
            await registerTestablePick();

            // Key regression test: picks inside scoped content must use global offsets
            // Two identical pick macros inside different testset scopes
            // Before the fix, both would get startOffset=0 relative to their argument
            // After the fix, they get different globalOffset values
            const input = '{{testset::first}}{{testablePick::A::B::C}}{{/testset}}{{testset::second}}{{testablePick::A::B::C}}{{/testset}}{{testget::first}}###{{testget::second}}';
            const env = buildFromRawEnv({ content: input });
            const output = MacroEngine.evaluate(input, env);


            const parts = output.split('###');
            expect(parts.length).toBe(2);

            const seed1 = parts[0].match(/seed:([^|]+)/)?.[1];
            const seed2 = parts[1].match(/seed:([^|]+)/)?.[1];

            expect(seed1).toBeTruthy();
            expect(seed2).toBeTruthy();
            // Seeds must be different - this is the key assertion for the fix
            expect(seed1).not.toBe(seed2);
        });

        test('should use different seeds for identical picks in inline arguments', async () => {
            await registerTestablePick();

            // Two identical pick macros inside different testset inline arguments
            const input = '{{testset::first::{{testablePick::A::B::C}}}}{{testset::second::{{testablePick::A::B::C}}}}{{testget::first}}###{{testget::second}}';
            const env = buildFromRawEnv({ content: input });
            const output = MacroEngine.evaluate(input, env);


            const parts = output.split('###');
            expect(parts.length).toBe(2);

            const seed1 = parts[0].match(/seed:([^|]+)/)?.[1];
            const seed2 = parts[1].match(/seed:([^|]+)/)?.[1];

            expect(seed1).toBeTruthy();
            expect(seed2).toBeTruthy();
            // Seeds must be different due to different global offsets
            expect(seed1).not.toBe(seed2);
        });

        test('should maintain stability across evaluations for picks in scoped content', async () => {
            // Picks inside scoped content should still be deterministic (same result each time)
            const input = '{{testset::val}}{{pick::X::Y::Z}}{{/testset}}{{testget::val}}';
            const env1 = buildFromRawEnv({ content: input });
            const env2 = buildFromRawEnv({ content: input });
            const result1 = MacroEngine.evaluate(input, env1);
            const result2 = MacroEngine.evaluate(input, env2);
            const outputs = [result1, result2];


            // Same input should produce same output (deterministic)
            expect(outputs[0]).toBe(outputs[1]);
            // Should be one of the valid options
            expect(['X', 'Y', 'Z'].includes(outputs[0])).toBeTruthy();
        });

        test('should use different seeds for identical picks inside different if blocks (delayArgResolution)', async () => {
            await registerTestablePick();

            // Key regression test: picks inside {{if}} blocks use resolve() which must preserve globalOffset
            // This tests the fix for macros with delayArgResolution that call resolve() internally
            // Two identical pick macros inside different if blocks
            // Before the fix, both would get contextOffset=0 when resolve() was called
            // After the fix, resolve() passes the caller's globalOffset as contextOffset
            const input = '{{if true}}{{testablePick::A::B::C}}{{/if}}###{{if true}}{{testablePick::A::B::C}}{{/if}}';
            const env = buildFromRawEnv({ content: input });
            const output = MacroEngine.evaluate(input, env);


            const parts = output.split('###');
            expect(parts.length).toBe(2);

            const seed1 = parts[0].match(/seed:([^|]+)/)?.[1];
            const seed2 = parts[1].match(/seed:([^|]+)/)?.[1];

            expect(seed1).toBeTruthy();
            expect(seed2).toBeTruthy();
            // Seeds must be different because the {{if}} blocks are at different positions
            expect(seed1).not.toBe(seed2);
        });

        test('should maintain stability for picks inside if blocks across evaluations', async () => {
            // Picks inside if blocks should still be deterministic
            const input = '{{if true}}{{pick::X::Y::Z}}{{/if}}';
            const env1 = buildFromRawEnv({ content: input });
            const env2 = buildFromRawEnv({ content: input });
            const result1 = MacroEngine.evaluate(input, env1);
            const result2 = MacroEngine.evaluate(input, env2);
            const outputs = [result1, result2];


            // Same input should produce same output (deterministic)
            expect(outputs[0]).toBe(outputs[1]);
            // Should be one of the valid options
            expect(['X', 'Y', 'Z'].includes(outputs[0])).toBeTruthy();
        });
    });

    describe('Dynamic macros', () => {
        describe('String value dynamic macros', () => {
            test('should resolve dynamic macro with string value', async () => {
                const rawEnv = {
                    content: 'Test: {{myvalue}}',
                    dynamicMacros: {
                        myvalue: 'hello world',
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('Test: {{myvalue}}', env);


                expect(output).toBe('Test: hello world');
            });

            test('should resolve dynamic macro with numeric value converted to string', async () => {
                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        num: 42,
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('Value: {{num}}', env);


                expect(output).toBe('Value: 42');
            });

            test('should not resolve string dynamic macro when called with arguments', async () => {
                const warnings = [];
                captureWarnings(warnings);

                const input = 'Dyn: {{myvalue::extra}}';
                const rawEnv = {
                    content: input,
                    dynamicMacros: { myvalue: 'hello' },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate(input, env);


                expect(output).toBe(input);
                expect(warnings.some(w => w.includes('Macro "myvalue"') && w.includes('unnamed arguments'))).toBeTruthy();
            });
        });

        describe('Handler function dynamic macros', () => {
            test('should resolve dynamic macro with handler function', async () => {
                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        dyn: () => 'handler result',
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('Result: {{dyn}}', env);


                expect(output).toBe('Result: handler result');
            });

            test('should pass execution context to handler function', async () => {
                const rawEnv = {
                    content: 'full content here',
                    dynamicMacros: {
                        dyn: (ctx) => `name=${ctx.name}, content=${ctx.env.content}`,
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('{{dyn}}', env);


                expect(output).toBe('name=dyn, content=full content here');
            });

            test('should not resolve handler dynamic macro when called with arguments due to strict arity', async () => {
                const warnings = [];
                captureWarnings(warnings);

                const input = 'Dyn: {{dyn::extra}}';
                const rawEnv = {
                    content: input,
                    dynamicMacros: {
                        dyn: () => 'OK',
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate(input, env);


                expect(output).toBe(input);
                expect(warnings.some(w => w.includes('Macro "dyn"') && w.includes('unnamed arguments'))).toBeTruthy();
            });
        });

        describe('MacroDefinitionOptions dynamic macros', () => {
            test('should resolve dynamic macro with MacroDefinitionOptions', async () => {
                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        greet: {
                            description: 'A greeting macro',
                            handler: () => 'Hello from options!',
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('{{greet}}', env);


                expect(output).toBe('Hello from options!');
            });

            test('should support unnamed arguments in dynamic macro with options', async () => {
                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        greet: {
                            unnamedArgs: [{ name: 'name' }],
                            handler: ({ unnamedArgs: [name] }) => `Hello, ${name}!`,
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('{{greet::World}}', env);


                expect(output).toBe('Hello, World!');
            });

            test('should support multiple unnamed arguments in dynamic macro', async () => {
                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        wrap: {
                            unnamedArgs: [
                                { name: 'content' },
                                { name: 'prefix' },
                                { name: 'suffix' },
                            ],
                            handler: ({ unnamedArgs: [content, prefix, suffix] }) => `${prefix}${content}${suffix}`,
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('{{wrap::hello::[::]}}', env);


                expect(output).toBe('[hello]');
            });

            test('should support optional arguments in dynamic macro', async () => {
                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        greet: {
                            unnamedArgs: [
                                { name: 'name' },
                                { name: 'greeting', optional: true, defaultValue: 'Hello' },
                            ],
                            handler: ({ unnamedArgs: [name, greeting] }) => `${greeting || 'Hello'}, ${name}!`,
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);

                const result1 = MacroEngine.evaluate('{{greet::World}}', env);
                const result2 = MacroEngine.evaluate('{{greet::World::Hi}}', env);
                const output = { result1, result2 };


                expect(output.result1).toBe('Hello, World!');
                expect(output.result2).toBe('Hi, World!');
            });

            test('should support list arguments in dynamic macro', async () => {
                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        join: {
                            unnamedArgs: [{ name: 'separator' }],
                            list: true,
                            handler: ({ unnamedArgs: [sep], list }) => list.join(sep),
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('{{join::-::a::b::c}}', env);


                expect(output).toBe('a-b-c');
            });

            test('should enforce type validation in dynamic macro with options', async () => {
                const warnings = [];
                captureWarnings(warnings);

                const input = '{{calc::abc}}';
                const rawEnv = {
                    content: input,
                    dynamicMacros: {
                        calc: {
                            unnamedArgs: [{ name: 'value', type: 'integer' }],
                            strictArgs: true,
                            handler: ({ unnamedArgs: [val] }) => `#${val}#`,
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate(input, env);


                expect(output).toBe(input);
                expect(warnings.some(w => w.includes('calc') && w.includes('expected type integer'))).toBeTruthy();
            });

            test('should respect strictArgs: false in dynamic macro with options', async () => {
                const warnings = [];
                captureWarnings(warnings);

                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        calc: {
                            unnamedArgs: [{ name: 'value', type: 'integer' }],
                            strictArgs: false,
                            handler: ({ unnamedArgs: [val] }) => `#${val}#`,
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('{{calc::abc}}', env);


                expect(output).toBe('#abc#');
                expect(warnings.some(w => w.includes('calc') && w.includes('expected type integer'))).toBeTruthy();
            });

            test('should fail arity check in dynamic macro with options when too few args', async () => {
                const warnings = [];
                captureWarnings(warnings);

                const input = '{{greet}}';
                const rawEnv = {
                    content: input,
                    dynamicMacros: {
                        greet: {
                            unnamedArgs: [{ name: 'name' }],
                            handler: ({ unnamedArgs: [name] }) => `Hello, ${name}!`,
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate(input, env);


                expect(output).toBe(input);
                expect(warnings.some(w => w.includes('greet') && w.includes('unnamed arguments'))).toBeTruthy();
            });

            test('should fail arity check in dynamic macro with options when too many args', async () => {
                const warnings = [];
                captureWarnings(warnings);

                const input = '{{greet::one::two}}';
                const rawEnv = {
                    content: input,
                    dynamicMacros: {
                        greet: {
                            unnamedArgs: [{ name: 'name' }],
                            handler: ({ unnamedArgs: [name] }) => `Hello, ${name}!`,
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate(input, env);


                expect(output).toBe(input);
                expect(warnings.some(w => w.includes('greet') && w.includes('unnamed arguments'))).toBeTruthy();
            });

            test('should handle invalid MacroDefinitionOptions gracefully', async () => {
                const warnings = [];
                captureWarnings(warnings);

                const input = '{{bad}}';
                const rawEnv = {
                    content: input,
                    dynamicMacros: {
                        bad: {
                            // Missing handler - should fail validation
                            unnamedArgs: 1,
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate(input, env);


                // Should remain unresolved since options are invalid
                expect(output).toBe(input);
                expect(warnings.some(w => w.includes('bad') && w.includes('is not defined correctly'))).toBeTruthy();
            });
        });

        describe('Dynamic macro priority and case sensitivity', () => {
            test('should override registered macro with dynamic macro of same name', async () => {
                const rawEnv = {
                    content: '',
                    name1Override: 'User',
                    dynamicMacros: {
                        user: 'DynamicUser',
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('{{user}}', env);


                expect(output).toBe('DynamicUser');
            });

            test('should match dynamic macro names case-insensitively', async () => {
                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        MyMacro: 'value',
                    },
                };
                const env = buildFromRawEnv(rawEnv);

                const r1 = MacroEngine.evaluate('{{MyMacro}}', env);
                const r2 = MacroEngine.evaluate('{{mymacro}}', env);
                const r3 = MacroEngine.evaluate('{{MYMACRO}}', env);
                const output = { r1, r2, r3 };


                expect(output.r1).toBe('value');
                expect(output.r2).toBe('value');
                expect(output.r3).toBe('value');
            });

            test('should resolve multiple different dynamic macros in same evaluation', async () => {
                const rawEnv = {
                    content: '',
                    dynamicMacros: {
                        a: 'alpha',
                        b: () => 'beta',
                        c: {
                            handler: () => 'gamma',
                        },
                    },
                };
                const env = buildFromRawEnv(rawEnv);
                const output = MacroEngine.evaluate('{{a}}-{{b}}-{{c}}', env);


                expect(output).toBe('alpha-beta-gamma');
            });
        });
    });

    describe('Macro flags', () => {
        test('should resolve macro with legacy hash flag (no effect)', async () => {
            // Legacy hash flag should be parsed but have no effect
            const input = 'Hello {{#user}}!';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Hello User!');
        });

        test('should keep unmatched closing block macro as raw text', async () => {
        // Closing block without matching opening should be kept as raw
            const input = '{{/unknown}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('{{/unknown}}');
        });

        test('should keep unmatched closing block macro for existing macro as raw text', async () => {
            // Closing block for a known macro (user) without matching opening should stay raw
            const input = '{{/user}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('{{/user}}');
        });

        test('should keep unmatched closing block macro with arguments as raw text', async () => {
            // Closing block with arguments should stay raw (closing macros don't take args anyway)
            const input = '{{/testget::test}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('{{/testget::test}}');
        });

        test('should keep closing macro raw when surrounded by other content', async () => {
            // Closing macro in middle of text should stay raw, other macros should resolve
            const input = 'Hello {{user}}, this {{/char}} is raw, bye {{char}}!';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Hello User, this {{/char}} is raw, bye Character!');
        });

        test('should resolve scoped macro while keeping unrelated closing raw', async () => {
            // Scoped macro resolves normally, unrelated closing stays raw
            const input = '{{testset::x}}value{{/testset}}{{/user}}{{testget::x}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('{{/user}}value');
        });

        test('should pass flags to macro handler', async () => {
            // Register a test macro that returns its flags
            MacroRegistry.unregisterMacro('test-flags');
            MacroRegistry.registerMacro('test-flags', {
                description: 'Test macro that returns its flags.',
                handler: ({ flags }) => {
                    const activeFlags = flags.raw.join(',') || 'none';
                    return `[${activeFlags}]`;
                },
            });

            const rawEnv = { content: '' };
            const env = buildFromRawEnv(rawEnv);

            const output = MacroEngine.evaluate('{{test-flags}} / {{!test-flags}} / {{!?test-flags}}', env);


            expect(output).toBe('[none] / [!] / [!,?]');
        });

        test('should correctly identify individual flags in handler', async () => {
            MacroRegistry.unregisterMacro('test-flag-check');
            MacroRegistry.registerMacro('test-flag-check', {
                description: 'Test macro that checks specific flags.',
                handler: ({ flags }) => {
                    const parts = [];
                    if (flags.immediate) parts.push('immediate');
                    if (flags.delayed) parts.push('delayed');
                    if (flags.filter) parts.push('filter');
                    if (flags.closingBlock) parts.push('closingBlock');
                    if (flags.preserveWhitespace) parts.push('preserveWhitespace');
                    return parts.join('+') || 'noflags';
                },
            });

            const rawEnv = { content: '' };
            const env = buildFromRawEnv(rawEnv);

            const results = [
                MacroEngine.evaluate('{{test-flag-check}}', env),
                MacroEngine.evaluate('{{!test-flag-check}}', env),
                MacroEngine.evaluate('{{?test-flag-check}}', env),
                MacroEngine.evaluate('{{>test-flag-check}}', env),
                // Note: {{/test-flag-check}} would stay raw (unmatched closing macro)
                MacroEngine.evaluate('{{#test-flag-check}}', env),
                MacroEngine.evaluate('{{!?>test-flag-check}}', env),
            ];
            const output = results.join(' | ');


            // Closing flag (/) is not tested here as standalone closing macros stay raw
            expect(output).toBe('noflags | immediate | delayed | filter | preserveWhitespace | immediate+delayed+filter');
        });

        test('should handle flags with arguments correctly', async () => {
            const input = '{{!reverse::hello}}';
            const output = await evaluateWithEngine(input);
            // The flag should not affect the macro resolution
            expect(output).toBe('olleh');
        });

        test('should handle multiple flags with whitespace', async () => {
            MacroRegistry.unregisterMacro('test-flags-ws');
            MacroRegistry.registerMacro('test-flags-ws', {
                description: 'Test macro for flags with whitespace.',
                handler: ({ flags }) => flags.raw.length.toString(),
            });

            const rawEnv = { content: '' };
            const env = buildFromRawEnv(rawEnv);

            const output = MacroEngine.evaluate('{{ ! ? > test-flags-ws }}', env);


            expect(output).toBe('3');
        });
    });

    describe('Scoped macros', () => {
        test('should merge scoped content as last unnamed argument', async () => {
            const input = '{{testset::myvar}}Hello World{{/testset}}{{testget::myvar}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Hello World');
        });

        test('should be equivalent to inline argument syntax', async () => {
            const input1 = '{{testset::myvar::test value}}{{testget::myvar}}';
            const input2 = '{{testset::myvar}}test value{{/testset}}{{testget::myvar}}';

            const output1 = await evaluateWithEngine(input1);
            const output2 = await evaluateWithEngine(input2);

            expect(output1).toBe(output2);
        });

        test('should resolve nested macros inside scoped content', async () => {
            const input = '{{testset::myvar}}Hello {{user}}!{{/testset}}{{testget::myvar}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Hello User!');
        });

        test('should handle nested scoped macros with same name', async () => {
            // Outer scope sets 'outer', inner scope sets 'inner'
            // Since testset returns '', the inner macro contributes nothing to outer's content
            const input = '{{testset::outer}}before {{testset::inner}}nested{{/testset}} after{{/testset}}{{testget::outer}} | {{testget::inner}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('before  after | nested'); // Note: double space where inner testset was
        });

        test('should handle multiple independent scoped macros', async () => {
            const input = '{{testset::a}}first{{/testset}}{{testset::b}}second{{/testset}}[{{testget::a}}][{{testget::b}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[first][second]');
        });

        test('should keep unmatched closing tag as raw text', async () => {
            const input = 'Before {{/testset}} After';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Before {{/testset}} After');
        });

        test('should keep second closing tag as raw when already closed', async () => {
            const input = '{{testset::myvar}}content{{/testset}}{{/testset}}{{testget::myvar}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('{{/testset}}content');
        });

        test('should work with empty scoped content', async () => {
            const input = '{{testset::empty}}{{/testset}}[{{testget::empty}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[]');
        });

        test('should work with multi-line scoped content', async () => {
            const input = '{{testset::multi}}Line 1\nLine 2\nLine 3{{/testset}}{{testget::multi}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Line 1\nLine 2\nLine 3');
        });

        test('should preserve plaintext around scoped macros', async () => {
            const input = 'Before {{testset::x}}value{{/testset}} After {{testget::x}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Before  After value');
        });

        test('should handle deeply nested scoped macros', async () => {
            // Since testset returns '', nested testsets contribute nothing to parent content
            // l3 = "C", l2 = "B" + "" + "B" = "BB", l1 = "A" + "" + "A" = "AA"
            const input = '{{testset::l1}}A{{testset::l2}}B{{testset::l3}}C{{/testset}}B{{/testset}}A{{/testset}}{{testget::l1}}|{{testget::l2}}|{{testget::l3}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('AA|BB|C');
        });

        test('should handle scoped macro with existing arguments', async () => {
            // reverse takes 1 arg; scoped content becomes the only arg
            const input = '{{reverse}}hello{{/reverse}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('olleh');
        });

        test('should not match closing tag for different macro name', async () => {
            // Opening testset, closing testget - should not match
            const input = '{{testset::x}}content{{/testget}}{{testget::x}}';
            const output = await evaluateWithEngine(input);
            // testset without proper closing keeps looking, finds none, so it stays as is
            // testget closing has no opener, stays as raw
            expect(output).toBe('{{testset::x}}content{{/testget}}');
        });

        test('should handle scoped content with special characters', async () => {
            const input = '{{testset::special}}Hello { world } :: test{{/testset}}{{testget::special}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('Hello { world } :: test');
        });

        test('should set isScoped to true for scoped macro invocation', async () => {
            MacroRegistry.unregisterMacro('test-isscoped');
            MacroRegistry.registerMacro('test-isscoped', {
                description: 'Test macro that reports isScoped value.',
                unnamedArgs: [{ name: 'content', type: 'string', description: 'Content' }],
                handler: ({ isScoped }) => `isScoped:${isScoped}`,
            });

            const rawEnv = { content: '' };
            const env = buildFromRawEnv(rawEnv);
            const output = MacroEngine.evaluate('{{test-isscoped}}content{{/test-isscoped}}', env);

            expect(output).toBe('isScoped:true');
        });

        test('should set isScoped to false for inline argument syntax', async () => {
            MacroRegistry.unregisterMacro('test-isscoped');
            MacroRegistry.registerMacro('test-isscoped', {
                description: 'Test macro that reports isScoped value.',
                unnamedArgs: [{ name: 'content', type: 'string', description: 'Content' }],
                handler: ({ isScoped }) => `isScoped:${isScoped}`,
            });

            const rawEnv = { content: '' };
            const env = buildFromRawEnv(rawEnv);
            const output = MacroEngine.evaluate('{{test-isscoped::content}}', env);

            expect(output).toBe('isScoped:false');
        });

        test('should keep scoped macro raw when macro accepts no arguments', async () => {
            // {{user}} takes no arguments, so {{user}}content{{/user}} should stay raw
            // But content inside should still resolve
            const input = '{{user}}Hello {{char}}!{{/user}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('{{user}}Hello Character!{{/user}}');
        });

        test('should keep scoped macro raw when argument count exceeds maximum', async () => {
            // testset takes 2 args (name, value). With scoped content as 3rd arg, it exceeds max.
            // When already at max args, scoped content would be extra - should stay raw
            const input = '{{testset::myvar::existing}}extra{{/testset}}{{testget::myvar}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('{{testset::myvar::existing}}extra{{/testset}}');
        });

        test('should keep scoped macro raw when argument count is below minimum', async () => {
            // Register a macro that requires exactly 3 arguments
            MacroRegistry.unregisterMacro('test-3args');
            MacroRegistry.registerMacro('test-3args', {
                description: 'Test macro requiring 3 arguments.',
                unnamedArgs: [
                    { name: 'a', type: 'string', description: 'First' },
                    { name: 'b', type: 'string', description: 'Second' },
                    { name: 'c', type: 'string', description: 'Third' },
                ],
                handler: ({ unnamedArgs: [a, b, c] }) => `${a}-${b}-${c}`,
            });

            const rawEnv = { content: '' };
            const env = buildFromRawEnv(rawEnv);
            // Only 2 args (1 inline + 1 scoped), but needs 3 - should stay raw
            const output = MacroEngine.evaluate('{{test-3args::first}}second{{/test-3args}}', env);

            expect(output).toBe('{{test-3args::first}}second{{/test-3args}}');
        });

        test('should evaluate inner macros before outer macro in scoped content', async () => {
            // Track evaluation order
            const evalOrder = [];

            MacroRegistry.unregisterMacro('test-outer');
            MacroRegistry.registerMacro('test-outer', {
                description: 'Outer test macro.',
                unnamedArgs: [{ name: 'content', type: 'string', description: 'Content' }],
                handler: ({ unnamedArgs: [content] }) => {
                    evalOrder.push('outer');
                    return `[outer:${content}]`;
                },
            });

            MacroRegistry.unregisterMacro('test-inner');
            MacroRegistry.registerMacro('test-inner', {
                description: 'Inner test macro.',
                handler: () => {
                    evalOrder.push('inner');
                    return 'INNER';
                },
            });

            const rawEnv = { content: '' };
            const env = buildFromRawEnv(rawEnv);
            const result = MacroEngine.evaluate('{{test-outer}}before {{test-inner}} after{{/test-outer}}', env);
            const output = { result, order: evalOrder.join(',') };

            expect(output.result).toBe('[outer:before INNER after]');
            expect(output.order).toBe('inner,outer');
        });

        test('should handle scoped macro inside another scoped macro content', async () => {
            // Both scoped macros should resolve, inner first
            const input = '{{testset::outer}}A{{testset::inner}}B{{/testset}}C{{/testset}}{{testget::outer}}|{{testget::inner}}';
            const output = await evaluateWithEngine(input);
            // inner = "B", outer = "A" + "" + "C" = "AC" (testset returns empty string)
            expect(output).toBe('AC|B');
        });

        test('should auto-trim whitespace-only scoped content to empty', async () => {
            const input = '{{testset::ws}}   {{/testset}}[{{testget::ws}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[]');
        });

        test('should preserve whitespace-only scoped content with # flag', async () => {
            const input = '{{#testset::ws}}   {{/testset}}[{{testget::ws}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[   ]');
        });

        test('should handle scoped macro at start of input', async () => {
            const input = '{{testset::x}}value{{/testset}}result:{{testget::x}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('result:value');
        });

        test('should handle scoped macro at end of input', async () => {
            const input = 'prefix {{testset::x}}value{{/testset}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('prefix ');
        });

        test('should handle consecutive scoped macros', async () => {
            const input = '{{testset::a}}1{{/testset}}{{testset::b}}2{{/testset}}{{testset::c}}3{{/testset}}{{testget::a}}{{testget::b}}{{testget::c}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('123');
        });

        test('should handle scoped macro with only macro content (no plaintext)', async () => {
            const input = '{{testset::x}}{{user}}{{/testset}}{{testget::x}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('User');
        });

        test('should not match closing tag across different macro instances', async () => {
            // Two separate testset macros - second closing should not match first opening
            const input = '{{testset::a}}first{{/testset}}middle{{testset::b}}second{{/testset}}[{{testget::a}}][{{testget::b}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('middle[first][second]');
        });

        describe('scoped macros nested inside arguments', () => {
            test('should resolve scoped macro inside another macro argument', async () => {
                // {{reverse}}hello{{/reverse}} inside testset's value argument should resolve first
                const input = '{{testset::testvar::{{reverse}}hello{{/reverse}}}} {{testget::testvar}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe(' olleh');
            });

            test('should resolve scoped if macro inside testset argument', async () => {
                // {{if true}}true branch{{/if}} inside testset should resolve to "true branch"
                const input = '{{testset::testvar::{{if true}}true branch{{/if}}}} {{testget::testvar}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe(' true branch');
            });

            test('should resolve scoped if/else macro inside testset argument', async () => {
                const input = '{{testset::testvar::{{if 0}}wrong{{else}}correct{{/if}}}} {{testget::testvar}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe(' correct');
            });

            test('should resolve multiple scoped macros inside single argument', async () => {
                // Two scoped macros in the same argument
                const input = '{{testset::testvar::{{reverse}}ab{{/reverse}}-{{reverse}}cd{{/reverse}}}} {{testget::testvar}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe(' ba-dc');
            });

            test('should resolve deeply nested scoped macros in arguments', async () => {
                // Scoped macro inside scoped macro inside argument
                const input = '{{testset::outer::{{testset::inner::{{reverse}}xyz{{/reverse}}}}{{testget::inner}}}} {{testget::outer}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe(' zyx');
            });

            test('should resolve scoped macro with text before and after in argument', async () => {
                const input = '{{testset::testvar::before {{reverse}}mid{{/reverse}} after}} {{testget::testvar}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe(' before dim after');
            });

            test('should handle scoped macro inside first argument when macro has multiple args', async () => {
                // testset has two args: name and value. Test scoped in value position.
                const input = '{{testset::myvar::prefix-{{reverse}}abc{{/reverse}}-suffix}}{{testget::myvar}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('prefix-cba-suffix');
            });

            test('should handle multiline scoped content inside argument', async () => {
                const input = '{{testset::testvar::{{if true}}\ntrue\nbranch\n{{/if}}}} {{testget::testvar}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe(' true\nbranch');
            });
        });
    });

    describe('{{if}} conditional macro', () => {
        describe('with literal values', () => {
            test('should return content when condition is truthy string', async () => {
                const input = '{{if::hello::shown}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('shown');
            });

            test('should return empty when condition is empty string', async () => {
                const input = '{{if::::hidden}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('');
            });

            test('should return empty when condition is "false"', async () => {
                const input = '{{if::false::hidden}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('');
            });

            test('should return empty when condition is "off"', async () => {
                const input = '{{if::off::hidden}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('');
            });

            test('should return empty when condition is "0"', async () => {
                const input = '{{if::0::hidden}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('');
            });

            test('should return content when condition is "true"', async () => {
                const input = '{{if::true::shown}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('shown');
            });

            test('should return content when condition is "1"', async () => {
                const input = '{{if::1::shown}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('shown');
            });
        });

        describe('with macro name resolution', () => {
            test('should resolve macro name and return content when macro returns truthy', async () => {
                // {{char}} returns "Character" (set in test env)
                const input = '{{if char}}Name: {{char}}{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Name: Character');
            });

            test('should resolve macro name and return empty when macro returns empty', async () => {
                // {{noop}} is a registered macro that always returns empty string
                const input = '{{if noop}}should not show{{/if}}[end]';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('[end]');
            });

            test('should not resolve non-existent macro names (treat as literal)', async () => {
                // "notamacro" is not registered, so it's truthy as a literal string
                const input = '{{if::notamacro::shown}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('shown');
            });

            test('should resolve user macro and show content', async () => {
                // {{user}} returns "User" (set in test env)
                const input = '{{if user}}Hello {{user}}{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Hello User');
            });
        });

        describe('with nested macros in condition', () => {
            test('should evaluate nested macro in condition (truthy)', async () => {
                const input = '{{testset::flag::yes}}{{if {{testget::flag}}}}shown{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('shown');
            });

            test('should evaluate nested macro in condition (falsy)', async () => {
                const input = '{{testset::flag::}}{{if {{testget::flag}}}}hidden{{/if}}[end]';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('[end]');
            });

            test('should evaluate nested macro in condition (false string)', async () => {
                const input = '{{testset::flag::false}}{{if {{testget::flag}}}}hidden{{/if}}[end]';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('[end]');
            });
        });

        describe('scoped usage', () => {
            test('should work with scoped content (truthy)', async () => {
                const input = '{{if yes}}This is the content{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('This is the content');
            });

            test('should work with scoped content (falsy)', async () => {
                const input = '{{if::}}This should not show{{/if}}[after]';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('[after]');
            });

            test('should handle macros inside scoped content', async () => {
                const input = '{{if yes}}Hello {{user}}!{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Hello User!');
            });

            test('should handle nested if macros', async () => {
                const input = '{{if yes}}outer{{if yes}}inner{{/if}}{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('outerinner');
            });

            test('should handle nested if with outer false', async () => {
                const input = '{{if::}}outer{{if yes}}inner{{/if}}{{/if}}[end]';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('[end]');
            });

            test('should handle nested if with inner false', async () => {
                const input = '{{if yes}}outer{{if::}}inner{{/if}}end{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('outerend');
            });
        });

        describe('with space-separated condition', () => {
            test('should work with space-separated condition (truthy)', async () => {
                const input = '{{if something}}content{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('content');
            });

            test('should resolve macro name with space-separated syntax', async () => {
                const input = '{{if char}}{{char}} exists{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Character exists');
            });
        });

        describe('with {{else}} branch', () => {
            test('should return then-branch when condition is truthy', async () => {
                const input = '{{if yes}}then{{else}}else{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('then');
            });

            test('should return else-branch when condition is falsy', async () => {
                const input = '{{if::}}then{{else}}else{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('else');
            });

            test('should return else-branch when condition is "false"', async () => {
                const input = '{{if::false}}yes{{else}}no{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('no');
            });

            test('should handle macros in both branches', async () => {
                const input = '{{if yes}}Hello {{user}}{{else}}Goodbye {{char}}{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Hello User');
            });

            test('should handle macros in else branch when falsy', async () => {
                const input = '{{if::}}Hello {{user}}{{else}}Goodbye {{char}}{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Goodbye Character');
            });

            test('should handle nested if-else in then-branch', async () => {
                const input = '{{if yes}}outer-then{{if yes}}inner-then{{else}}inner-else{{/if}}{{else}}outer-else{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('outer-theninner-then');
            });

            test('should handle nested if-else in else-branch', async () => {
                const input = '{{if::}}outer-then{{else}}outer-else{{if yes}}inner-then{{else}}inner-else{{/if}}{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('outer-elseinner-then');
            });

            test('should handle deeply nested if-else', async () => {
                const input = '{{if::}}A{{else}}B{{if::}}C{{else}}D{{/if}}{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('BD');
            });

            test('should return empty else-branch if not provided', async () => {
                const input = '{{if::}}content{{/if}}[end]';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('[end]');
            });

            test('should trim whitespace from branches', async () => {
                const input = '{{if yes}}  then  {{else}}  else  {{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('then');
            });

            test('should trim newlines from branches', async () => {
                const input = '{{if yes}}\n  then\n{{else}}\n  else\n{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('then');
            });

            test('should trim else branch when selected', async () => {
                const input = '{{if::}}\n  then\n{{else}}\n  else\n{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('else');
            });

            test('should resolve macro name in condition with else branch', async () => {
                const input = '{{if char}}Has char{{else}}No char{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Has char');
            });

            test('should handle empty macro returning else branch', async () => {
                const input = '{{if noop}}Has value{{else}}Empty{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Empty');
            });
        });

        describe('with inverted condition (!)', () => {
            test('should invert truthy condition to falsy', async () => {
                const input = '{{if !yes}}shown{{/if}}[end]';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('[end]');
            });

            test('should invert falsy condition to truthy', async () => {
                const input = '{{if !false}}shown{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('shown');
            });

            test('should invert empty string to truthy', async () => {
                const input = '{{if::!}}not shown{{else}}shown{{/if}}';
                const output = await evaluateWithEngine(input);
                // Note: "!" is not empty, so it's truthy - but this tests literal ! as value
                expect(output).toBe('not shown');
            });

            test('should work with ! prefix and macro name', async () => {
                // noop returns empty string, so !noop should be truthy
                const input = '{{if !noop}}No value{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('No value');
            });

            test('should work with ! prefix and truthy macro', async () => {
                // char returns "Character", so !char should be falsy
                const input = '{{if !char}}No char{{else}}Has char{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Has char');
            });

            test('should work with ! prefix and nested macro', async () => {
                // Keep an empty value, then check !{{testget}}
                const input = '{{testset::emptyVar::}}{{if !{{testget::emptyVar}}}}Empty var{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Empty var');
            });

            test('should NOT invert when ! comes from resolved value', async () => {
                // Keep a value starting with !, then check without ! prefix
                // The ! in the value should NOT cause inversion
                const input = '{{testset::bangVar::!hello}}{{if {{testget::bangVar}}}}Has value{{else}}No value{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('Has value');
            });

            test('should work with else branch on inverted condition', async () => {
                const input = '{{if !yes}}then{{else}}else{{/if}}';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('else');
            });

            test('should work with separator syntax', async () => {
                const input = '{{if::!something}}shown{{/if}}[end]';
                const output = await evaluateWithEngine(input);
                expect(output).toBe('[end]');
            });
        });
    });

    describe('scoped content auto-trim', () => {
        test('should auto-trim scoped content by default', async () => {
            const input = '{{testset::myvar}}\n  content with whitespace  \n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[content with whitespace]');
        });

        test('should auto-trim leading newlines in scoped content', async () => {
            const input = '{{testset::myvar}}\n\n\ntext{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[text]');
        });

        test('should auto-trim trailing newlines in scoped content', async () => {
            const input = '{{testset::myvar}}text\n\n\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[text]');
        });

        test('should dedent consistent indentation when auto-trimming', async () => {
        // Both lines have 2-space indent, so dedent removes it from both
            const input = '{{testset::myvar}}\n  line1\n  line2  \n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[line1\nline2]');
        });

        test('should preserve whitespace with # flag', async () => {
            const input = '{{#testset::myvar}}\n  content  \n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[\n  content  \n]');
        });

        test('should preserve leading newlines with # flag', async () => {
            const input = '{{#testset::myvar}}\n\ntext{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[\n\ntext]');
        });

        test('should preserve trailing newlines with # flag', async () => {
            const input = '{{#testset::myvar}}text\n\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[text\n\n]');
        });

        test('should work with # flag and nested macros', async () => {
            const input = '{{#testset::myvar}}\n  {{char}}  \n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[\n  Character  \n]');
        });

        test('should auto-trim with nested macros by default', async () => {
            const input = '{{testset::myvar}}\n  {{char}}  \n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[Character]');
        });

        test('should auto-trim {{if}} scoped content', async () => {
            const input = '{{if yes}}\n  trimmed  \n{{/if}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('trimmed');
        });

        test('should preserve {{if}} whitespace with # flag', async () => {
            const input = '{{#if yes}}\n  preserved  \n{{/if}}';
            const output = await evaluateWithEngine(input);
            // With # flag, both outer content AND branch trimming is skipped
            expect(output).toBe('\n  preserved  \n');
        });

        test('should auto-trim {{reverse}} scoped content', async () => {
            const input = '{{reverse}}\n  abc  \n{{/reverse}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('cba');
        });

        test('should preserve {{reverse}} whitespace with # flag', async () => {
            const input = '{{#reverse}}\n  abc  \n{{/reverse}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('\n  cba  \n');
        });

        test('should dedent consistent indentation from multiline content', async () => {
            const input = '{{testset::myvar}}\n  # Heading\n  Content here\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[# Heading\nContent here]');
        });

        test('should dedent based on first non-empty line indentation', async () => {
            const input = '{{testset::myvar}}\n    line1\n    line2\n    line3\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[line1\nline2\nline3]');
        });

        test('should preserve relative indentation when dedenting', async () => {
            const input = '{{testset::myvar}}\n  parent\n    child\n  sibling\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[parent\n  child\nsibling]');
        });

        test('should handle mixed indentation levels correctly', async () => {
            const input = '{{testset::myvar}}\n  # Header\n    - item1\n    - item2\n  Paragraph\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[# Header\n  - item1\n  - item2\nParagraph]');
        });

        test('should dedent {{if}} branches with indentation', async () => {
            const input = '{{if yes}}\n  # Title\n  Body text\n{{/if}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('# Title\nBody text');
        });

        test('should dedent {{if}} else branch with indentation', async () => {
            const input = '{{if false}}\n  Then branch\n{{else}}\n  # Else Title\n  Else body\n{{/if}}';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('# Else Title\nElse body');
        });

        test('should not dedent when # flag is set', async () => {
            const input = '{{#testset::myvar}}\n  # Heading\n  Content\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[\n  # Heading\n  Content\n]');
        });

        test('should handle single line content without dedent issues', async () => {
            const input = '{{testset::myvar}}\n  single line\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[single line]');
        });

        test('should handle empty lines in multiline content', async () => {
            const input = '{{testset::myvar}}\n  line1\n\n  line2\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[line1\n\nline2]');
        });

        test('should dedent based on first non-empty line and preserve relative indentation', async () => {
            // First non-empty line has 2-space indent, subsequent lines have varying indentation
            // The 2-space base indent should be removed, preserving relative indentation
            const input = '{{testset::myvar}}\n  First Line\n    Second Line, more indented\n  Third line\n    Fourth line, also more indented\n{{/testset}}[{{testget::myvar}}]';
            const output = await evaluateWithEngine(input);
            expect(output).toBe('[First Line\n  Second Line, more indented\nThird line\n  Fourth line, also more indented]');
        });
    });

    describe('Pre/Post Processor Registration', () => {
        test('should run custom pre-processor before macro evaluation', async () => {
            const output = await (async () => {

                // Add a pre-processor that replaces [[USER]] with {{user}}
                const handler = (text) => text.replace(/\[\[USER\]\]/g, '{{user}}');
                MacroEngine.addPreProcessor(handler, { priority: 100, source: 'test:custom-user-marker' });

                try {
                    const input = 'Hello [[USER]]!';
                    const env = buildFromRawEnv({ content: input, name1Override: 'TestUser' });
                    return MacroEngine.evaluate(input, env);
                } finally {
                    MacroEngine.removePreProcessor(handler);
                }
            })();

            expect(output).toBe('Hello TestUser!');
        });

        test('should run custom post-processor after macro evaluation', async () => {
            const output = await (async () => {

                // Add a post-processor that wraps output in brackets
                const handler = (text) => `[${text}]`;
                MacroEngine.addPostProcessor(handler, { priority: 100, source: 'test:bracket-wrapper' });

                try {
                    const input = 'Hello {{user}}!';
                    const env = buildFromRawEnv({ content: input, name1Override: 'TestUser' });
                    return MacroEngine.evaluate(input, env);
                } finally {
                    MacroEngine.removePostProcessor(handler);
                }
            })();

            expect(output).toBe('[Hello TestUser!]');
        });

        test('should execute pre-processors in priority order (lower first)', async () => {
            const output = await (async () => {

                // First handler (priority 200) appends 'B'
                const handlerB = (text) => text + 'B';
                // Second handler (priority 100) appends 'A' - should run first despite being registered second
                const handlerA = (text) => text + 'A';

                MacroEngine.addPreProcessor(handlerB, { priority: 200, source: 'test:append-b' });
                MacroEngine.addPreProcessor(handlerA, { priority: 100, source: 'test:append-a' });

                try {
                    const input = 'X';
                    const env = buildFromRawEnv({ content: input });
                    return MacroEngine.evaluate(input, env);
                } finally {
                    MacroEngine.removePreProcessor(handlerA);
                    MacroEngine.removePreProcessor(handlerB);
                }
            })();

            // Priority 100 (A) runs before priority 200 (B), so: X -> XA -> XAB
            expect(output).toBe('XAB');
        });

        test('should execute post-processors in priority order (lower first)', async () => {
            const output = await (async () => {

                // First handler (priority 200) wraps with ()
                const handlerParen = (text) => `(${text})`;
                // Second handler (priority 100) wraps with [] - should run first
                const handlerBracket = (text) => `[${text}]`;

                MacroEngine.addPostProcessor(handlerParen, { priority: 200, source: 'test:wrap-paren' });
                MacroEngine.addPostProcessor(handlerBracket, { priority: 100, source: 'test:wrap-bracket' });

                try {
                    const input = 'X';
                    const env = buildFromRawEnv({ content: input });
                    return MacroEngine.evaluate(input, env);
                } finally {
                    MacroEngine.removePostProcessor(handlerBracket);
                    MacroEngine.removePostProcessor(handlerParen);
                }
            })();

            // Priority 100 ([]) runs before priority 200 (()), so: X -> [X] -> ([X])
            expect(output).toBe('([X])');
        });

        test('should successfully remove a registered pre-processor', async () => {
            const handler = (text) => text + '-ADDED';
            MacroEngine.addPreProcessor(handler, { priority: 100, source: 'test:to-remove' });

            // Remove it immediately
            const removed = MacroEngine.removePreProcessor(handler);

            const input = 'Test';
            const env = buildFromRawEnv({ content: input });
            const result = MacroEngine.evaluate(input, env);

            const output = { result, removed };


            expect(output.removed).toBe(true);
            expect(output.result).toBe('Test'); // No '-ADDED' suffix
        });

        test('should return false when removing non-existent processor', async () => {
            const handler = () => 'never registered';
            const removed = MacroEngine.removePreProcessor(handler);


            expect(removed).toBe(false);
        });

        test('should pass env to pre-processor handlers', async () => {
            const output = await (async () => {

                // Pre-processor that uses env to get the user name
                /** @param {string} text @param {import('../public/scripts/macros/engine/MacroEnv.types.js').MacroEnv} env */
                const handler = (text, env) => text.replace('__NAME__', env.names.user);
                MacroEngine.addPreProcessor(handler, { priority: 100, source: 'test:env-access' });

                try {
                    const input = 'Hello __NAME__!';
                    const env = buildFromRawEnv({ content: input, name1Override: 'EnvUser' });
                    return MacroEngine.evaluate(input, env);
                } finally {
                    MacroEngine.removePreProcessor(handler);
                }
            })();

            expect(output).toBe('Hello EnvUser!');
        });

        test('should pass env to post-processor handlers', async () => {
            const output = await (async () => {

                // Post-processor that appends the character name from env
                /** @param {string} text @param {import('../public/scripts/macros/engine/MacroEnv.types.js').MacroEnv} env */
                const handler = (text, env) => `${text} (by ${env.names.char})`;
                MacroEngine.addPostProcessor(handler, { priority: 100, source: 'test:env-access-post' });

                try {
                    const input = 'Message';
                    const env = buildFromRawEnv({ content: input, name2Override: 'EnvChar' });
                    return MacroEngine.evaluate(input, env);
                } finally {
                    MacroEngine.removePostProcessor(handler);
                }
            })();

            expect(output).toBe('Message (by EnvChar)');
        });
    });

    describe('Delayed Argument Resolution ({{if}} branch isolation)', () => {
        // Core feature: testset in non-chosen branch should NOT execute
        test('should NOT execute testset in false branch', async () => {
            const id = 'kept';

            const input = `{{if 0}}{{testset::${id}::should-not-set}}{{/if}}`;
            const env = buildFromRawEnv({ content: input });
            MacroEngine.evaluate(input, env);

            // Nothing is kept because the branch was not taken
            const result = kept.get(id) ?? '';
            const output = result;


            expect(output).toBe('');
        });

        // testset in true branch SHOULD execute
        test('should execute testset in true branch', async () => {
            const id = 'kept';

            const input = `{{if 1}}{{testset::${id}::was-set}}{{/if}}`;
            const env = buildFromRawEnv({ content: input });
            MacroEngine.evaluate(input, env);

            const result = kept.get(id) ?? '';
            const output = result;


            expect(output).toBe('was-set');
        });

        // With else branch: only the chosen branch's testset should execute
        test('should only execute testset in chosen else branch', async () => {
            const id = 'kept';

            const input = `{{if 0}}{{testset::${id}::then-branch}}{{else}}{{testset::${id}::else-branch}}{{/if}}`;
            const env = buildFromRawEnv({ content: input });
            MacroEngine.evaluate(input, env);

            const result = kept.get(id) ?? '';
            const output = result;


            expect(output).toBe('else-branch');
        });

        // Verify then branch testset executes, not else branch
        test('should only execute testset in chosen then branch', async () => {
            const id = 'kept';

            const input = `{{if 1}}{{testset::${id}::then-branch}}{{else}}{{testset::${id}::else-branch}}{{/if}}`;
            const env = buildFromRawEnv({ content: input });
            MacroEngine.evaluate(input, env);

            const result = kept.get(id) ?? '';
            const output = result;


            expect(output).toBe('then-branch');
        });

        // Multiple testsets in branches - only chosen branch's testsets execute
        test('should execute multiple testsets only in chosen branch', async () => {
            const id = 'kept';

            const input = `{{if 0}}{{testset::${id}_a::wrong}}{{testset::${id}_b::wrong}}{{else}}{{testset::${id}_a::right}}{{testset::${id}_b::right}}{{/if}}`;
            const env = buildFromRawEnv({ content: input });
            MacroEngine.evaluate(input, env);

            const a = kept.get(`${id}_a`);
            const b = kept.get(`${id}_b`);
            const output = `a=${a},b=${b}`;


            expect(output).toBe('a=right,b=right');
        });

        // Nested if with delayed resolution - inner if should also work correctly
        test('should handle nested if with delayed resolution', async () => {
            const id = 'kept';

            // Outer if is true, inner if is false
            const input = `{{if 1}}{{testset::${id}_outer::yes}}{{if 0}}{{testset::${id}_inner::wrong}}{{else}}{{testset::${id}_inner::correct}}{{/if}}{{/if}}`;
            const env = buildFromRawEnv({ content: input });
            MacroEngine.evaluate(input, env);

            const outer = kept.get(`${id}_outer`);
            const inner = kept.get(`${id}_inner`);
            const output = `outer=${outer},inner=${inner}`;


            expect(output).toBe('outer=yes,inner=correct');
        });

        // Inline {{if}} should not break outer {{else}} detection
        test('should handle inline if inside scoped if with else', async () => {
            const output = await evaluateWithEngine('{{if 0}}{{if::1::inner}}{{else}}outer-else{{/if}}');
            expect(output).toBe('outer-else');
        });

        // Another inline if scenario - inner inline if should not affect outer else
        test('should correctly find outer else with multiple inline ifs', async () => {
            const output = await evaluateWithEngine('{{if 0}}{{if::1::a}}{{if::1::b}}{{else}}found{{/if}}');
            expect(output).toBe('found');
        });
    });

});

/**
 * @param {string} input
 * @returns {string}
 */
function evaluateWithEngine(input) {
    return MacroEngine.evaluate(input, buildFromRawEnv({ content: input, name1Override: 'User', name2Override: 'Character' }));
}

/**
 * @param {string} input
 * @returns {{ output: string, hasMacroWarnings: boolean, hasMacroErrors: boolean }}
 */
function evaluateWithEngineAndCaptureMacroLogs(input) {
    const warnings = captureWarnings();
    /** @type {string[]} */
    const errors = [];
    jest.spyOn(console, 'error').mockImplementation((...args) => errors.push(format(...args)));
    const output = evaluateWithEngine(input);
    return {
        output,
        hasMacroWarnings: warnings.some(text => text.includes('[Macro] Warning:')),
        hasMacroErrors: errors.some(text => text.includes('[Macro] Error:')),
    };
}
