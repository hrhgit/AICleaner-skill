/**
 * dust_cleaner_skill/scripts/dust_scanner.js
 * AI-native CLI wrapper for dust.exe
 * Output format: JSON array to stdout. All logs/errors to stderr.
 */
import { execSync } from 'child_process';
import { join, dirname, basename, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { existsSync, statSync, readdirSync } from 'fs';

// [CRITICAL] Override console to ensure JSON stdout is pure
const originalConsoleLog = console.log;
console.log = (...args) => process.stderr.write(args.join(' ') + '\n');
console.info = (...args) => process.stderr.write(args.join(' ') + '\n');
console.warn = (...args) => process.stderr.write(args.join(' ') + '\n');
console.error = (...args) => process.stderr.write(args.join(' ') + '\n');

const __dirname = dirname(fileURLToPath(import.meta.url));
const DUST_BIN = join(__dirname, '..', 'bin', 'dust.exe');

// Protected paths that should never be recommended for deletion
const PROTECTED_PATTERNS = [
    /^windows$/i,
    /^program files/i,
    /^programdata$/i,
    /^\$recycle\.bin$/i,
    /^system volume information$/i,
    /^recovery$/i,
    /^boot$/i,
    /^users$/i,
    /^documents and settings$/i,
    /^pagefile\.sys$/i,
    /^hiberfil\.sys$/i,
    /^swapfile\.sys$/i,
];

function isProtected(name) {
    return PROTECTED_PATTERNS.some(p => p.test(name));
}

function _dustEntryIsDir(entryPath, dustEntry) {
    if (dustEntry && Array.isArray(dustEntry.children) && dustEntry.children.length > 0) {
        return true;
    }
    const base = basename(entryPath);
    const dotIndex = base.lastIndexOf('.');
    if (dotIndex <= 0) return true;
    return false;
}

function runDust(targetPath, depth = 1) {
    try {
        const dustPath = existsSync(DUST_BIN) ? DUST_BIN : 'dust';
        const escapedPath = targetPath.replace(/\\$/, '\\\\');
        const cmd = `"${dustPath}" -d ${depth} -j "${escapedPath}" 2>&1`;
        console.warn(`[Scanner] Running command: ${cmd}`);
        const output = execSync(cmd, {
            encoding: 'utf-8',
            maxBuffer: 50 * 1024 * 1024,
            timeout: 60000,
        });

        const firstBrace = output.indexOf('{');
        if (firstBrace === -1) return [];
        const jsonStr = output.slice(firstBrace);

        const parsed = JSON.parse(jsonStr);
        return parsed.children || [];
    } catch (err) {
        console.warn('[Scanner] dust failed, falling back to fs scan:', err.message);
        return fsFallback(targetPath);
    }
}

function fsFallback(targetPath) {
    try {
        const items = readdirSync(targetPath, { withFileTypes: true });
        return items.map(item => {
            const fullPath = join(targetPath, item.name);
            try {
                const st = statSync(fullPath);
                return {
                    name: item.name,
                    size: st.size,
                    type: item.isDirectory() ? 'directory' : 'file',
                    path: fullPath,
                };
            } catch {
                return { name: item.name, size: 0, type: 'unknown', path: fullPath };
            }
        });
    } catch (err) {
        console.error('[Scanner] fs fallback also failed:', err.message);
        return [];
    }
}

function parseDustSize(str) {
    if (typeof str === 'number') return str;
    if (!str) return 0;
    const match = str.toString().trim().match(/^([\d.]+)\s*([KMGTP]?B?)$/i);
    if (!match) return 0;
    const val = parseFloat(match[1]);
    const unit = match[2].toUpperCase();
    if (unit.startsWith('K')) return val * 1024;
    if (unit.startsWith('M')) return val * 1024 * 1024;
    if (unit.startsWith('G')) return val * 1024 * 1024 * 1024;
    if (unit.startsWith('T')) return val * 1024 * 1024 * 1024 * 1024;
    return val;
}

function normalizeDustEntries(dustEntries, parentPath) {
    return dustEntries
        .filter(e => {
            const entryPath = e.name || e.path || '';
            return entryPath !== parentPath && basename(entryPath) !== '';
        })
        .map(e => ({
            name: basename(e.name || e.path || ''),
            size: parseDustSize(e.size || e.bytes),
            type: _dustEntryIsDir(e.name || e.path || '', e) ? 'directory' : 'file',
            path: e.path || e.name || join(parentPath, e.name || ''),
        }));
}

// CLI Logic
function main() {
    let target = '';
    let depth = 1;

    for (let i = 2; i < process.argv.length; i++) {
        const arg = process.argv[i];
        if (arg === '--target' && i + 1 < process.argv.length) {
            target = process.argv[++i];
        } else if (arg === '--depth' && i + 1 < process.argv.length) {
            depth = parseInt(process.argv[++i], 10);
        }
    }

    if (!target) {
        console.error('Error: --target parameter is required.');
        process.exit(1);
    }

    // Windows check usually depends on context, but let's encourage absolute paths
    if (!isAbsolute(target) && process.platform !== 'win32') {
        // Fallback for relative paths if needed, though SKILL prompts AI to use absolute paths.
        target = join(process.cwd(), target);
    }

    if (!existsSync(target)) {
        console.error(`Error: target path does not exist: ${target}`);
        process.exit(1);
    }

    console.warn(`[Scanner] Starting scan on ${target} (depth: ${depth})`);

    try {
        const rawEntries = runDust(target, depth);
        const entries = normalizeDustEntries(rawEntries, target);

        // Filter out protected items entirely before providing to AI
        const safeEntries = entries.filter(e => !isProtected(e.name));

        const resultJSON = JSON.stringify(safeEntries);

        // Pure stdout for JSON
        process.stdout.write(resultJSON + '\n');

        process.exit(0);
    } catch (err) {
        console.error('[Scanner] Critical failure:', err.message);
        process.exit(2);
    }
}

main();
