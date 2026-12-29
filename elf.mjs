// Some Assembly Required: follows a repo's README on a brand new Sprite and reports where it breaks.
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createServer } from 'node:http';

const GH = process.env.GH_BASE || 'http://sprite.internal/v1/gateway/github/gWg2YvKIXMrIyviFqKnrKA';
const SPRITES = process.env.SPRITES_BASE || 'https://api.sprites.dev';
const TOKEN = readFileSync(`${homedir()}/.elf-token`, 'utf8').trim();
const STATE = `${homedir()}/elf-state.json`;
const TEMP = 'sar-run-';

async function github(path, raw = false) {
  const res = await fetch(GH + path, { headers: { accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${path}: ${await res.text()}`);
  return raw ? res.text() : res.json();
}

// One step per command line inside shell code blocks.
function extractSteps(readme, name) {
  const steps = [];
  const blocks = readme.replace(/\r/g, '').matchAll(/^[ \t]*```[ \t]*(bash|sh|shell|console)\b[^\n]*\n([\s\S]*?)^[ \t]*```/gim);
  for (const [, lang, body] of blocks) {
    let lines = body.replace(/\\\n\s*/g, ' ').split('\n').map(l => l.trim());
    if (lang.toLowerCase() === 'console' || lines.some(l => l.startsWith('$ '))) {
      lines = lines.filter(l => l.startsWith('$ ')).map(l => l.slice(2));
    }
    for (const cmd of lines) {
      if (!cmd || cmd.startsWith('#')) continue;
      let skip = null;
      if (cmd.startsWith('git clone') && cmd.toLowerCase().includes(name.toLowerCase())) skip = 'already cloned';
      else if (cmd.toLowerCase() === `cd ${name.toLowerCase()}`) skip = 'already inside the repo';
      else if (/^(npm (start|run (dev|start|serve))|yarn (start|dev)|pnpm (start|dev)|node \S*server\S*)/.test(cmd)) skip = 'starts a server that never exits';
      steps.push({ cmd, skip });
    }
  }
  return steps;
}

function buildScript(full, steps) {
  const out = [
    'rm -rf /tmp/elf-run; mkdir -p /tmp/elf-run; cd /tmp/elf-run',
    'export CI=true',
    `git clone -q --depth 1 https://github.com/${full}.git repo </dev/null 2>&1 && cd repo || { echo "__ELF_CLONE_FAILED__"; exit 0; }`,
  ];
  steps.forEach((s, i) => {
    if (s.skip) return;
    out.push(`echo "__ELF_START_${i}__"`, '{', s.cmd, '} </dev/null 2>&1', 'rc=$?', `echo; echo "__ELF_END_${i}_\${rc}__"`, '[ $rc -eq 0 ] || exit 0');
  });
  out.push('echo "__ELF_DONE__"');
  return out.join('\n') + '\n';
}

async function sprites(method, path, body, ms = 60000) {
  const res = await fetch(`${SPRITES}/v1/sprites${path}`, {
    method, body,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body?.startsWith('{') && { 'content-type': 'application/json' }) },
    signal: AbortSignal.timeout(ms),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Sprites ${res.status} for ${method} ${path || '/'}: ${text}`);
  return text;
}

// Every test gets a brand new Sprite, which is deleted afterwards. Its name does not
// start with "elf-", so it has no access to the GitHub connector.
async function runOnFreshSprite(script) {
  // Remove anything left behind by an interrupted run.
  const { sprites: left = [] } = JSON.parse(await sprites('GET', `?prefix=${TEMP}`));
  for (const s of left) if (s.name.startsWith(TEMP)) await sprites('DELETE', `/${s.name}`);
  const name = TEMP + Date.now().toString(36);
  await sprites('POST', '', JSON.stringify({ name }));
  console.log(`Created fresh Sprite ${name}`);
  try {
    const text = await sprites('POST', `/${name}/exec?cmd=bash&stdin=true`, script, 240000);
    // Drop the control bytes that frame the output.
    return text.replace(/[\x00-\x08\x0b-\x1f]/g, '');
  } finally {
    await sprites('DELETE', `/${name}`).then(() => console.log(`Deleted ${name}`))
      .catch(e => console.error(`Could not delete ${name}: ${e.message}`));
  }
}

function judge(steps, output) {
  if (output.includes('__ELF_CLONE_FAILED__')) return { ok: false, step: 0, cmd: 'git clone', log: output };
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].skip) continue;
    const from = output.indexOf(`__ELF_START_${i}__`);
    const end = output.match(new RegExp(`__ELF_END_${i}_(\\d+)__`));
    const log = from < 0 ? output : output.slice(from + `__ELF_START_${i}__`.length, end ? end.index : undefined).trim();
    if (!end || end[1] !== '0') return { ok: false, step: i + 1, cmd: steps[i].cmd, code: end ? Number(end[1]) : null, log: log.slice(-1500) };
  }
  if (!output.includes('__ELF_DONE__')) return { ok: false, step: null, cmd: null, log: output.slice(-1500) };
  return { ok: true };
}

const MARK = '<!-- some-assembly-required -->';
const loadState = () => { try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return {}; } };

async function fileIssue(full, commit, result, lastGood) {
  const me = (await github('/user')).login;
  if (full.split('/')[0].toLowerCase() !== me.toLowerCase()) return null; // never write on other people's repos
  const open = await github(`/repos/${full}/issues?state=open&per_page=100`);
  const old = open.find(i => i.body?.includes(MARK));
  if (old) return old.html_url; // one open report per repo
  const body = [MARK, `I followed this README on a brand new computer at commit ${commit} and got stuck.`,
    '', `**Step ${result.step ?? '?'}:**`, '```', result.cmd ?? 'the run stopped early', '```', '**Output:**', '```', result.log.replace(/```/g, "'''"), '```',
    lastGood && lastGood !== commit ? `Last passed at ${lastGood}. Something changed between ${lastGood} and ${commit}.` : ''].join('\n');
  const res = await fetch(`${GH}/repos/${full}/issues`, {
    method: 'POST', headers: { accept: 'application/vnd.github+json', 'content-type': 'application/json' },
    body: JSON.stringify({ title: `README breaks at step ${result.step ?? '?'}`, body }),
  });
  if (!res.ok) throw new Error(`Could not file the issue: ${res.status} ${await res.text()}`);
  return (await res.json()).html_url;
}

async function latestCommit(full) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(full)) throw new Error('Give the repo as owner/name');
  return (await github(`/repos/${full}/commits?per_page=1`))[0].sha.slice(0, 7);
}

