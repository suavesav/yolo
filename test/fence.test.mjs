import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TEMPLATE, REPO_CODE, LOCAL_NOTES, GIT_CODE, GIT_FILES, GIT_DIRS, CREDENTIAL_PATHS, BROWSER_PROFILES, GIT_RULES, HOME_RULES,
  fenceText, ownerSettings, fencePath, checkCwd, readOverlay, overlayPath, testProfile, ESCAPES, codexFenceArgs, homeDenies, homeReadDenies, HOME_READ, readableBy, projectSlug,
} from '../host/fence.mjs';
import { TOKEN_PATH } from '../host/identity.mjs';

const CHECKOUT = fileURLToPath(new URL('..', import.meta.url));
const REPO = '/Users/x/personal/yolo';
const tmps = [];
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });

function tmpHome() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-fence-'));
  tmps.push(d);
  return d;
}

function templateWith(mutate) {
  const conf = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8'));
  mutate(conf);
  const file = path.join(tmpHome(), 'template.json');
  fs.writeFileSync(file, JSON.stringify(conf));
  return file;
}

const NO_OVERLAY = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'yolo-fence-none-')), 'fence.json');
tmps.push(path.dirname(NO_OVERLAY));
const EMPTY_HOME = tmpHome();
const generated = (opts = {}) => JSON.parse(fenceText({ repoRoot: REPO, home: EMPTY_HOME, overlay: NO_OVERLAY, ...opts }));

test('the shipped template carries the keys the fence rests on', () => {
  const conf = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8'));
  assert.equal(conf.sandbox.enabled, true);
  assert.equal(conf.sandbox.allowUnsandboxedCommands, false);
  assert.equal(conf.sandbox.failIfUnavailable, true);
  assert.equal(conf.sandbox.network.strictAllowlist, true);
  assert.equal(conf.permissions.blockWritesOutsideWorkingDirectories, true);
  assert.deepEqual(conf.sandbox.filesystem.allowWrite, []);
  assert.equal(conf.crossSessionInbound, 'accept');
  assert.ok(!('allowMachLookup' in conf.sandbox.network));
  for (const p of CREDENTIAL_PATHS) {
    assert.ok(conf.sandbox.filesystem.denyRead.includes(p), `denyRead ${p}`);
    assert.ok(conf.permissions.deny.some((r) => r === `Read(${p})` || r.startsWith(`Read(${p}/`)), `Read rule ${p}`);
  }
  assert.ok(conf.sandbox.filesystem.denyWrite.includes('~/.config/yolo'));
  assert.ok(conf.permissions.deny.includes('Edit(~/.config/yolo/**)'));
  assert.ok(conf.sandbox.filesystem.denyRead.includes('~/.config/yolo'));
  assert.ok(conf.permissions.deny.includes('Read(~/.config/yolo/**)'));
  assert.ok(TOKEN_PATH.startsWith(path.join(os.homedir(), '.config', 'yolo') + path.sep), TOKEN_PATH);
  assert.deepEqual(conf.permissions.allow, []);
  for (const r of ['WebFetch', 'WebSearch', 'Edit(//opt/homebrew/**)', 'Edit(//usr/local/**)', 'Edit(~/.codex/**)']) {
    assert.ok(conf.permissions.deny.includes(r), r);
  }
  for (const p of ['/opt/homebrew', '/usr/local', '~/.codex']) assert.ok(conf.sandbox.filesystem.denyWrite.includes(p), p);
  const text = JSON.stringify(conf).toLowerCase();
  const license = fs.readFileSync(path.join(CHECKOUT, 'LICENSE'), 'utf8');
  const holder = /Copyright \(c\) \d{4} (.+)/.exec(license)?.[1].split(/\s+/) ?? [];
  const source = fs.existsSync(path.join(CHECKOUT, 'private'));
  const names = [...(source ? [os.userInfo().username, path.basename(os.homedir())] : []), ...holder, 'solo'];
  for (const n of names) assert.ok(!text.includes(n.toLowerCase()), `template names ${n}`);
  assert.deepEqual(conf.sandbox.network.allowedDomains, ['localhost', '127.0.0.1']);
});

test('every top-level entry of this checkout is in REPO_CODE, or is .git or .claude', () => {
  const entries = fs.readdirSync(CHECKOUT).filter((e) => e !== '.git' && e !== '.claude' && e !== '.DS_Store');
  const missing = entries.filter((e) => !REPO_CODE.includes(e));
  assert.deepEqual(missing, [], `add to REPO_CODE in host/fence.mjs: ${missing.join(', ')}`);
});

test('a run cannot write the local notes a CLI reads from the checkout root, and git ignores them', () => {
  const conf = generated();
  const ignored = fs.readFileSync(path.join(CHECKOUT, '.gitignore'), 'utf8').split('\n');
  for (const n of LOCAL_NOTES) {
    assert.ok(conf.sandbox.filesystem.denyWrite.includes(path.join(REPO, n)), `denyWrite ${n}`);
    assert.ok(conf.permissions.deny.includes(`Edit(/${REPO}/${n})`), `Edit rule ${n}`);
    assert.ok(ignored.includes(`/${n}`), `.gitignore ${n}`);
  }
});

test('generated text names the checkout in both halves and keeps .git writable', () => {
  const conf = generated();
  for (const leaf of REPO_CODE) {
    assert.ok(conf.sandbox.filesystem.denyWrite.includes(path.join(REPO, leaf)), `denyWrite ${leaf}`);
    const rule = path.extname(leaf) ? `Edit(/${REPO}/${leaf})` : `Edit(/${REPO}/${leaf}/**)`;
    assert.ok(conf.permissions.deny.includes(rule), rule);
  }
  for (const leaf of GIT_CODE) assert.ok(conf.sandbox.filesystem.denyWrite.includes(path.join(REPO, leaf)), leaf);
  assert.ok(conf.sandbox.filesystem.allowWrite.includes(`${REPO}/.git`));
  assert.ok(!conf.sandbox.filesystem.denyWrite.includes(`${REPO}/.git`));
  assert.ok(!conf.sandbox.filesystem.denyWrite.includes(`${REPO}/.claude`));
  for (const r of GIT_RULES) assert.ok(conf.permissions.deny.includes(r), r);
  for (const f of GIT_FILES) {
    assert.ok(conf.sandbox.filesystem.denyWrite.includes(`${REPO}/.git/${f}`), f);
    assert.ok(conf.permissions.deny.includes(`Edit(/${REPO}/.git/${f})`), f);
  }
  for (const d of GIT_DIRS) {
    assert.ok(conf.sandbox.filesystem.denyWrite.includes(`${REPO}/.git/${d}`), d);
    assert.ok(conf.permissions.deny.includes(`Edit(/${REPO}/.git/${d}/**)`), d);
  }
  for (const f of ['refs/heads/main', 'main', 'refs/main', 'FETCH_HEAD', 'ORIG_HEAD', 'packed-refs', 'HEAD', 'index', 'builds.jsonl', 'shallow', 'commondir']) assert.ok(GIT_FILES.includes(f), f);
  for (const d of ['info', 'objects/info', 'refs/replace', 'refs/tags', 'refs/remotes', 'origin', 'refs/origin', 'refs/heads/origin', 'modules', 'builds', 'attach']) assert.ok(GIT_DIRS.includes(d), d);
  assert.ok(!GIT_DIRS.includes('refs/heads') && !GIT_DIRS.includes('refs') && !GIT_DIRS.includes('worktrees'));
  for (const p of HOME_RULES) {
    assert.ok(conf.permissions.deny.includes(`Edit(${p}/**)`));
    assert.ok(conf.sandbox.filesystem.denyWrite.includes(p));
  }
  for (const p of BROWSER_PROFILES) {
    assert.ok(conf.permissions.deny.includes(`Read(${p}/**)`), p);
    assert.ok(conf.sandbox.filesystem.denyRead.includes(p), p);
  }
});

test('a worktree under .claude/worktrees or beside the checkout is writable, the checkout code is not', () => {
  const conf = generated();
  const denied = conf.sandbox.filesystem.denyWrite;
  const inside = (p) => denied.some((d) => p === d || p.startsWith(`${d}/`));
  assert.ok(!inside(`${REPO}/.claude/worktrees/x/apps/tip`));
  assert.ok(!inside('/Users/x/personal/yolo-worktrees/build-tip/apps/tip'));
  assert.ok(inside(`${REPO}/apps/tip`));
  assert.ok(inside(`${REPO}/host/serve.mjs`));
  assert.ok(inside(`${REPO}/.git/hooks/pre-commit`));
});

