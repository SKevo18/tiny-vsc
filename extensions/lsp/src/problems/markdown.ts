export interface ReportEntry {
    path: string;
    line: number;
    column: number;
    /** Severity or comment tag, like `Error` or `TODO`. */
    label: string;
    message: string;
    /** Tool and rule that reported a problem, like `ts(2304)`. */
    origin?: string;
}

/** Folds the text onto one line and escapes what Markdown would otherwise format or drop, like the `<T>` of a type. */
function inline(text: string): string {
    return text
        .trim()
        .replaceAll(/\s+/g, ' ')
        .replaceAll(/[\\`*_~<[]|&(?=#?\w+;)/g, String.raw`\$&`);
}

/** Lists the entries under a heading per file, with files sorted by path and entries kept in the given order. */
export function problemsMarkdown(entries: ReportEntry[]): string {
    const files = [...Map.groupBy(entries, (entry) => entry.path)].toSorted(([a], [b]) => a.localeCompare(b));
    const sections = files.map(([path, list]) => {
        const lines = list.map((e) => `- **${e.label}** ${e.line}:${e.column} ${inline(e.message)}${e.origin ? ` \`${e.origin}\`` : ''}`);
        return `## \`${path}\`\n\n${lines.join('\n')}\n`;
    });
    return `# Problems\n\n${sections.join('\n')}`;
}