async function testRepo(full, commit, file) {
  const steps = extractSteps(await github(`/repos/${full}/readme`, true), full.split('/')[1]);
  const before = loadState()[full];
  const lastGood = before?.lastGood;
  let result = { ok: null };
  if (steps.some(s => !s.skip)) {
    console.log(`Testing ${full} at ${commit} on a fresh Sprite...`);
    result = judge(steps, await runOnFreshSprite(buildScript(full, steps)));
  }
  const missing = result.log?.match(/: ([\w.-]+): command not found/)?.[1];
  steps.forEach((s, i) => console.log(`  ${i + 1}. ${s.cmd}${s.skip ? `   (skipped: ${s.skip})` : ''}`));
  let issue = null;
  if (result.ok === null) console.log('NOTHING TO TEST: the README has no runnable shell code blocks.');
  else if (result.ok) console.log(`\nASSEMBLED: every step passed at ${commit}.`);
  else {
    console.log(`\nBROKEN AT STEP ${result.step ?? '?'}: ${result.cmd ?? 'the run stopped early'}\n${result.log}`);
    if (missing) console.log(`Missing part: "${missing}" is not installed, and no earlier step installs it.`);
    if (lastGood && lastGood !== commit) console.log(`\nIt last worked at ${lastGood}. Something changed between ${lastGood} and ${commit}.`);
    if (file) { issue = await fileIssue(full, commit, result, lastGood); console.log(issue ? `Issue: ${issue}` : 'No issue filed: not your repo.'); }
  }
  const state = loadState();
  state[full] = { lastGood: result.ok ? commit : lastGood, lastTested: commit, at: new Date().toISOString(), result, missing, issue };
  writeFileSync(STATE, JSON.stringify(state, null, 2));
}