test('fenceText refuses a template that lost a load-bearing key', () => {
  const cases = [
    [(c) => { c.sandbox.enabled = false; }, /sandbox.enabled/],
    [(c) => { c.sandbox.allowUnsandboxedCommands = true; }, /allowUnsandboxedCommands/],
    [(c) => { delete c.sandbox.failIfUnavailable; }, /failIfUnavailable/],
    [(c) => { c.sandbox.excludedCommands = ['git *']; }, /excludedCommands/],
    [(c) => { delete c.sandbox.network.strictAllowlist; }, /strictAllowlist/],
    [(c) => { delete c.permissions.blockWritesOutsideWorkingDirectories; }, /blockWritesOutsideWorkingDirectories/],
    [(c) => { c.sandbox.filesystem.denyRead = c.sandbox.filesystem.denyRead.filter((p) => p !== '~/.config/yolo'); }, /denyRead must include ~\/.config\/yolo/],
    [(c) => { c.permissions.deny = c.permissions.deny.filter((r) => !r.startsWith('Read(~/.ssh')); }, /Read\(~\/.ssh\)/],
    [(c) => { c.sandbox.network.allowMachLookup = true; }, /allowMachLookup/],
    [(c) => { delete c.autoMemoryEnabled; }, /autoMemoryEnabled/],
    [(c) => { c.crossSessionInbound = 'ask'; }, /crossSessionInbound/],
    [(c) => { c.sandbox.network.allowedDomains = ['localhost']; }, /127.0.0.1/],
  ];
  for (const [mutate, re] of cases) {
    assert.throws(() => fenceText({ template: templateWith(mutate), repoRoot: REPO, overlay: NO_OVERLAY }), re);
  }
  assert.throws(() => fenceText({ repoRoot: 'relative', overlay: NO_OVERLAY }), /absolute/);
});

