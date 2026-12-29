import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { moduleUrl, importMap, lockFile } from '../gamekit-pin.mjs';

const DIR = mkdtempSync(join(tmpdir(), 'pin-test-'));
try {
    const GIT = (...args) => execFileSync('git', args, { cwd: DIR });
    GIT('init', '--quiet');
    GIT('config', 'user.name', 'Pin Test');
    GIT('config', 'user.email', 'pin@example.invalid');
    const BYTES = 'export const INPUT = 1;';
    writeFileSync(join(DIR, 'input.js'), BYTES);
    writeFileSync(
        join(DIR, 'manifest.json'),
        JSON.stringify({ modules: [{ file: 'input.js', sha256: createHash('sha256').update(BYTES).digest('hex') }] }),
    );
    GIT('add', '.');
    GIT('commit', '--quiet', '-m', 'valid');
    GIT('tag', 'v1.0.0');
    writeFileSync(join(DIR, 'input.js'), 'changed');
    GIT('commit', '--quiet', '-am', 'stale manifest');
    GIT('tag', 'v1.0.1');
    GIT('rm', '--quiet', 'input.js');
    GIT('commit', '--quiet', '-m', 'missing file');
    GIT('tag', 'v1.0.2');
    Object.assign(process.env, {
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'url.' + pathToFileURL(DIR).href + '.insteadOf',
        GIT_CONFIG_VALUE_0: 'https://github.com/byh-playground/bloom-gamekit.git',
    });
    const URL = 'https://cdn.jsdelivr.net/gh/byh-playground/bloom-gamekit@1.0.0/input.js';
    assert.equal(moduleUrl('v1.0.0', 'input'), URL);
    assert.equal(importMap('1.0.0', ['input']).imports['@gamekit/input'], URL);
    assert.equal(lockFile('1.0.0', ['input']).modules.input, URL);
    assert.throws(() => moduleUrl('main', 'input'), /버전 태그/);
    assert.throws(() => moduleUrl('1.0.0', '../input'), /모듈 이름/);
    assert.throws(() => moduleUrl('999.999.999', 'input'), /refs\/tags\/v999/);
    assert.throws(() => importMap('1.0.0', ['input', 'absent']), /배포 모듈 없음/);
    assert.throws(() => lockFile('1.0.1', ['input']), /배포 파일 불일치/);
    assert.throws(() => moduleUrl('1.0.2', 'input'), /FETCH_HEAD:input.js/);
} finally {
    rmSync(DIR, { recursive: true, force: true });
}