const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function page() {
  const cards = Object.entries(loadState()).sort((a, b) => b[1].at.localeCompare(a[1].at)).map(([name, r]) => {
    const ok = r.result.ok;
    const stamp = ok === null ? 'NOTHING TO TEST' : ok ? 'ASSEMBLED' : `BROKEN AT STEP ${r.result.step ?? '?'}`;
    return `<article><h2>${esc(name)}</h2><p class="stamp ${ok ? 'good' : 'bad'}">${stamp}</p>
<p>Commit ${esc(r.lastTested)} &middot; ${esc(r.at.slice(0, 16).replace('T', ' '))} UTC</p>
${ok === false ? `<pre>$ ${esc(r.result.cmd)}\n${esc(r.result.log)}</pre>` : ''}
${r.missing ? `<p>Missing part: <b>${esc(r.missing)}</b></p>` : ''}
${ok === false && r.lastGood ? `<p>Last worked at ${esc(r.lastGood)}</p>` : ''}
${r.issue ? `<p><a href="${esc(r.issue)}">GitHub issue</a></p>` : ''}</article>`;
  }).join('');
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Some Assembly Required</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:16px;color:#222;background:#0f5132 repeating-linear-gradient(45deg,#0f5132 0 14px,#842029 14px 28px)}
main{max-width:720px;margin:auto}header,article{background:#fffaf0;border:4px dashed #842029;border-radius:12px;padding:16px;margin-bottom:16px}
h1,h2{margin:0;overflow-wrap:anywhere}pre{background:#222;color:#eee;padding:12px;overflow:auto;border-radius:8px}
.stamp{display:inline-block;font-weight:900;border:4px solid;padding:4px 12px;transform:rotate(-3deg)}.good{color:#0f5132}.bad{color:#b02a37}</style>
<main><header><h1>&#129526; Some Assembly Required</h1><p>An elf follows your README on a brand new computer and shows where it breaks.</p></header>${cards || '<article>No reports yet.</article>'}</main>`;
}

const [first, ...rest] = process.argv.slice(2);
if (!first) {
  const repos = await github('/user/repos?visibility=public&affiliation=owner&sort=updated');
  console.log('Usage: node elf.mjs owner/repo [--issue]  |  node elf.mjs watch owner/repo...\nYour public repos:');
  repos.forEach(r => console.log('  ' + r.full_name));
} else if (first === 'watch') {
  // A Sprite sleeps when idle, so a GitHub push webhook (POST /push) wakes it and starts a check.
  // A check only tests the listed repos, and only when there is a new commit.
  let busy = false, again = false;
  async function check() {
    if (busy) { again = true; return; }
    busy = true;
    do {
      again = false;
      for (const full of rest) {
        try {
          const commit = await latestCommit(full);
          if (loadState()[full]?.lastTested !== commit) await testRepo(full, commit, true);
        } catch (e) { console.error(`${full}: ${e.message}`); }
      }
    } while (again);
    busy = false;
  }
  createServer((q, res) => {
    if (q.method === 'POST' && q.url === '/push') {
      q.resume();
      console.log('Push received, checking.');
      res.writeHead(202).end('checking\n');
      check();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page());
  }).listen(8080);
  console.log(`Watching ${rest.join(', ')}. Report page on port 8080.`);
  check();
  setInterval(check, Number(process.env.ELF_EVERY_MS) || 60000);
} else {
  await testRepo(first, await latestCommit(first), rest.includes('--issue'));
}
