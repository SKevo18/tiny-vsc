import { describe, expect, test } from 'bun:test';
import { marked } from 'marked';
import { problemsMarkdown, type ReportEntry } from './markdown';

const entry = (fields: Partial<ReportEntry>): ReportEntry => ({ path: 'a.ts', line: 1, column: 1, label: 'Error', message: 'broken', ...fields });

describe('problemsMarkdown', () => {
    test('puts problems and TODO comments of a file under one heading', () => {
        const markdown = problemsMarkdown([
            entry({ path: 'src/b.ts', line: 3, column: 7, message: 'Cannot find name', origin: 'ts(2304)' }),
            entry({ path: 'src/a.ts', label: 'Warning' }),
            entry({ path: 'src/b.ts', line: 1, label: 'TODO', message: 'clean up' }),
        ]);
        expect(markdown).toBe(
            '# Problems\n\n## `src/a.ts`\n\n- **Warning** 1:1 broken\n\n## `src/b.ts`\n\n- **Error** 3:7 Cannot find name `ts(2304)`\n- **TODO** 1:1 clean up\n',
        );
    });

    test('renders messages with Markdown and HTML syntax literally on one line', () => {
        const markdown = problemsMarkdown([entry({ message: "Type 'Map<string>' has __no__ *x* `y` [z](u) \\ &amp;\n\n  # Overload 1" })]);
        const html = marked.parse(markdown, { async: false });
        expect(html).toContain('Type &#39;Map&lt;string&gt;&#39; has __no__ *x* `y` [z](u) \\ &amp;amp; # Overload 1</li>');
    });
});
