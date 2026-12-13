const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.test(version)) {
    console.error('usage: bun scripts/bump-version.ts <major.minor.patch[-pre]>');
    process.exit(1);
}

const packagePath = new URL('../package.json', import.meta.url);
const pkg = (await Bun.file(packagePath).json()) as { version: string };
pkg.version = version;
await Bun.write(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);

console.log(`version set to ${version}`);
