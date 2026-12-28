import { $ } from 'bun';
import { copyFile, link, mkdir, mkdtemp, rename, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import pkg from '../package.json';
import info from '../build/darwin/Info.json';

// The caller builds dist/ first. CI shares one Vite build across all four runners.
const version = pkg.version;
const numericVersion = version.split('-')[0];
const prefix = `tiny-vsc-${version}`;
const release = 'bin/release';
const goarch = (await $`go env GOARCH`.text()).trim();
const universal = process.argv[2] === '--universal';
if (process.argv.length > 2 && !(universal && process.platform === 'darwin')) {
    throw new Error('usage: bun scripts/build.ts [--universal (macOS only)]');
}

async function compile(output: string, arch = goarch) {
    const windows = process.platform === 'win32';
    let ldflags = windows ? '-s -w -H windowsgui' : '-s -w';
    if (process.platform === 'darwin') {
        // Wails' cgo linker flags override MACOSX_DEPLOYMENT_TARGET on their own.
        ldflags += ` -extldflags=-mmacosx-version-min=${info.LSMinimumSystemVersion}`;
    }
    await $`go build -tags production -trimpath -ldflags ${ldflags} -o ${output} .`.env({
        ...process.env,
        GOARCH: arch,
        CGO_ENABLED: windows ? '0' : '1',
        MACOSX_DEPLOYMENT_TARGET: info.LSMinimumSystemVersion,
    });
}

// Run the matching packaging tools without installing a CLI or adding its dependencies to go.mod.
async function wailsCLI() {
    const module = 'github.com/wailsapp/wails/v3';
    const pin = (await $`go list -m -f '{{.Version}}' ${module}`.text()).trim();
    return `${module}/cmd/wails3@${pin}`;
}

async function macOS(stage: string) {
    const name = info.CFBundleName;
    const app = `${name}.app`;
    const contents = `${stage}/${app}/Contents`;
    const executable = `${contents}/MacOS/${info.CFBundleExecutable}`;
    await mkdir(`${contents}/MacOS`, { recursive: true });
    await mkdir(`${contents}/Resources`);
    if (universal) {
        await compile(`${stage}/arm64`, 'arm64');
        await compile(`${stage}/amd64`, 'amd64');
        await $`lipo -create ${stage}/arm64 ${stage}/amd64 -output ${executable}`;
        // The lipo of newer command line tools takes only one architecture here.
        for (const arch of ['arm64', 'x86_64']) await $`lipo ${executable} -verify_arch ${arch}`;
    } else {
        await compile(executable);
    }

    const plist = `${contents}/Info.plist`;
    await $`plutil -convert xml1 -o ${plist} build/darwin/Info.json`;
    await $`plutil -insert CFBundleVersion -string ${numericVersion} ${plist}`;
    await $`plutil -insert CFBundleShortVersionString -string ${numericVersion} ${plist}`;
    await copyFile('build/icons/icon.icns', `${contents}/Resources/icon.icns`);
    await copyFile('LICENSE', `${contents}/Resources/LICENSE`);
    await $`xattr -cr ${stage}/${app}`;
    await $`codesign --force --sign - ${stage}/${app}`;
    await $`codesign --verify --deep --strict ${stage}/${app}`;
    await rm(`bin/${app}`, { recursive: true, force: true });
    await rename(`${stage}/${app}`, `bin/${app}`);
    console.log(`Built bin/${app}`);

    if (!universal) return;
    const base = `${release}/${prefix}-macos-universal`;
    await $`COPYFILE_DISABLE=1 tar -czf ${base}.app.tar.gz -C bin ${app}`;
    await mkdir(`${stage}/dmg`);
    await $`ditto bin/${app} ${stage}/dmg/${app}`;
    await symlink('/Applications', `${stage}/dmg/Applications`);
    await $`hdiutil create -ov -format UDZO -volname ${name} -srcfolder ${stage}/dmg ${base}.dmg`;
}

async function linux(stage: string) {
    const binary = 'bin/tiny-vsc';
    await compile(binary);
    const cli = await wailsCLI();
    const arch = goarch === 'amd64' ? 'x64' : 'arm64';
    const base = `${prefix}-linux-${arch}`;
    for (const format of ['deb', 'rpm']) {
        await $`go run ${cli} tool package -name ${base} -format ${format} -config build/linux/nfpm.yaml -out ${release}`
            .env({ ...process.env, GOARCH: goarch, TINY_VSC_VERSION: version });
    }

    // linuxdeploy requires the icon basename to match the desktop entry.
    const icon = `${stage}/${info.CFBundleIdentifier}.png`;
    const desktop = `build/linux/${info.CFBundleIdentifier}.desktop`;
    await link('build/icons/icon.png', icon);
    await $`go run ${cli} generate appimage -binary ${binary} -icon ${icon} -desktopfile ${desktop} -builddir ${stage}/build -outputdir ${stage}`;
    const imageArch = goarch === 'amd64' ? 'x86_64' : 'aarch64';
    await rename(`${stage}/tiny-vsc-${imageArch}.AppImage`, `${release}/${base}.AppImage`);
}

async function windows(stage: string) {
    if (goarch !== 'amd64') throw new Error('Windows packaging requires GOARCH=amd64');
    const cli = await wailsCLI();
    const syso = `tiny_vsc_windows_${goarch}.syso`;
    const metadata = {
        fixed: { file_version: numericVersion, product_version: numericVersion },
        info: {
            '0409': {
                CompanyName: 'Kevin Svitač',
                FileDescription: pkg.description,
                FileVersion: version,
                ProductName: info.CFBundleName,
                ProductVersion: version,
                LegalCopyright: info.NSHumanReadableCopyright,
                OriginalFilename: 'tiny-vsc.exe',
            },
        },
    };
    await Bun.write(`${stage}/info.json`, JSON.stringify(metadata));
    try {
        await $`go run ${cli} generate syso -arch ${goarch} -icon build/icons/icon.ico -manifest build/windows/tiny-vsc.exe.manifest -info ${stage}/info.json -out ${syso}`;
        await compile('bin/tiny-vsc.exe');
    } finally {
        await rm(syso, { force: true });
    }
    await $`go run ${cli} generate webview2bootstrapper -dir bin`;
    const programs = process.env['ProgramFiles(x86)'];
    const makensis = Bun.which('makensis') ?? (programs && join(programs, 'NSIS', 'makensis.exe'));
    if (!makensis) throw new Error('Install NSIS 3 and add makensis.exe to PATH');
    await $`${makensis} /INPUTCHARSET UTF8 /DVersion=${version} /DNumericVersion=${numericVersion} build/windows/installer.nsi`;
}

await mkdir(release, { recursive: true });
const stage = await mkdtemp('bin/.stage-');
try {
    switch (process.platform) {
        case 'darwin': await macOS(stage); break;
        case 'linux': await linux(stage); break;
        case 'win32': await windows(stage); break;
        default: throw new Error(`Unsupported platform: ${process.platform}`);
    }
} finally {
    await rm(stage, { recursive: true, force: true });
}