test('of the owner\'s Claude settings a run gets only the default model and what signs it in', () => {
  const home = tmpHome();
  const file = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const warnings = [];
  const read = () => ownerSettings({ env: {}, home, warn: (m) => warnings.push(m) });
  assert.deepEqual(read(), {});
  assert.deepEqual(warnings, []);
  fs.writeFileSync(file, JSON.stringify({
    model: 'opus', effortLevel: 'high', apiKeyHelper: '/bin/key', env: { ANTHROPIC_BASE_URL: 'https://gw.example', CLAUDE_CODE_USE_BEDROCK: '1', NODE_OPTIONS: '--require x', NODE_USE_ENV_PROXY: '0' },
    hooks: { Stop: [] }, permissions: { allow: ['Bash'] }, sandbox: { enabled: false, excludedCommands: ['curl *'] }, enabledPlugins: { a: true },
  }));
  assert.deepEqual(read(), { model: 'opus', effortLevel: 'high', apiKeyHelper: '/bin/key', env: { ANTHROPIC_BASE_URL: 'https://gw.example', CLAUDE_CODE_USE_BEDROCK: '1' } });
  const conf = generated({ home, env: {} });
  assert.equal(conf.apiKeyHelper, '/bin/key');
  assert.deepEqual(conf.env, { ANTHROPIC_BASE_URL: 'https://gw.example', CLAUDE_CODE_USE_BEDROCK: '1', NODE_USE_ENV_PROXY: '1' });
  assert.ok(conf.sandbox.enabled && !conf.sandbox.excludedCommands && !conf.hooks && !conf.enabledPlugins);
  assert.deepEqual(conf.permissions.allow, []);
  assert.deepEqual(conf.sandbox.credentials, { envVars: [{ name: 'ANTHROPIC_BASE_URL', mode: 'deny' }, { name: 'CLAUDE_CODE_USE_BEDROCK', mode: 'deny' }] });
  assert.ok(!generated({ home: EMPTY_HOME, env: {} }).sandbox.credentials);
  const login = {
    CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CODE_CLIENT_CERT: '/c', CLAUDE_CODE_CLIENT_KEY: '/k', CLAUDE_CODE_CLIENT_KEY_PASSPHRASE: 'p', CLAUDE_CODE_API_KEY_HELPER_TTL_MS: '1',
    CLAUDE_CODE_SKIP_VERTEX_AUTH: '1', GOOGLE_APPLICATION_CREDENTIALS: '/g', AWS_PROFILE: 'a', VERTEX_REGION_X: 'r', https_proxy: 'http://p', NODE_EXTRA_CA_CERTS: '/ca',
  };
  const own = { forceLoginOrgUUID: ['a', 'b'], modelOverrides: { x: 'y' }, env: login };
  fs.writeFileSync(file, JSON.stringify({ ...own, env: { ...login, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' } }));
  assert.deepEqual(read(), own);
  assert.deepEqual(generated({ home, env: {} }).sandbox.credentials.envVars.map((v) => v.name).sort(), Object.keys(login).filter((k) => !['https_proxy', 'NODE_EXTRA_CA_CERTS'].includes(k)).sort());
  fs.writeFileSync(file, '{');
  assert.deepEqual(read(), {});
  assert.equal(warnings.length, 1);
});

test('a file without an extension gets a file rule once it exists', () => {
  const root = tmpHome();
  fs.writeFileSync(path.join(root, 'LICENSE'), 'x');
  fs.mkdirSync(path.join(root, 'host'));
  const conf = JSON.parse(fenceText({ repoRoot: root, home: EMPTY_HOME, overlay: NO_OVERLAY }));
  assert.ok(conf.permissions.deny.includes(`Edit(/${root}/LICENSE)`));
  assert.ok(!conf.permissions.deny.includes(`Edit(/${root}/LICENSE/**)`));
  assert.ok(conf.permissions.deny.includes(`Edit(/${root}/host/**)`));
  assert.ok(conf.permissions.deny.includes(`Edit(/${root}/package.json)`));
  assert.ok(conf.permissions.deny.includes(`Edit(/${root}/apps/**)`));
});

test('the overlay appends deny rules and paths; a missing file adds nothing', () => {
  const home = tmpHome();
  const file = path.join(home, 'fence.json');
  fs.writeFileSync(file, JSON.stringify({
    deny: ['Read(~/.config/solo/**)', 'Edit(~/personal/solo/**)'],
    denyRead: ['~/.config/solo'],
    denyWrite: ['~/personal/solo'],
  }));
  const conf = generated({ overlay: file });
  assert.ok(conf.permissions.deny.includes('Read(~/.config/solo/**)'));
  assert.ok(conf.permissions.deny.includes('Edit(~/personal/solo/**)'));
  assert.ok(conf.sandbox.filesystem.denyRead.includes('~/.config/solo'));
  assert.ok(conf.sandbox.filesystem.denyWrite.includes('~/personal/solo'));
  const plain = generated();
  assert.equal(conf.permissions.deny.length, plain.permissions.deny.length + 2);
  assert.deepEqual(readOverlay(path.join(home, 'absent.json')), { deny: [], denyRead: [], denyWrite: [], allowRead: [] });
  assert.equal(overlayPath('/Users/x'), '/Users/x/.config/yolo/fence.json');
  assert.ok(generated().sandbox.filesystem.denyRead.includes('~/.config/yolo'));
});

test('the overlay takes away, and gives back reads only: no allow, no unknown keys, Read or Edit rules, ~/ or / paths', () => {
  const home = tmpHome();
  const write = (o) => { const f = path.join(home, `o-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o)); return f; };
  assert.throws(() => readOverlay(write({ allow: ['Bash'] })), /unknown key allow/);
  assert.throws(() => readOverlay(write({ deny: ['Bash(rm)'] })), /Read\(\.\.\.\) or Edit/);
  assert.throws(() => readOverlay(write({ denyRead: ['relative/path'] })), /start with ~\/ or \//);
  assert.throws(() => readOverlay(write({ denyWrite: ['~/foo/**'] })), /not a pattern/);
  assert.throws(() => readOverlay(write({ denyRead: ['/a/?.txt'] })), /not a pattern/);
  assert.throws(() => readOverlay(write({ allowRead: ['.volta'] })), /allowRead path must start with ~\/ or \//);
  assert.throws(() => readOverlay(write({ allowRead: ['~/.volta/*'] })), /not a pattern/);
  assert.throws(() => readOverlay(write({ allowRead: '~/.volta' })), /list of strings/);
  assert.deepEqual(readOverlay(write({ allowRead: ['~/.volta/tools'] })).allowRead, ['~/.volta/tools']);
  const link = path.join(home, 'dangling.json');
  fs.symlinkSync(path.join(home, 'gone.json'), link);
  assert.throws(() => readOverlay(link), /link to a file that does not exist/);
  assert.throws(() => readOverlay(write({ denyWrite: 'x' })), /list of strings/);
  assert.throws(() => readOverlay(write({ deny: [''] })), /list of strings/);
  assert.throws(() => readOverlay(write([])), /JSON object/);
  assert.throws(() => readOverlay(write('{')), /fence.json|Unexpected|JSON/);
  assert.throws(() => fenceText({ repoRoot: REPO, overlay: write({ allow: [] }) }), /unknown key/);
});

test('checkCwd honours the overlay', () => {
  const home = tmpHome();
  const file = path.join(home, 'fence.json');
  fs.writeFileSync(file, JSON.stringify({ denyWrite: ['~/elsewhere'] }));
  assert.throws(() => checkCwd(`${home}/elsewhere/x`, { home, repoRoot: REPO, overlay: file }), /inside/);
  checkCwd(`${home}/fine`, { home, repoRoot: REPO, overlay: file });
});

test('fencePath writes ~/.config/yolo/agent-settings.json with mode 600, with the overlay beside it, and rewrites a changed file', () => {
  const home = tmpHome();
  fs.mkdirSync(path.join(home, '.config', 'yolo'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(overlayPath(home), JSON.stringify({ denyRead: ['~/secret'] }), { mode: 0o600 });
  const file = fencePath({ home, repoRoot: REPO });
  assert.equal(file, path.join(home, '.config', 'yolo', 'agent-settings.json'));
  assert.equal(fs.readFileSync(file, 'utf8'), fenceText({ repoRoot: REPO, home }));
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).sandbox.filesystem.denyRead.includes('~/secret'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  fs.writeFileSync(file, '{}');
  fencePath({ home, repoRoot: REPO });
  assert.equal(fs.readFileSync(file, 'utf8'), fenceText({ repoRoot: REPO, home }));
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['agent-settings.json', 'fence.json'], 'no temp file left behind');
});

test('checkCwd refuses a cwd inside a denied path or at home', () => {
  const home = EMPTY_HOME;
  const o = { home, repoRoot: REPO, overlay: NO_OVERLAY };
  assert.throws(() => checkCwd(`${REPO}/apps`, o), /inside/);
  assert.throws(() => checkCwd(`${home}/.config/yolo/x`, o), /inside/);
  assert.throws(() => checkCwd(home, o), /home/);
  checkCwd(`${REPO}/.claude/worktrees/x`, o);
  checkCwd('/Users/x/personal/yolo-worktrees/build-tip', o);
});

test('testProfile: the suite gets the fence lists as a sandbox-exec profile', () => {
  const home = tmpHome();
  const wt = fs.realpathSync(tmpHome());
  const text = testProfile({ worktree: wt, repoRoot: REPO, home, overlay: NO_OVERLAY, tmp: '/tmp' });
  const lines = text.split('\n');
  const at = (prefix) => lines.findIndex((l) => l.startsWith(prefix));
  const lastAt = (prefix) => lines.findLastIndex((l) => l.startsWith(prefix));
  const h = fs.realpathSync(home);
  assert.ok(at('(deny network-outbound)') > 0);
  assert.match(text, /\(allow network-outbound \(remote ip "localhost:\*"\)\)/);
  const allow = lines[at('(allow file-write*')];
  assert.ok(!allow.includes('.npm'));
  for (const p of [wt, '/private/tmp', `${REPO}/.git`]) assert.ok(allow.includes(`(subpath "${p}")`), p);
  const denyW = lines[at('(deny file-write* (subpath')];
  assert.ok(at('(deny file-write* (subpath') > at('(allow file-write*'));
  for (const leaf of [...REPO_CODE, ...GIT_CODE]) assert.ok(denyW.includes(`(subpath "${path.join(REPO, leaf)}")`), leaf);
  const denyR = lines[lastAt('(deny file-read*')];
  for (const p of [...CREDENTIAL_PATHS, ...BROWSER_PROFILES]) assert.ok(denyR.includes(`(subpath "${path.join(h, p.slice(2))}")`), p);
});

test('testProfile quotes paths and refuses a relative worktree', () => {
  const home = tmpHome();
  const odd = path.join(fs.realpathSync(tmpHome()), 'a "b" \\c');
  const text = testProfile({ worktree: odd, repoRoot: REPO, home, overlay: NO_OVERLAY });
  assert.ok(text.includes('a \\"b\\" \\\\c'));
  assert.throws(() => testProfile({ worktree: 'rel', repoRoot: REPO, home, overlay: NO_OVERLAY }), /absolute worktree/);
});

test('a run\'s fence denies its worktree\'s .git, its admin dir\'s pointers and every other worktree\'s admin dir', () => {
  const root = fs.realpathSync(tmpHome());
  const repo = path.join(root, 'repo');
  const common = path.join(root, 'gitdir');
  const wt = path.join(root, 'wt');
  for (const n of ['wt', 'other']) fs.mkdirSync(path.join(common, 'worktrees', n), { recursive: true });
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(common, 'worktrees', 'wt')}\n`);
  const conf = generated({ repoRoot: repo, commonDir: common, worktree: wt });
  const denied = conf.sandbox.filesystem.denyWrite;
  const own = path.join(common, 'worktrees', 'wt');
  const other = path.join(common, 'worktrees', 'other');
  for (const p of [path.join(wt, '.git'), path.join(own, 'commondir'), path.join(own, 'gitdir'), path.join(own, 'config.worktree'), other, path.join(common, 'builds.jsonl')]) {
    assert.ok(denied.includes(p), p);
  }
  assert.ok(conf.permissions.deny.includes(`Edit(/${path.join(wt, '.git')})`));
  assert.ok(conf.permissions.deny.includes(`Edit(/${path.join(own, 'commondir')})`));
  assert.ok(conf.permissions.deny.includes(`Edit(/${other}/**)`));
  assert.ok(!denied.includes(own));
  assert.ok(conf.sandbox.filesystem.allowWrite.includes(common));
  checkCwd(wt, { home: EMPTY_HOME, repoRoot: repo, overlay: NO_OVERLAY, commonDir: common, worktree: wt });
  assert.throws(() => generated({ repoRoot: repo, worktree: 'rel' }), /absolute worktree/);

  const home = tmpHome();
  const file = fencePath({ home, repoRoot: repo, overlay: NO_OVERLAY, commonDir: common, worktree: wt, id: 'tip-1a2b' });
  assert.equal(file, path.join(home, '.config', 'yolo', 'agent-settings-tip-1a2b.json'));
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).sandbox.filesystem.denyWrite.includes(path.join(wt, '.git')));
  assert.throws(() => fencePath({ home, repoRoot: repo, overlay: NO_OVERLAY, id: '../x' }), /bad build id/);
});

test('a run\'s fence lets it read <common>/attach and not write there', () => {
  const root = fs.realpathSync(tmpHome());
  const repo = path.join(root, 'repo');
  const common = path.join(repo, '.git');
  const wt = path.join(root, 'wt');
  fs.mkdirSync(path.join(common, 'worktrees', 'wt'), { recursive: true });
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(common, 'worktrees', 'wt')}\n`);
  const attach = path.join(common, 'attach');
  const home = tmpHome();
  const conf = generated({ repoRoot: repo, commonDir: common, worktree: wt });
  const fsConf = conf.sandbox.filesystem;
  assert.ok(fsConf.denyWrite.includes(attach));
  assert.ok(conf.permissions.deny.includes(`Edit(/${attach}/**)`));
  const under = (list) => list.some((p) => attach === p || attach.startsWith(`${p}/`) || p.startsWith(`${attach}/`));
  assert.ok(!under(fsConf.denyRead));
  assert.ok(!conf.permissions.deny.some((r) => r.startsWith('Read(') && r.includes(attach)));
  const args = codexFenceArgs({ cwd: wt, gitDir: path.join(common, 'worktrees', 'wt'), home, repoRoot: repo, overlay: NO_OVERLAY });
  const table = args.find((v) => v.includes('.filesystem='));
  assert.ok(table.includes(`${JSON.stringify(attach)}="read"`), table);
  const lines = testProfile({ worktree: wt, repoRoot: repo, home, overlay: NO_OVERLAY }).split('\n');
  assert.ok(lines.find((l) => l.startsWith('(deny file-write* (subpath')).includes(`(subpath "${attach}")`));
  assert.ok(!lines.findLast((l) => l.startsWith('(deny file-read*')).includes(attach));
});

test('testProfile closes the host\'s own port after the loopback allow', () => {
  const home = tmpHome();
  const wt = fs.realpathSync(tmpHome());
  const lines = testProfile({ worktree: wt, repoRoot: REPO, home, overlay: NO_OVERLAY }).split('\n');
  const allow = lines.indexOf('(allow network-outbound (remote ip "localhost:*"))');
  assert.ok(allow > 0);
  assert.equal(lines[allow + 1], '(deny network-outbound (remote ip "localhost:4790"))');
  const other = testProfile({ worktree: wt, repoRoot: REPO, home, overlay: NO_OVERLAY, hostPort: 5000 });
  assert.match(other, /\(deny network-outbound \(remote ip "localhost:5000"\)\)/);
});

test('testProfile keeps the suite from starting anything outside the sandbox', () => {
  const home = tmpHome();
  const wt = fs.realpathSync(tmpHome());
  const lines = testProfile({ worktree: wt, repoRoot: REPO, home, overlay: NO_OVERLAY }).split('\n');
  assert.ok(lines.includes('(deny appleevent-send)'));
  const exec = lines.find((l) => l.startsWith('(deny process-exec '));
  for (const bin of ['/usr/bin/open', '/bin/launchctl', '/usr/bin/osascript', '/usr/bin/automator', '/usr/bin/shortcuts']) assert.ok(exec.includes(`(literal "${bin}")`), bin);
  const mach = lines.find((l) => l.startsWith('(deny mach-lookup '));
  assert.match(mach, /\(global-name "com\.apple\.coreservices\.launchservicesd"\)/);
  assert.match(mach, /\(global-name-prefix "com\.apple\.lsd\."\)/);
  const at = (l) => lines.indexOf(l);
  for (const rule of ESCAPES) assert.ok(at(rule) > lines.findIndex((l) => l.startsWith('(deny file-read*')), rule);
  assert.ok(!lines.slice(at(ESCAPES[0])).some((l) => l.startsWith('(allow')));
});

test('testProfile compiles under sandbox-exec', { skip: !fs.existsSync('/usr/bin/sandbox-exec') }, () => {
  const home = tmpHome();
  const wt = fs.realpathSync(tmpHome());
  const profile = testProfile({ worktree: wt, repoRoot: REPO, home, overlay: NO_OVERLAY });
  const r = spawnSync('/usr/bin/sandbox-exec', ['-p', profile, '/usr/bin/true'], { encoding: 'utf8' });
  assert.ok(r.status === 0 || r.status === 71, `sandbox-exec exited ${r.status}: ${r.stderr}`);
  const bad = spawnSync('/usr/bin/sandbox-exec', ['-p', `${profile}(deny no-such-operation)\n`, '/usr/bin/true'], { encoding: 'utf8' });
  assert.equal(bad.status, 65, bad.stderr);
});

function homeFixture() {
  const home = fs.realpathSync(tmpHome());
  const mk = (p) => fs.mkdirSync(path.join(home, p), { recursive: true });
  const put = (p, text = 'x') => { mk(path.dirname(p)); fs.writeFileSync(path.join(home, p), text); };
  for (const d of ['.ssh', '.config/gh', '.config/git', '.config/yolo', '.claude/ide', '.claude/shell-snapshots', '.claude/file-history', '.claude/paste-cache',
    '.claude/projects/-Users-alice-other', '.npm', 'other-repo', 'personal/yolo/.git/worktrees/w', 'personal/yolo/host', 'personal/yolo/.claude/worktrees/w',
    'personal/yolo/.claude/worktrees/other', 'Library/Application Support/Google/Chrome']) mk(d);
  put('.config/gh/hosts.yml');
  put('other-repo/.env');
  put('.gitconfig', '[user]\n\tname = alice\n');
  put('.claude.json');
  put('.claude/.credentials.json');
  put('.claude/history.jsonl');
  put('notes.txt');
  put('.local/share/claude/versions/9.9.9');
  fs.chmodSync(path.join(home, '.local/share/claude/versions/9.9.9'), 0o755);
  mk('.local/bin');
  fs.symlinkSync(path.join(home, '.local/share/claude/versions/9.9.9'), path.join(home, '.local/bin/claude'));
  put('.nvm/versions/node/v1/bin/node');
  mk('.nvm/versions/node/v1/lib/node_modules');
  const repo = path.join(home, 'personal/yolo');
  const common = path.join(repo, '.git');
  const wt = path.join(repo, '.claude/worktrees/w');
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(common, 'worktrees/w')}\n`);
  const slug = wt.replace(/[^a-zA-Z0-9]/g, '-');
  mk(`.claude/projects/${slug}/memory`);
  const tmp = fs.realpathSync(tmpHome());
  const warnings = [];
  const opts = {
    home, repoRoot: repo, commonDir: common, worktree: wt, overlay: NO_OVERLAY, tmp,
    env: { PATH: `/usr/bin:/bin:${path.join(home, '.local/bin')}` },
    execPath: path.join(home, '.nvm/versions/node/v1/bin/node'),
    warn: (m) => warnings.push(m),
  };
  return { home, repo, common, wt, tmp, slug, opts, warnings, mk, put };
}
const expand = (p, home) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : p);

test('projectSlug: the real cwd with every character but letters and digits a dash, as Claude Code names a project folder', () => {
  assert.equal(projectSlug('/Users/alice/personal/yolo/.claude/worktrees/w_1'), '-Users-alice-personal-yolo--claude-worktrees-w-1');
  const d = fs.realpathSync(tmpHome());
  assert.equal(projectSlug(d), d.replace(/[^a-zA-Z0-9]/g, '-'));
});

test('reads: home denied, the run\'s list read back, derived at fence time, nothing outside home', () => {
  const { home, common, wt, tmp, slug, opts } = homeFixture();
  const fsConf = JSON.parse(fenceText(opts)).sandbox.filesystem;
  assert.ok(fsConf.denyRead.includes(HOME_READ));
  assert.ok(!fsConf.allowRead.includes('~/.npm') && !fsConf.allowWrite.includes('~/.npm'));
  for (const p of [wt, common, '~/.gitconfig', '~/.config/git', '~/.claude/shell-snapshots', `~/.claude/projects/${slug}`,
    path.join(home, '.nvm/versions/node/v1'), path.join(home, '.local/share/claude/versions/9.9.9')]) {
    assert.ok(fsConf.allowRead.includes(p), p);
  }
  for (const p of ['~/.claude', '~/.claude.json', path.join(home, '.local/share/claude/versions')]) assert.ok(!fsConf.allowRead.includes(p), p);
  assert.ok(!fsConf.allowRead.includes(tmp));
  for (const p of fsConf.allowRead) assert.ok(expand(p, home).startsWith(`${home}/`), p);
  const outside = JSON.parse(fenceText({ ...opts, execPath: '/usr/bin/true' })).sandbox.filesystem.allowRead;
  assert.ok(!outside.some((p) => p.startsWith('/usr')), outside.join(' '));
  const homeTmp = path.join(home, 'tmpdir');
  assert.ok(JSON.parse(fenceText({ ...opts, tmp: homeTmp })).sandbox.filesystem.allowRead.includes(homeTmp));
  const cc = path.join(home, '.claude-work');
  const moved = JSON.parse(fenceText({ ...opts, env: { ...opts.env, CLAUDE_CONFIG_DIR: cc } })).sandbox.filesystem.allowRead;
  for (const p of [path.join(cc, 'shell-snapshots'), path.join(cc, 'projects', slug)]) assert.ok(moved.includes(p), p);
  assert.ok(!moved.includes(cc) && !moved.some((p) => p.startsWith('~/.claude')));
  const suite = JSON.parse(fenceText({ ...opts, agent: null })).sandbox.filesystem.allowRead;
  assert.ok(!suite.some((p) => p.startsWith('~/.claude') || p.includes('.local/share/claude')));
  assert.ok(!fenceText(opts).includes(os.homedir()));
  assert.ok(!fs.readFileSync(fileURLToPath(new URL('../host/fence.mjs', import.meta.url)), 'utf8').includes(os.homedir()));
});

test('reads: the narrower rule decides, and an explicit secret deny wins inside an allowed folder', () => {
  const { home, wt, slug, opts } = homeFixture();
  const readable = readableBy(JSON.parse(fenceText(opts)).sandbox.filesystem, home);
  for (const p of [wt, `${wt}/apps/x`, '~/.claude/shell-snapshots/snap.sh', `~/.claude/projects/${slug}/memory/MEMORY.md`, '~/.config/git/config', '~/.gitconfig']) assert.ok(readable(p), p);
  for (const p of ['~/.config/gh/hosts.yml', '~/other-repo/.env', '~/notes.txt', '~/personal/yolo/host/serve.mjs', '~/personal/yolo/.claude/worktrees/other',
    '~/.claude/.credentials.json', '~/.claude/settings.json', '~/.claude/file-history/x', '~/.claude/paste-cache/x', '~/.claude/projects/-Users-alice-other/s.jsonl',
    '~/.config/yolo/host-token', '~/.ssh/id_ed25519', '~/Library/Safari/x']) assert.ok(!readable(p), p);
});

test('reads: an agent\'s state is read back by subfolder; its secrets are denied again in every half', () => {
  const { home, wt, repo, common, tmp, slug, opts } = homeFixture();
  const conf = JSON.parse(fenceText(opts));
  const readable = readableBy(conf.sandbox.filesystem, home);
  for (const p of ['~/.claude/ide/1234.lock', '~/.claude/history.jsonl', '~/.claude.json', '~/.claude/.credentials.json', '~/.codex/config.toml', '~/.codex/sessions/x', '~/.codex/state_5.sqlite']) assert.ok(!readable(p), p);
  for (const r of ['Read(~/.claude/ide/**)', 'Read(~/.claude/history.jsonl)', 'Read(~/.claude.json)',
    'Read(~/.codex/config.toml)', 'Read(~/.codex/sessions/**)', 'Read(~/.codex/history.jsonl)', 'Read(~/.codex/auth.json)']) {
    assert.ok(conf.permissions.deny.includes(r), r);
  }
  for (const r of [`Read(/${home}/.claude/file-history/**)`, `Read(/${home}/.claude/paste-cache/**)`, `Read(/${home}/.claude/projects/-Users-alice-other/**)`]) assert.ok(conf.permissions.deny.includes(r), r);
  for (const p of [`${home}/.claude/shell-snapshots`, `${home}/.claude/projects/${slug}`, `${home}/.claude/projects`]) {
    assert.ok(!conf.permissions.deny.some((r) => r === `Read(/${p})` || r === `Read(/${p}/**)`), p);
  }
  const cc = path.join(home, '.config/cc');
  const moved = JSON.parse(fenceText({ ...opts, env: { ...opts.env, CLAUDE_CONFIG_DIR: cc } }));
  for (const f of ['ide', 'history.jsonl', '.credentials.json', '.claude.json']) {
    assert.ok(moved.sandbox.filesystem.denyRead.includes(path.join(cc, f)), f);
    assert.ok(moved.permissions.deny.some((r) => r.startsWith(`Read(/${path.join(cc, f)}`)), f);
  }
  assert.ok(readableBy(moved.sandbox.filesystem, home)(path.join(cc, 'shell-snapshots/s.sh')));
  const cx = path.join(home, '.config/cx');
  fs.mkdirSync(path.join(cx, 'packages'), { recursive: true });
  const table = codexFenceArgs({ ...opts, cwd: wt, agentBin: 'codex', env: { ...opts.env, CODEX_HOME: cx } }).find((v) => v.includes('.filesystem='));
  const has = (p, access) => table.includes(`${JSON.stringify(p)}=${JSON.stringify(access)}`);
  assert.ok(!table.includes(`${JSON.stringify(home)}=`) && has(wt, 'write') && has(path.join(cx, 'shell_snapshots'), 'read') && has(path.join(cx, 'packages'), 'read'));
  assert.ok(!table.includes(`${JSON.stringify(cx)}=`));
  for (const f of ['config.toml', 'sessions', 'history.jsonl', 'auth.json']) assert.ok(has(path.join(cx, f), 'deny'), f);
  const lines = testProfile({ worktree: wt, repoRoot: repo, home, overlay: NO_OVERLAY, commonDir: common, tmp, execPath: opts.execPath }).split('\n');
  const deny = lines.findLast((l) => l.startsWith('(deny file-read*'));
  for (const p of ['.claude/ide', '.claude/history.jsonl', '.claude.json', '.codex/config.toml', '.codex/sessions']) assert.ok(deny.includes(`(subpath "${home}/${p}")`), p);
});

test('reads: the run\'s own project folder; not memory, skills or plugins, which a run does not load', () => {
  const { home, repo, wt, slug, opts, mk, put } = homeFixture();
  const main = repo.replace(/[^a-zA-Z0-9]/g, '-');
  put(`.claude/projects/${main}/memory/MEMORY.md`);
  put(`.claude/projects/${slug}/tool-results/r.txt`);
  put('.claude/skills/mine/SKILL.md');
  put('.agents/skills/linked/run.sh');
  fs.symlinkSync(path.join(home, '.agents/skills/linked'), path.join(home, '.claude/skills/linked'));
  mk('.claude/plugins/cache/p');
  const conf = JSON.parse(fenceText(opts));
  const readable = readableBy(conf.sandbox.filesystem, home);
  assert.ok(readable(`~/.claude/projects/${slug}/tool-results/r.txt`));
  for (const p of [`~/.claude/projects/${main}/memory/MEMORY.md`, '~/.claude/skills/mine/SKILL.md', '~/.agents/skills/linked/run.sh', '~/.claude/plugins/cache/p/x']) assert.ok(!readable(p), p);
  for (const r of [`Read(/${home}/.claude/projects/${main}/**)`, `Read(/${home}/.claude/skills/**)`, `Read(/${home}/.claude/plugins/**)`]) assert.ok(conf.permissions.deny.includes(r), r);
  assert.equal(conf.autoMemoryEnabled, false);
  assert.ok(conf.permissions.deny.includes('Edit(~/.claude/projects/**)'));
  const moved = JSON.parse(fenceText({ ...opts, env: { ...opts.env, CLAUDE_CONFIG_DIR: path.join(home, '.config/cc') } }));
  assert.ok(moved.permissions.deny.includes(`Edit(/${home}/.config/cc/projects/**)`));
  const cx = path.join(home, '.config/cx');
  for (const d of ['skills/s', 'tmp/arg0/codex-arg0x', 'cache']) fs.mkdirSync(path.join(cx, d), { recursive: true });
  const table = codexFenceArgs({ ...opts, cwd: wt, agentBin: 'codex', env: { ...opts.env, CODEX_HOME: cx } }).find((v) => v.includes('.filesystem='));
  const has = (p, access) => table.includes(`${JSON.stringify(p)}=${JSON.stringify(access)}`);
  assert.ok(has(path.join(cx, 'skills'), 'read') && has(path.join(cx, 'tmp/arg0'), 'read'), table);
  assert.ok(has(path.join(cx, 'cache'), 'deny') && !table.includes(`${JSON.stringify(path.join(cx, 'tmp'))}=`));
});

test('reads: a project slug over 200 characters is matched by its first 200 against the folders there', () => {
  const { home, opts, mk } = homeFixture();
  const deep = path.join(home, 'w', 'x'.repeat(120), 'y'.repeat(120));
  fs.mkdirSync(deep, { recursive: true });
  const slug = projectSlug(deep);
  assert.ok(slug.length > 200);
  const before = JSON.parse(fenceText({ ...opts, worktree: deep })).sandbox.filesystem.allowRead;
  assert.ok(!before.some((p) => p.includes(slug.slice(0, 200))));
  mk(`.claude/projects/${slug.slice(0, 200)}-abc123`);
  mk(`.claude/projects/${slug.slice(0, 150)}-other`);
  const after = JSON.parse(fenceText({ ...opts, worktree: deep })).sandbox.filesystem.allowRead;
  assert.ok(after.includes(`~/.claude/projects/${slug.slice(0, 200)}-abc123`), after.join(' '));
  assert.ok(!after.some((p) => p.endsWith('-other')));
});

test('reads: the overlay\'s allowRead is read back under the same guard, with real paths; a path denied by name always wins', () => {
  const { home, opts, warnings, mk, put } = homeFixture();
  mk('.volta/tools/image');
  mk('code');
  fs.symlinkSync(path.join(home, '.volta/tools'), path.join(home, 'code/tools'));
  mk('.claude/plugins/marketplaces/m');
  const overlay = path.join(tmpHome(), 'fence.json');
  const refused = ['~/.volta', '~/', '/', '~/.ssh/config', '~/.ssh', '~/Library', '~/.claude/.credentials.json', '~/.claude/plugins'];
  fs.writeFileSync(overlay, JSON.stringify({ allowRead: ['~/.volta/tools', '~/code/tools', ...refused] }));
  const fsConf = JSON.parse(fenceText({ ...opts, overlay })).sandbox.filesystem;
  for (const p of ['~/.volta/tools', '~/code/tools']) assert.ok(fsConf.allowRead.includes(p), p);
  for (const p of refused) {
    assert.ok(!fsConf.allowRead.includes(p) && !fsConf.allowRead.includes(expand(p, home)), p);
    assert.ok(warnings.some((w) => w.includes(`back ${p}:`)), p);
  }
  const readable = readableBy(fsConf, home);
  assert.ok(readable('~/.volta/tools/image/node'));
  for (const p of ['~/.volta/other', '~/.ssh/config', '~/.claude/.credentials.json', '~/.claude/plugins/marketplaces/m/.git/config']) assert.ok(!readable(p), p);
  fs.writeFileSync(overlay, JSON.stringify({ allowRead: ['~/.volta/tools'], denyRead: ['~/.volta/tools/image'] }));
  const both = JSON.parse(fenceText({ ...opts, overlay })).sandbox.filesystem;
  assert.ok(!both.allowRead.includes('~/.volta/tools') && !readableBy(both, home)('~/.volta/tools/image/x'));
});

test('reads: node, npm and npx as the run\'s PATH finds them; a version manager\'s shim gets its manager\'s named folders', () => {
  const { home, opts, warnings, mk, put } = homeFixture();
  const exe = (p) => { put(p); fs.chmodSync(path.join(home, p), 0o755); };
  const allowOf = (o) => JSON.parse(fenceText({ ...opts, ...o })).sandbox.filesystem.allowRead.map((p) => expand(p, home));
  exe('.nvm/versions/node/v1/lib/node_modules/npm/bin/npm-cli.js');
  put('.nvm/versions/node/v1/lib/node_modules/npm/package.json', '{}');
  for (const b of ['npm', 'npx']) fs.symlinkSync(path.join(home, '.nvm/versions/node/v1/lib/node_modules/npm/bin/npm-cli.js'), path.join(home, `.nvm/versions/node/v1/bin/${b}`));
  fs.chmodSync(path.join(home, '.nvm/versions/node/v1/bin/node'), 0o755);
  const nvm = allowOf({ env: { PATH: `${home}/.nvm/versions/node/v1/bin:/usr/bin:/bin` } });
  assert.ok(nvm.includes(path.join(home, '.nvm/versions/node/v1')), nvm.join(' '));
  assert.ok(!warnings.some((w) => w.includes('shim')));
  const managed = (dir, made, want, extra = {}) => {
    warnings.length = 0;
    const fsConf = JSON.parse(fenceText({ ...opts, env: { PATH: `${home}/${dir}:/usr/bin:/bin` }, execPath: '/usr/bin/true', ...extra })).sandbox.filesystem;
    const list = fsConf.allowRead.map((p) => expand(p, home));
    for (const p of want) assert.ok(list.includes(path.join(home, p)), `${dir}: ${p} in ${list.join(' ')}`);
    assert.equal(warnings.filter((w) => w.includes('shim;')).length, 1, warnings.join('\n'));
    for (const p of made) assert.ok(readableBy(fsConf, home)(path.join(home, p)), p);
    return { fsConf, list };
  };
  exe('.volta/bin/volta-shim');
  exe('.volta/tools/image/node/22/bin/node');
  put('.volta/cache/x');
  for (const b of ['node', 'npm', 'npx']) fs.symlinkSync(path.join(home, '.volta/bin/volta-shim'), path.join(home, `.volta/bin/${b}`));
  const volta = managed('.volta/bin', ['.volta/tools/image/node/22/bin/node', '.volta/bin/node'], ['.volta/bin', '.volta/tools']);
  assert.ok(!volta.list.includes(path.join(home, '.volta')) && !readableBy(volta.fsConf, home)('~/.volta/cache/x'));
  exe('.asdf/shims/node');
  exe('.asdf/installs/nodejs/22/bin/node');
  mk('.asdf/plugins/nodejs');
  put('.tool-versions', 'nodejs 22\n');
  put('.asdf/downloads/x');
  const asdf = managed('.asdf/shims', ['.asdf/installs/nodejs/22/bin/node', '.tool-versions'], ['.asdf/shims', '.asdf/installs', '.asdf/plugins', '.tool-versions']);
  assert.ok(!readableBy(asdf.fsConf, home)('~/.asdf/downloads/x'));
  exe('.local/share/mise/shims/node');
  exe('.local/share/mise/installs/node/22/bin/node');
  managed('.local/share/mise/shims', ['.local/share/mise/installs/node/22/bin/node'], ['.local/share/mise']);
  exe('.local/share/fnm/node-versions/v2/installation/bin/node');
  mk('.local/share/fnm/node-versions/v2/installation/lib/node_modules');
  mk('Library/Caches/fnm_multishells');
  fs.symlinkSync(path.join(home, '.local/share/fnm/node-versions/v2/installation'), path.join(home, 'Library/Caches/fnm_multishells/1_2'));
  managed('Library/Caches/fnm_multishells/1_2/bin', ['Library/Caches/fnm_multishells/1_2/bin/node'],
    ['Library/Caches/fnm_multishells', '.local/share/fnm/node-versions/v2/installation']);
  const overlay = path.join(tmpHome(), 'fence.json');
  fs.writeFileSync(overlay, JSON.stringify({ denyRead: ['~/.volta/tools'] }));
  warnings.length = 0;
  const guarded = allowOf({ overlay, env: { PATH: `${home}/.volta/bin` } });
  assert.ok(guarded.includes(path.join(home, '.volta/bin')) && !guarded.includes(path.join(home, '.volta/tools')));
  assert.ok(warnings.some((w) => w.includes('back') && w.includes('.volta/tools')), warnings.join('\n'));
  warnings.length = 0;
  const suite = JSON.parse(fenceText({ ...opts, agent: null, env: { PATH: `${home}/.volta/bin` } })).sandbox.filesystem.allowRead.map((p) => expand(p, home));
  assert.ok(!warnings.some((w) => w.includes('shim')) && !suite.includes(path.join(home, '.volta/bin')));
});

test('reads: every link on the way to the agent binary and to node is read back as one entry, never its folder', () => {
  const { home, wt, opts, mk, put } = homeFixture();
  put('.codex/packages/standalone/releases/0.174.0/codex-package.json', '{}');
  put('.codex/packages/standalone/releases/0.174.0/bin/codex');
  fs.chmodSync(path.join(home, '.codex/packages/standalone/releases/0.174.0/bin/codex'), 0o755);
  fs.symlinkSync('releases/0.174.0', path.join(home, '.codex/packages/standalone/current'));
  fs.symlinkSync(path.join(home, '.codex/packages/standalone/current/bin/codex'), path.join(home, '.local/bin/codex'));
  put('.local/bin/other-tool');
  mk('bin');
  fs.chmodSync(path.join(home, '.nvm/versions/node/v1/bin/node'), 0o755);
  fs.symlinkSync(path.join(home, '.nvm/versions/node/v1/bin/node'), path.join(home, 'bin/node'));
  put('bin/secret-script');
  const env = { PATH: `${home}/bin:${home}/.local/bin:/usr/bin:/bin` };
  const conf = JSON.parse(fenceText({ ...opts, agent: 'codex', agentBin: 'codex', env }));
  const list = conf.sandbox.filesystem.allowRead.map((p) => expand(p, home));
  for (const p of ['.local/bin/codex', '.codex/packages/standalone/current', '.codex/packages/standalone/releases/0.174.0', 'bin/node']) {
    assert.ok(list.includes(path.join(home, p)), `${p} in ${list.join(' ')}`);
  }
  for (const p of ['.local/bin', 'bin', '.local']) assert.ok(!list.includes(path.join(home, p)), p);
  const readable = readableBy(conf.sandbox.filesystem, home);
  for (const p of ['~/.local/bin/other-tool', '~/bin/secret-script']) assert.ok(!readable(p), p);
  assert.ok(conf.permissions.deny.includes(`Read(/${home}/.local/bin/other-tool)`) && !conf.permissions.deny.includes(`Read(/${home}/.local/bin/codex)`));
  const table = codexFenceArgs({ ...opts, cwd: wt, agentBin: 'codex', env }).find((v) => v.includes('.filesystem='));
  const has = (p, access) => table.includes(`${JSON.stringify(p)}=${JSON.stringify(access)}`);
  for (const p of ['.local/bin/codex', '.codex/packages/standalone/current', 'bin/node']) assert.ok(has(path.join(home, p), 'read'), p);
  for (const p of ['.local/bin', 'bin']) assert.ok(!table.includes(`${JSON.stringify(path.join(home, p))}=`), p);
  fs.symlinkSync(path.join(home, 'other-repo'), path.join(home, 'or'));
  put('other-repo/bin/codex');
  fs.chmodSync(path.join(home, 'other-repo/bin/codex'), 0o755);
  const via = JSON.parse(fenceText({ ...opts, agent: 'codex', agentBin: path.join(home, 'or/bin/codex'), env })).sandbox.filesystem.allowRead.map((p) => expand(p, home));
  assert.ok(!via.includes(path.join(home, 'or')) && !via.includes(path.join(home, 'other-repo')), via.join(' '));
});

test('reads: a link to a folder on the way to the agent reads back the link, not the folder it leads to', () => {
  const { home, opts, mk, put } = homeFixture();
  fs.rmSync(path.join(home, '.local/bin'), { recursive: true });
  mk('dotfiles/bin');
  put('dotfiles/bin/claude');
  fs.chmodSync(path.join(home, 'dotfiles/bin/claude'), 0o755);
  put('dotfiles/bin/other-script');
  fs.symlinkSync(path.join(home, 'dotfiles/bin'), path.join(home, '.local/bin'));
  const conf = JSON.parse(fenceText({ ...opts, env: { PATH: `${home}/.local/bin:/usr/bin:/bin` } }));
  const list = conf.sandbox.filesystem.allowRead.map((p) => expand(p, home));
  assert.ok(list.includes(path.join(home, '.local/bin')) && list.includes(path.join(home, 'dotfiles/bin/claude')), list.join(' '));
  assert.ok(!list.includes(path.join(home, 'dotfiles/bin')) && !list.includes(path.join(home, 'dotfiles')), list.join(' '));
  const readable = readableBy(conf.sandbox.filesystem, home);
  assert.ok(readable('~/dotfiles/bin/claude') && !readable('~/dotfiles/bin/other-script'));
  assert.ok(conf.permissions.deny.includes(`Read(/${home}/dotfiles/bin/other-script)`));
});

test('reads: a plugin marketplace\'s .git/config is denied in both halves', () => {
  const { home, wt, repo, common, tmp, opts, mk } = homeFixture();
  mk('.claude/plugins/marketplaces/m');
  const conf = JSON.parse(fenceText(opts));
  assert.ok(conf.sandbox.filesystem.denyRead.includes('~/.claude/plugins/marketplaces/m/.git/config'));
  assert.ok(!readableBy(conf.sandbox.filesystem, home)('~/.claude/plugins/marketplaces/m/.git/config'));
  assert.ok(!readableBy(conf.sandbox.filesystem, home)('~/.claude/plugins/marketplaces/m/skills/s/SKILL.md'));
  for (const r of ['Read(~/.claude/plugins/marketplaces/m/.git/config)', 'Read(~/.claude/plugins/marketplaces/*/.git/config)']) assert.ok(conf.permissions.deny.includes(r), r);
  const cc = path.join(home, '.config/cc');
  assert.ok(JSON.parse(fenceText({ ...opts, env: { ...opts.env, CLAUDE_CONFIG_DIR: cc } })).permissions.deny.includes(`Read(/${cc}/plugins/marketplaces/*/.git/config)`));
  const table = codexFenceArgs({ ...opts, cwd: wt, agentBin: 'codex' }).find((v) => v.includes('.filesystem='));
  assert.ok(table.includes(`${JSON.stringify('~/.claude/plugins/marketplaces/m/.git/config')}="deny"`), table);
  const lines = testProfile({ worktree: wt, repoRoot: repo, home, overlay: NO_OVERLAY, commonDir: common, tmp, execPath: opts.execPath }).split('\n');
  assert.ok(lines.findLast((l) => l.startsWith('(deny file-read*')).includes(`(subpath "${home}/.claude/plugins/marketplaces/m/.git/config")`));
});

test('reads: a derived entry that would reopen too much is left out with a warning', () => {
  const { home, opts, warnings, mk, put } = homeFixture();
  const allowOf = (o) => JSON.parse(fenceText({ ...opts, ...o })).sandbox.filesystem.allowRead.map((p) => expand(p, home));
  const warned = (p) => warnings.some((w) => w.includes(`back ${p}:`));
  for (const dir of [home, path.dirname(home)]) {
    warnings.length = 0;
    const list = allowOf({ env: { ...opts.env, CLAUDE_CONFIG_DIR: dir } });
    assert.ok(!list.some((p) => p.includes('shell-snapshots') || p.includes('/projects/')), dir);
    assert.ok(warned(dir), dir);
  }
  for (const [where, pathDirs] of [['bin/claude', `${home}/bin`], ['.local/bin/claude', `${home}/.local/bin`], ['code/scripts/claude', `${home}/code/scripts`]]) {
    fs.rmSync(path.join(home, where), { force: true });
    put(where);
    fs.chmodSync(path.join(home, where), 0o755);
    const list = allowOf({ env: { PATH: pathDirs } });
    assert.ok(list.includes(path.join(home, where)), where);
    assert.ok(!list.includes(path.dirname(path.join(home, where))) && !list.includes(path.join(home, path.dirname(path.dirname(where)))), where);
  }
  put('code/pkg/package.json', '{}');
  put('code/pkg/bin/claude');
  fs.chmodSync(path.join(home, 'code/pkg/bin/claude'), 0o755);
  const inRepo = allowOf({ env: { PATH: `${home}/code/pkg/bin` } });
  assert.ok(inRepo.includes(path.join(home, 'code/pkg/bin/claude')) && !inRepo.includes(path.join(home, 'code/pkg')));
  const pkg = path.join(home, '.npm-global/lib/node_modules/@anthropic-ai/claude-code');
  put('.npm-global/lib/node_modules/@anthropic-ai/claude-code/package.json', '{}');
  put('.npm-global/lib/node_modules/@anthropic-ai/claude-code/cli.js');
  fs.chmodSync(path.join(pkg, 'cli.js'), 0o755);
  mk('.npm-global/bin');
  fs.symlinkSync(path.join(pkg, 'cli.js'), path.join(home, '.npm-global/bin/claude'));
  const npm = allowOf({ env: { PATH: `${home}/.npm-global/bin` } });
  assert.ok(npm.includes(pkg) && !npm.includes(path.join(home, '.npm-global/lib/node_modules')), npm.join(' '));
  put('.codex/packages/standalone/v1/codex-package.json', '{}');
  put('.codex/packages/standalone/v1/bin/codex');
  fs.chmodSync(path.join(home, '.codex/packages/standalone/v1/bin/codex'), 0o755);
  assert.ok(allowOf({ agent: 'codex', agentBin: 'codex', env: { PATH: `${home}/.codex/packages/standalone/v1/bin` } }).includes(path.join(home, '.codex/packages/standalone/v1')));
  const support = path.join(home, 'Library/Application Support');
  put('Library/Application Support/codex-package.json', '{}');
  put('Library/Application Support/bin/claude');
  fs.chmodSync(path.join(support, 'bin/claude'), 0o755);
  warnings.length = 0;
  const list = allowOf({ env: { PATH: `${support}/bin` } });
  assert.ok(!list.includes(support));
  assert.ok(warned(support));
  put('bin/node');
  assert.ok(allowOf({ execPath: path.join(home, 'bin/node') }).includes(path.join(home, 'bin/node')));
  mk('lib/node_modules');
  warnings.length = 0;
  assert.ok(!allowOf({ execPath: path.join(home, 'bin/node') }).includes(home));
  assert.ok(warned(home));
});

test('reads: every file ~/.gitconfig may include, conditions not evaluated, and its excludes and attributes files', () => {
  const { home, opts, warnings, put } = homeFixture();
  put('.gitconfig', [
    '[include]', '\tpath = ~/.gitconfig-work',
    '[includeIf "gitdir:~/never/"]', '\tpath = conf.d/never.inc',
    '[core]', '\texcludesFile = ~/.gitignore_global', '\tattributesFile = ~/.gitattributes_global', '',
  ].join('\n'));
  put('.gitconfig-work', '[include]\n\tpath = nested/inner.inc\n[core]\n\texcludesFile = relative-ignore\n');
  put('nested/inner.inc', '[user]\n\temail = alice@example.com\n');
  put('conf.d/never.inc', '[user]\n\tname = alice\n');
  const fsConf = JSON.parse(fenceText(opts)).sandbox.filesystem;
  for (const f of ['.gitconfig-work', 'conf.d/never.inc', 'nested/inner.inc', '.gitignore_global', '.gitattributes_global']) {
    assert.ok(fsConf.allowRead.includes(path.join(home, f)), f);
  }
  assert.ok(readableBy(fsConf, home)('~/conf.d/never.inc'));
  assert.ok(warnings.some((w) => w.includes('relative-ignore')), warnings.join('\n'));
});

test('reads: a worktree reached through a link in home is read back and never denied', () => {
  const { home, opts } = homeFixture();
  fs.symlinkSync(path.join(home, 'personal'), path.join(home, 'code'));
  fs.symlinkSync(home, path.join(home, 'loop'));
  const wt = path.join(home, 'code/yolo/.claude/worktrees/w');
  const conf = JSON.parse(fenceText({ ...opts, worktree: wt }));
  assert.ok(conf.sandbox.filesystem.allowRead.includes(wt));
  assert.ok(conf.sandbox.filesystem.allowRead.includes(path.join(home, 'personal/yolo/.claude/worktrees/w')));
  const reads = conf.permissions.deny.filter((r) => r.startsWith(`Read(/${home}`));
  for (const p of [`${home}/code`, `${home}/personal`, wt, `${home}/personal/yolo/.claude/worktrees/w`]) {
    assert.ok(!reads.some((r) => r === `Read(/${p})` || r === `Read(/${p}/**)`), p);
  }
  assert.ok(reads.includes(`Read(/${home}/other-repo/**)`));
  assert.ok(reads.includes(`Read(/${home}/code/yolo/host/**)`) && reads.includes(`Read(/${home}/personal/yolo/host/**)`));
  assert.ok(reads.includes(`Read(/${home}/loop/**)`) || reads.includes(`Read(/${home}/loop)`));
});

test('reads: the Read tool gets a deny for each home entry off the allow list, none on the way to one', () => {
  const { home, wt, opts, put } = homeFixture();
  for (const n of ['we[ir]d*?.txt', '#hash', '!bang', 'back\\slash', 'trail  ', '.local/bin/other-tool']) put(n);
  const deny = JSON.parse(fenceText(opts)).permissions.deny;
  assert.ok(!deny.includes(`Read(/${home}/.local/bin/claude)`) && !deny.includes(`Read(/${home}/.local/bin/**)`));
  for (const r of [`Read(/${home}/.ssh/**)`, `Read(/${home}/other-repo/**)`, `Read(/${home}/notes.txt)`, `Read(/${home}/.config/gh/**)`,
    `Read(/${home}/personal/yolo/host/**)`, `Read(/${home}/personal/yolo/.claude/worktrees/other/**)`, `Read(/${home}/.local/bin/other-tool)`]) {
    assert.ok(deny.includes(r), r);
  }
  for (const r of [`Read(/${home}/we\\[ir\\]d\\*\\?.txt)`, `Read(/${home}/\\#hash)`, `Read(/${home}/\\!bang)`, `Read(/${home}/back\\\\slash)`, `Read(/${home}/trail\\ \\ )`]) {
    assert.ok(deny.includes(r), r);
  }
  const reads = deny.filter((r) => r.startsWith(`Read(/${home}`));
  for (const p of [home, `${home}/personal`, `${home}/personal/yolo`, `${home}/.config`, `${home}/.config/git`, `${home}/.claude`, `${home}/.gitconfig`, wt, `${home}/personal/yolo/.git`]) {
    assert.ok(!reads.some((r) => r === `Read(/${p})` || r === `Read(/${p}/**)`), p);
  }
  assert.ok(deny.includes('Read(~/.claude/.credentials.json)'));
});

test('reads: the test profile denies home, reads the list back, then denies again', () => {
  const { home, repo, common, wt, tmp, opts } = homeFixture();
  const lines = testProfile({ worktree: wt, repoRoot: repo, home, overlay: NO_OVERLAY, commonDir: common, tmp, execPath: opts.execPath }).split('\n');
  const homeDeny = lines.indexOf(`(deny file-read* (subpath "${home}"))`);
  const meta = lines.findIndex((l) => l.startsWith('(allow file-read-metadata'));
  const allow = lines.findIndex((l) => l.startsWith('(allow file-read*'));
  const deny = lines.findLastIndex((l) => l.startsWith('(deny file-read*'));
  assert.ok(homeDeny > 0 && homeDeny < meta && meta < allow && allow < deny, 'SBPL: the last match wins');
  for (const p of [wt, common, `${home}/.gitconfig`, `${home}/.config/git`, `${home}/.nvm/versions/node/v1`, tmp]) assert.ok(lines[allow].includes(`(subpath "${p}")`), p);
  assert.ok(!lines[allow].includes(`(subpath "${home}/.claude`), 'the suite reads no agent state');
  for (const p of [home, `${home}/personal`, `${home}/personal/yolo/.claude/worktrees`, `${home}/.config`]) assert.ok(lines[meta].includes(`(literal "${p}")`), p);
  for (const p of ['.config/yolo', '.ssh', '.claude/.credentials.json']) assert.ok(lines[deny].includes(`(subpath "${home}/${p}")`), p);
  assert.ok(!lines[deny].includes(`(subpath "${home}")`));
});

test('checkCwd: the allow list does not let a cwd inside a narrower deny through', () => {
  const { home, opts } = homeFixture();
  for (const cwd of [`${home}/.ssh/wt`, `${home}/.config/yolo/wt`, `${home}/Library/Safari/wt`, `${home}/.claude/ide/wt`]) {
    assert.throws(() => checkCwd(cwd, { ...opts, worktree: cwd }), /inside/, cwd);
  }
  checkCwd(opts.worktree, opts);
  checkCwd(`${home}/elsewhere/wt`, { ...opts, worktree: `${home}/elsewhere/wt` });
  assert.throws(() => checkCwd(home, opts), /home/);
});

const codexTable = (opts, extra = {}) => {
  const v = codexFenceArgs({ ...opts, cwd: opts.worktree, agentBin: 'codex', ...extra }).find((x) => x.includes('.filesystem='));
  return Object.fromEntries([...v.slice(v.indexOf('={') + 2, -1).matchAll(/"((?:[^"\\]|\\.)*)"="(\w+)"/g)].map((m) => [JSON.parse(`"${m[1]}"`), m[2]]));
};

test('codex: home is not an entry; each entry of home is denied but the folders on the way to a grant', () => {
  const { home, repo, common, wt, opts } = homeFixture();
  const table = codexTable(opts, { gitDir: path.join(common, 'worktrees/w') });
  for (const k of [home, '~', '~/']) assert.ok(!(k in table), k);
  for (const p of ['notes.txt', 'other-repo', 'Library', '.claude.json', '.config/gh', 'personal/yolo/host', 'personal/yolo/.claude/worktrees/other']) {
    assert.equal(table[path.join(home, p)] || table[`~/${p}`], 'deny', p);
  }
  assert.equal(table['~/.ssh'], 'deny');
  assert.ok(!(path.join(home, '.ssh') in table));
  for (const p of ['personal', 'personal/yolo', 'personal/yolo/.claude', 'personal/yolo/.claude/worktrees', '.config', '.nvm']) assert.ok(!(path.join(home, p) in table), p);
  assert.equal(table[wt], 'write');
  assert.equal(table[path.join(repo, '.git')], 'write');
});

test('codex: ~/ keys count as granted, so their expanded paths are not denied', () => {
  const { home, opts } = homeFixture();
  const table = codexTable(opts);
  assert.equal(table['~/.gitconfig'], 'read');
  assert.equal(table['~/.config/git'], 'read');
  for (const p of ['.gitconfig', '.config/git', '.config']) assert.ok(!(path.join(home, p) in table), p);
  const link = path.join(fs.realpathSync(tmpHome()), 'home');
  fs.symlinkSync(home, link);
  const byLink = homeDenies({ [path.join(home, 'personal/yolo')]: 'read' }, link);
  assert.ok(!(path.join(link, 'personal') in byLink));
  assert.equal(byLink[path.join(link, 'notes.txt')], 'deny');
});

test('codex: a folder on the way to a grant that cannot be listed stops the run', (t) => {
  const { home, opts } = homeFixture();
  const personal = path.join(home, 'personal');
  fs.chmodSync(personal, 0o311);
  t.after(() => fs.chmodSync(personal, 0o755));
  assert.throws(() => codexTable(opts), new RegExp(`fence cannot list ${personal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: EACCES`));
  assert.throws(() => homeDenies({}, path.join(home, 'missing')), /cannot list .*missing: ENOENT/);
});

test('claude: a folder on the way that cannot be listed stops the run; an entry that cannot be stat\'d gets both rules', (t) => {
  const home = fs.realpathSync(tmpHome());
  const way = path.join(home, 'personal');
  const wt = path.join(way, 'yolo');
  fs.mkdirSync(wt, { recursive: true });
  fs.writeFileSync(path.join(way, 'notes'), 'x');
  const esc = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  fs.chmodSync(way, 0o311);
  t.after(() => fs.chmodSync(way, 0o755));
  assert.throws(() => homeReadDenies(home, [wt]), new RegExp(`the claude fence cannot list ${esc(way)}: EACCES`));
  assert.throws(() => homeReadDenies(path.join(home, 'missing'), []), /cannot list .*missing: ENOENT/);
  fs.chmodSync(way, 0o644);
  const out = homeReadDenies(home, [wt]);
  assert.ok(out.includes(`Read(/${way}/notes)`), out.join('\n'));
  assert.ok(out.includes(`Read(/${way}/notes/**)`), out.join('\n'));
  assert.ok(!out.some((r) => r.includes(wt)), out.join('\n'));
});

test('codex: a link in home is denied as itself, never followed', () => {
  const { home, opts } = homeFixture();
  fs.symlinkSync(path.join(home, 'other-repo'), path.join(home, 'shortcut'));
  const table = codexTable(opts);
  assert.equal(table[path.join(home, 'shortcut')], 'deny');
  assert.ok(!(path.join(home, 'shortcut/.env') in table));
});
