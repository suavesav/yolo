#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const CONFIG_NAME = 'yolo.config.json';
export const configPath = (root = ROOT) => path.join(root, CONFIG_NAME);

const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const DNS_NAME = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`, 'i');
const TEAM = /^[A-Z0-9]{10}$/;
const BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export const AGENT_NAMES = ['claude', 'codex'];
export const DEFAULT_AGENT = 'claude';

export const HOST_PORT = 4790;
const LOOPBACK = ['localhost', '127.0.0.1'];

export class ConfigError extends Error {}

export function secureServer(server) {
  const url = new URL(server);
  if (LOOPBACK.includes(url.hostname)) return url.href;
  const port = url.port || HOST_PORT;
  return `https://${url.hostname}:${port}/`;
}

export function serverHost(server) {
  let url;
  try { url = new URL(server); } catch { throw new ConfigError(`server is not a URL: ${server}`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConfigError(`server must be http or https: ${server}`);
  if (url.username || url.password) throw new ConfigError(`server must carry no userinfo: ${server}`);
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new ConfigError(`server must be scheme://host[:port]/ with nothing after: ${server}`);
  }
  const { hostname } = url;
  if (!DNS_NAME.test(hostname) || /^[\d.]+$/.test(hostname)) {
    throw new ConfigError(`server host must be a DNS name: ${hostname}`);
  }
  return hostname;
}

export function validateConfig(raw, file = CONFIG_NAME) {
  const bad = (what) => { throw new ConfigError(`${file}: ${what}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('must be a JSON object');
  const out = {};
  const server = typeof raw.server === 'string' ? raw.server.trim() : '';
  if (!server) bad('server is required, https://<mac>.<tailnet>.ts.net:4790/');
  try { serverHost(server); } catch (e) { bad(e.message); }
  out.server = secureServer(server);
  if (typeof raw.team !== 'string' || !TEAM.test(raw.team)) bad('team must be the 10-character Apple team id');
  out.team = raw.team;
  if (typeof raw.bundleId !== 'string' || !BUNDLE_ID.test(raw.bundleId)) bad('bundleId must be dotted labels, like yolo.yourname');
  out.bundleId = raw.bundleId;
  if (raw.solo === undefined || raw.solo === null || raw.solo === '') out.solo = null;
  else if (typeof raw.solo === 'string' && /^https?:\/\//.test(raw.solo)) out.solo = raw.solo.replace(/\/+$/, '');
  else bad('solo must be an http(s) URL or null');
  if (raw.notify === undefined || raw.notify === null || raw.notify === '') out.notify = null;
  else if (typeof raw.notify === 'string' && /^https?:\/\//.test(raw.notify)) out.notify = raw.notify;
  else bad('notify must be an http(s) URL or null');
  if (raw.agent === undefined || raw.agent === null || raw.agent === '') out.agent = DEFAULT_AGENT;
  else if (AGENT_NAMES.includes(raw.agent)) out.agent = raw.agent;
  else bad(`agent must be one of ${AGENT_NAMES.join(', ')}`);
  return out;
}

export function readConfig(root = ROOT) {
  const file = configPath(root);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') throw new ConfigError(`${CONFIG_NAME} not found in ${root}: copy yolo.config.example.json and fill it in`);
    throw e;
  }
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new ConfigError(`${CONFIG_NAME}: ${e.message}`); }
  return validateConfig(raw);
}

export function writeConfig(conf, root = ROOT) {
  const out = validateConfig(conf);
  fs.writeFileSync(configPath(root), JSON.stringify(out, null, 2) + '\n');
  return out;
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const key = process.argv[2];
  try {
    const conf = readConfig();
    if (!key) { process.stdout.write(JSON.stringify(conf, null, 2) + '\n'); }
    else if (key === 'serverHost') process.stdout.write(serverHost(conf.server) + '\n');
    else if (Object.hasOwn(conf, key)) process.stdout.write((conf[key] ?? '') + '\n');
    else { console.error(`unknown key ${key}; one of ${Object.keys(conf).join(', ')}, serverHost`); process.exit(2); }
  } catch (e) {
    console.error(e instanceof ConfigError ? e.message : e);
    process.exit(1);
  }
}
