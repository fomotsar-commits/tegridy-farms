// The one open GitHub issue an alarm keeps (keeperWatch.mjs: `keeper-alert`; swapBuildWatch.mjs:
// `swap-build-alert`). It holds the alarm's state (keeperHeartbeat.mjs stateMarker), so it says
// what was already sent. Writing it is best effort: a failed write is a warning, never a reason
// the alarm itself is not sent. Null when the run has no token or repository (a run by hand).

export function alertIssue({ env, fetchImpl, log, label, title, description }) {
  const token = String(env.GH_TOKEN ?? env.GITHUB_TOKEN ?? '').trim();
  const repo = String(env.GITHUB_REPOSITORY ?? '').trim();
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  const api = String(env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const call = async (method, path, body) => {
    const res = await fetchImpl(`${api}/repos/${repo}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'x-github-api-version': '2022-11-28' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const warn = (what, e) => log(`::warning title=${label} issue::${what} failed (${e instanceof Error ? e.message.slice(0, 120) : String(e)}): the alarm itself is unaffected.`);
  return {
    async openAlert() {
      const r = await call('GET', `/issues?labels=${label}&state=open&per_page=10`);
      if (r.status !== 200 || !Array.isArray(r.json)) throw new Error(`HTTP ${r.status}`);
      const it = r.json.find((i) => !i.pull_request);
      return it ? { number: it.number, body: it.body ?? '' } : null;
    },
    async open(body) {
      try {
        await call('POST', '/labels', { name: label, color: 'B60205', description });
        const r = await call('POST', '/issues', { title, body, labels: [label] });
        if (r.status !== 201) throw new Error(`HTTP ${r.status}`);
      } catch (e) {
        warn('Opening the issue', e);
      }
    },
    async update(number, body, comment) {
      try {
        await call('PATCH', `/issues/${number}`, { body });
        await call('POST', `/issues/${number}/comments`, { body: comment });
      } catch (e) {
        warn('Updating the issue', e);
      }
    },
    async close(number, comment) {
      try {
        await call('POST', `/issues/${number}/comments`, { body: comment });
        await call('PATCH', `/issues/${number}`, { state: 'closed' });
      } catch (e) {
        warn('Closing the issue', e);
      }
    },
  };
}
