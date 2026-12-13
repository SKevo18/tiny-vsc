import { describe, expect, test } from 'bun:test';
import { toLanguageConfiguration } from './languageConfiguration';
import { parseJsonc, parsePlist } from './parse';
import { parseSnippets, snippetPrefixLength } from './snippetFile';

describe('toLanguageConfiguration', () => {
    test('converts VS Code language-configuration.json to Monaco types', () => {
        const config = toLanguageConfiguration(
            parseJsonc(
                `{
                    // comments are allowed
                    "comments": { "lineComment": { "comment": "#", "noIndent": true }, "blockComment": ["/*", "*/"] },
                    "brackets": [["{", "}"], ["(", ")"], "bad"],
                    "autoClosingPairs": [["[", "]"], { "open": "\\"", "close": "\\"", "notIn": "string" }],
                    "surroundingPairs": [["'", "'"]],
                    "wordPattern": { "pattern": "[a-z]+", "flags": "i" },
                    "folding": { "offSide": true, "markers": { "start": "^\\\\s*#region", "end": "^\\\\s*#endregion" } },
                    "indentationRules": { "increaseIndentPattern": "\\\\{$", "decreaseIndentPattern": "^\\\\}" },
                    "onEnterRules": [{ "beforeText": "^\\\\s*//", "action": { "indent": "none", "appendText": "// " } }, { "beforeText": "(", "action": { "indent": "none" } }],
                }`,
                'language-configuration.json',
            ),
        );
        expect(config.comments).toEqual({ lineComment: '#', blockComment: ['/*', '*/'] });
        expect(config.brackets).toEqual([
            ['{', '}'],
            ['(', ')'],
        ]);
        expect(config.autoClosingPairs).toEqual([
            { open: '[', close: ']' },
            { open: '"', close: '"', notIn: ['string'] },
        ]);
        expect(config.wordPattern?.test('ABC')).toBe(true);
        expect(config.folding?.offSide).toBe(true);
        expect(config.folding?.markers?.start.test('  #region x')).toBe(true);
        expect(config.indentationRules?.increaseIndentPattern.test('if {')).toBe(true);
        expect(config.onEnterRules).toHaveLength(1);
        expect(config.onEnterRules?.[0].action).toEqual({ indentAction: 0, appendText: '// ', removeText: undefined });
    });
});

describe('parseSnippets', () => {
    const file = {
        'For Loop': { prefix: ['for', 'fori'], body: ['for ${1:i} in ${2:list}:', '\t$0'], description: 'Loop' },
        Scoped: { prefix: 'log', body: 'console.log($1)', scope: 'javascript, typescript' },
        Broken: { prefix: 'x' },
        NoPrefix: { body: 'value' },
    };

    test('joins bodies and keeps every prefix', () => {
        const [loop] = parseSnippets(file, 'python');
        expect(loop).toEqual({ name: 'For Loop', prefixes: ['for', 'fori'], body: 'for ${1:i} in ${2:list}:\n\t$0', description: 'Loop', languages: ['python'] });
    });

    test('global files use the scope of each snippet, and a missing prefix falls back to the name', () => {
        const snippets = parseSnippets(file);
        expect(snippets.map((s) => s.name)).toEqual(['For Loop', 'Scoped', 'NoPrefix']);
        expect(snippets[0].languages).toBeUndefined();
        expect(snippets[1].languages).toEqual(['javascript', 'typescript']);
        expect(snippets[2].prefixes).toEqual(['NoPrefix']);
    });
});

describe('snippetPrefixLength', () => {
    const prefix = 'markdownlint-disable';

    test('unrelated words do not match an empty suffix or the last letter of a word', () => {
        expect(snippetPrefixLength('tes', 3, prefix)).toBeUndefined();
        expect(snippetPrefixLength('a program', 7, prefix)).toBeUndefined();
        expect(snippetPrefixLength('test.', 0, prefix)).toBeUndefined();
    });

    test('replaces the typed prefix including punctuation, without consuming surrounding text', () => {
        expect(snippetPrefixLength('(Mark', 4, prefix)).toBe(4);
        expect(snippetPrefixLength('  markdownlint-d', 1, prefix)).toBe('markdownlint-d'.length);
        expect(snippetPrefixLength('!', 0, '!important')).toBe(1);
    });

    test('manual completion can list snippets without a prefix', () => {
        expect(snippetPrefixLength('', 0, prefix)).toBe(0);
        expect(snippetPrefixLength('text ', 0, prefix)).toBe(0);
    });
});

describe('parsePlist', () => {
    test('reads a tmLanguage property list', () => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>scopeName</key>
    <string>source.demo</string>
    <key>fileTypes</key>
    <array><string>demo</string></array>
    <key>patterns</key>
    <array>
        <dict>
            <key>match</key>
            <string>&lt;[a-z]+&gt; &amp; <![CDATA[<raw>]]></string>
            <key>name</key>
            <string>keyword.demo</string>
        </dict>
    </array>
    <key>hideFromUser</key>
    <true/>
    <key>empty</key>
    <string/>
    <key>version</key>
    <integer>3</integer>
</dict>
</plist>`;
        expect(parsePlist(xml)).toEqual({
            scopeName: 'source.demo',
            fileTypes: ['demo'],
            patterns: [{ match: '<[a-z]+> & <raw>', name: 'keyword.demo' }],
            hideFromUser: true,
            empty: '',
            version: 3,
        });
    });
});
