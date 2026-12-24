/**
 * PC check relay: a small Cloudflare Worker the owner deploys once. It hands
 * out the checker, takes encrypted reports and saves them to the owner's
 * private GitHub repository. The GitHub token lives here as a Worker secret,
 * never in Deism Studio's download. The relay can't read reports (they're
 * encrypted to the owner's key) and doesn't record IP addresses.
 *
 * Secrets: GITHUB_TOKEN (fine-grained, one repository, Contents read/write),
 * REPO ("owner/name"), OWNER_SECRET (from Deism Studio).
 */

import { checkerTag } from '../shared/pccheck';

export interface RelayEnv {
  GITHUB_TOKEN?: string;
  REPO?: string;
  OWNER_SECRET?: string;
  /** Tests point this at a fake GitHub. */
  GITHUB_API?: string;
}

export const MAX_REPORTS_PER_CHECK = 5;
const MAX_BODY = 16 * 1024 * 1024;
const CODE_RE = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{87})$/;
const ID_RE = /^[0-9a-f]{32}$/;
const PATH_RE = /^reports\/[0-9a-f]{32}\/[0-9TZ-]{15,30}\.dspc$/;
const ORIGIN_RE = /^https?:\/\/[A-Za-z0-9.:-]+$/;

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

async function tagFor(secret: string, rand: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(rand))).slice(0, 16);
}
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
/** Only ids made by the owner's Deism Studio (tagged with the owner secret) are accepted. */
async function validId(env: RelayEnv, id: string): Promise<boolean> {
  return !!env.OWNER_SECRET && ID_RE.test(id) && sameText(await tagFor(env.OWNER_SECRET, id.slice(0, 16)), id.slice(16));
}

const text = (body: string, status = 200, type = 'text/plain; charset=utf-8', extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra } });
const json = (v: unknown, status = 200) => text(JSON.stringify(v), status, 'application/json');

