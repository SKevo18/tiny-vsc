import { describe, expect, test } from 'bun:test';
import { registerLanguageDefaults, setting } from './settings';
import { registerSettings, SETTINGS } from './settings-schema';

const ORDERS = [
    ['first', 'second'],
    ['second', 'first'],
] as const;

describe('registerSettings', () => {
    test('overlapping registrations disposed in either order leave the newest live one, then the base', () => {
        for (const order of ORDERS) {
            const base = SETTINGS['editor.tabSize'];
            const disposers = { first: registerSettings({ 'editor.tabSize': { ...base, default: 2 } }), second: registerSettings({ 'editor.tabSize': { ...base, default: 8 } }) };
            expect(SETTINGS['editor.tabSize'].default).toBe(8);
            disposers[order[0]]();
            expect(SETTINGS['editor.tabSize'].default).toBe(order[0] === 'first' ? 8 : 2);
            disposers[order[1]]();
            expect(SETTINGS['editor.tabSize']).toBe(base);
        }
    });

    test('a key without a built-in schema disappears once its last registration goes', () => {
        const first = registerSettings({ 'test.layered': { type: 'boolean', default: true, description: '' } });
        const second = registerSettings({ 'test.layered': { type: 'boolean', default: false, description: '' } });
        second();
        expect(SETTINGS['test.layered'].default).toBe(true);
        first();
        expect(Object.hasOwn(SETTINGS, 'test.layered')).toBe(false);
    });
});

describe('registerLanguageDefaults', () => {
    test('quick suggestion shorthand applies to all token types without changing other languages', () => {
        const original = setting('editor.quickSuggestions');
        for (const value of [false, 'on']) {
            const dispose = registerLanguageDefaults('testlang', { 'editor.quickSuggestions': value });
            try {
                expect(setting('editor.quickSuggestions', 'testlang')).toEqual({ other: value, comments: value, strings: value });
                expect(setting('editor.quickSuggestions', 'javascript')).toEqual(original);
            } finally {
                dispose();
            }
        }
    });

    test('overlapping language defaults disposed in either order leave the newest live one, then the schema default', () => {
        for (const order of ORDERS) {
            const disposers = { first: registerLanguageDefaults('testlang', { 'editor.wordWrap': 'on' }), second: registerLanguageDefaults('testlang', { 'editor.wordWrap': 'bounded' }) };
            expect(setting<string>('editor.wordWrap', 'testlang')).toBe('bounded');
            disposers[order[0]]();
            expect(setting<string>('editor.wordWrap', 'testlang')).toBe(order[0] === 'first' ? 'bounded' : 'on');
            disposers[order[1]]();
            expect(setting<string>('editor.wordWrap', 'testlang')).toBe('off');
        }
    });
});