function github(env: RelayEnv, path: string, init: RequestInit = {}, accept = 'application/vnd.github+json') {
  const api = (env.GITHUB_API || 'https://api.github.com').replace(/\/$/, '');
  return fetch(`${api}/repos/${env.REPO}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept,
      'user-agent': 'deism-pc-check-relay',
      'x-github-api-version': '2022-11-28',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
  });
}

async function listReports(env: RelayEnv): Promise<{ path: string; checkId: string; size: number }[]> {
  const repo = await github(env, '');
  if (!repo.ok) throw new Error(`GitHub said ${repo.status} for the repository`);
  const branch = ((await repo.json()) as { default_branch?: string }).default_branch || 'main';
  const tree = await github(env, `/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  if (tree.status === 404 || tree.status === 409) return [];
  if (!tree.ok) throw new Error(`GitHub said ${tree.status} for the file list`);
  const t = (await tree.json()) as { tree?: { path: string; type: string; size?: number }[] };
  return (t.tree ?? [])
    .filter((x) => x.type === 'blob' && PATH_RE.test(x.path))
    .map((x) => ({ path: x.path, checkId: x.path.split('/')[1]!, size: x.size ?? 0 }));
}

function page(origin: string, code: string): string {
  const cmd = `& ([scriptblock]::Create((irm '${origin}/p/${code}')))`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PC check</title><meta name="robots" content="noindex">
<style>body{margin:0;background:#0d0f12;color:#e6e8eb;font:15px/1.55 system-ui,Segoe UI,sans-serif}main{max-width:640px;margin:48px auto;padding:0 20px}
h1{font-size:24px;margin:0 0 6px}p{color:#aeb4bc}ul{padding-left:20px;color:#c9ced4}a.btn{display:inline-block;background:#5ee1ff;color:#071015;font-weight:600;padding:11px 18px;border-radius:8px;text-decoration:none;margin:8px 0}
.box{background:#161a1f;border:1px solid #262c33;border-radius:10px;padding:16px 18px;margin:18px 0}code{display:block;background:#0a0c0f;border:1px solid #262c33;border-radius:6px;padding:10px;font:13px Consolas,monospace;word-break:break-all;color:#e6e8eb}
small{color:#8a929b}ol.steps{padding-left:22px;color:#c9ced4}ol.steps li{margin:6px 0}summary{cursor:pointer;font-weight:600}a.btn{font-size:17px;padding:14px 24px}</style></head><body><main>
<h1>PC check</h1><p>Someone asked you to run a Deism Studio PC check. It only reads, and it asks before it starts.</p>
<a class="btn" href="/d/${code}">Download the check</a>
<ol class="steps"><li>Open the downloaded file. If Windows warns about it, choose <b>More info</b>, then <b>Run anyway</b>.</li><li>Read what it checks, then type <b>Y</b>.</li><li>Choose <b>Yes</b> when Windows asks for administrator (No runs a shorter check). The report sends itself.</li></ol>
<div class="box"><b>What it looks at</b><ul><li>Files in Downloads, and programs on the Desktop, in Documents, Temp and AppData, with the website each download came from (site name only)</li><li>The Recycle Bin, recently opened files, and program files deleted recently</li><li>Cheat-related websites and searches in your browsers: only those; the rest of your history isn't put in the report</li><li>Running programs and drivers, and the lists Windows keeps of programs that ran</li><li>DMA check: the PCI devices in the PC (names and ids), and only those USB devices that come with DMA cheat cards</li></ul>
<b>What it doesn't</b><ul><li>The contents of your files, passwords or messages</li><li>Your IP address, user name, PC name or email: these are removed, and this site doesn't log them</li><li>Nothing on your PC is changed or installed</li></ul>
The report is encrypted so only the person who sent the link can open it.</div>
<details class="box"><summary>Or paste this into PowerShell</summary><code>${cmd}</code></details>
</main></body></html>`;
}

/** The checker as a .cmd file: a short launcher, then the PowerShell script. origin '' = no relay. */
export function cmdFile(origin: string, code: string, checker: string): string {
  const ps = fill(checker, origin, code);
  const launcher = [
    '@echo off',
    'title Deism Studio PC check',
    'set "DSPC_SELF=%~f0"',
    'set "DSPC_ARG=%~1"',
    'set "DSPC_SID=%~2"',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText($env:DSPC_SELF); $i=$s.IndexOf('##PS'+'-START'); & ([scriptblock]::Create($s.Substring($i))) -Elevated:($env:DSPC_ARG -eq 'elevated')"`,
    'exit /b',
    '##PS-START',
  ].join('\r\n');
  return `${launcher}\r\n${ps.replace(/\r?\n/g, '\r\n')}`;
}
export const fill = (checker: string, origin: string, code: string) => checker.replace("'__DSPC_CODE__'", `'${code}'`).replace("'__DSPC_RELAY__'", `'${origin}'`);

export async function handleRelay(req: Request, env: RelayEnv, checker: string): Promise<Response> {
  const url = new URL(req.url);
  const origin = url.origin;
  const parts = url.pathname.split('/').filter(Boolean);
  const [route, arg] = [parts[0] ?? '', parts[1] ?? ''];
  const configured = !!(env.GITHUB_TOKEN && env.REPO && env.OWNER_SECRET);
  try {
    if (req.method === 'GET' && !route) return json({ service: 'deism-pc-check-relay', v: 1, configured, checker: checkerTag(checker) });
    if (!configured) return text('This relay is missing its secrets (GITHUB_TOKEN, REPO, OWNER_SECRET).', 503);
    if (!ORIGIN_RE.test(origin)) return text('Bad host.', 400);

    if (req.method === 'GET' && (route === 'c' || route === 'd' || route === 'p')) {
      const m = CODE_RE.exec(arg);
      if (!m || !(await validId(env, m[1]!))) return text('This PC check link isn\'t valid. Ask for a new one.', 404);
      if (route === 'c') return text(page(origin, arg), 200, 'text/html; charset=utf-8', { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer' });
      if (route === 'p') return text(fill(checker, origin, arg));
      return text(cmdFile(origin, arg, checker), 200, 'application/octet-stream', { 'content-disposition': 'attachment; filename="DeismPCCheck.cmd"' });
    }

    if (req.method === 'POST' && route === 'r') {
      if (!(await validId(env, arg))) return text('Unknown check.', 404);
      // Refuse an oversized upload before reading it when its size is announced; still check after reading.
      const declared = Number(req.headers.get('content-length') ?? '');
      if (Number.isFinite(declared) && declared > MAX_BODY) return text('That report is too big.', 413);
      const body = (await req.text()).trim();
      if (body.length > MAX_BODY) return text('That report is too big.', 413);
      if (!/^[A-Za-z0-9+/]+=*$/.test(body)) return text('Not a report.', 400);
      if (!atob(body.slice(0, 8)).startsWith('DSPC1')) return text('Not a report.', 400);
      const dir = await github(env, `/contents/reports/${arg}`);
      const have = dir.ok ? ((await dir.json()) as unknown[]).length : 0;
      // Note: two uploads at the same moment can both pass this count (GitHub has no atomic
      // "create if fewer than N"), so a check may end up with one or two reports over the cap.
      if (have >= MAX_REPORTS_PER_CHECK) return text('This check already has the most reports it can take.', 429);
      // Random suffix: uploads in the same millisecond must not collide (GitHub refuses to overwrite
      // without a sha). 24 + 6 characters still fit PATH_RE's [0-9TZ-]{15,30}.
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${String(crypto.getRandomValues(new Uint32Array(1))[0]! % 100_000).padStart(5, '0')}`;
      const put = await github(env, `/contents/reports/${arg}/${name}.dspc`, { method: 'PUT', body: JSON.stringify({ message: `PC check report ${arg.slice(0, 8)}`, content: body }) });
      if (!put.ok) return text(`Couldn't save the report (GitHub said ${put.status}).`, 502);
      return json({ ok: true }, 201);
    }

    // Owner only from here.
    const auth = req.headers.get('authorization') ?? '';
    if (!sameText(auth, `Bearer ${env.OWNER_SECRET}`)) return text('Not allowed.', 401);
    if (req.method === 'GET' && route === 'reports') return json({ reports: await listReports(env) });
    if (route === 'report') {
      const path = url.searchParams.get('path') ?? '';
      if (!PATH_RE.test(path)) return text('Bad path.', 400);
      if (req.method === 'GET') {
        const r = await github(env, `/contents/${path}`, {}, 'application/vnd.github.raw');
        if (!r.ok) return text('Not found.', r.status === 404 ? 404 : 502);
        return new Response(await r.arrayBuffer(), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
      }
      if (req.method === 'DELETE') {
        const meta = await github(env, `/contents/${path}`);
        if (meta.status === 404) return json({ ok: true });
        if (!meta.ok) return text('Not found.', 502);
        const sha = ((await meta.json()) as { sha?: string }).sha;
        const del = await github(env, `/contents/${path}`, { method: 'DELETE', body: JSON.stringify({ message: 'Remove PC check report', sha }) });
        return del.ok ? json({ ok: true }) : text(`GitHub said ${del.status}.`, 502);
      }
    }
    return text('Not found.', 404);
  } catch (e) {
    return text(`Relay error: ${(e as Error).message}`, 502);
  }
}
