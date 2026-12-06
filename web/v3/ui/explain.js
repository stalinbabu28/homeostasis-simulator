let accessToken = null;
let config;
const encode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const nonce = () => encode(crypto.getRandomValues(new Uint8Array(32)));

async function signIn(popup, cfg) {
  const verifier = nonce(), state = nonce();
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const redirect = new URL('/signin.html', location.origin).href;
  const login = new URL('/oauth2/authorize', cfg.auth);
  login.search = new URLSearchParams({client_id: cfg.client, response_type: 'code', scope: 'openid',
    redirect_uri: redirect, state, code_challenge: challenge, code_challenge_method: 'S256'});
  const code = await new Promise((resolve, reject) => {
    const deadline = Date.now() + 300000;
    function finish(fn, value) {
      clearInterval(timer);
      window.removeEventListener('message', receive);
      fn(value);
    }
    function receive(event) {
      if (event.origin !== location.origin || event.source !== popup || event.data?.type !== 'simulator-login') return;
      const args = new URLSearchParams(event.data.query);
      if (args.get('state') === state && args.get('code')) finish(resolve, args.get('code'));
      else finish(reject, new Error('Sign-in failed. Please retry.'));
    }
    const timer = setInterval(() => {
      if (popup.closed || Date.now() > deadline) finish(reject, new Error('Sign-in ended. Please retry.'));
    }, 500);
    window.addEventListener('message', receive);
    popup.location.href = login.href;
  });
  const response = await fetch(new URL('/oauth2/token', cfg.auth), {method: 'POST',
    body: new URLSearchParams({grant_type: 'authorization_code', client_id: cfg.client,
      code, code_verifier: verifier, redirect_uri: redirect})});
  if (!response.ok) throw new Error('Sign-in expired. Please retry.');
  accessToken = (await response.json()).access_token;
}

export function summarize(run) {
  const {scenario, config: c, metrics: m} = run;
  const ids = ['S1', 'S2', 'S3', 'S4', 'S5'];
  return {scenario: scenario ?? c.scenario, controller: c.controller, allocator: c.allocator ?? 'none', seed: c.seed,
    metrics: {peakTemperature: m.peakTemperature, minGO2: m.minGO2, finalWaterDeficit: m.finalWaterDeficit},
    seconds: Object.fromEntries(ids.map(id => [id, m.violationSeconds?.[id]])),
    satisfied: Object.fromEntries(ids.map(id => [id, m.stl?.[id]?.satisfied]))};
}

export async function explain(run, signal) {
  const popup = accessToken ? null : window.open('about:blank', '_blank', 'popup,width=520,height=660');
  try {
    if (!config) {
      const r = await fetch('/aws-config.json');
      if (!r.ok) throw new Error('Run explanations are available on the AWS deployment.');
      config = await r.json();
    }
    if (!accessToken) {
      if (!popup) throw new Error('Allow the sign-in popup and retry.');
      await signIn(popup, config);
    }
  } finally { popup?.close(); }
  signal.throwIfAborted();
  const response = await fetch(config.api, {method: 'POST', signal,
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken},
    body: JSON.stringify(summarize(run))});
  if (response.status === 401) accessToken = null;
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    throw new Error(info.error ?? (response.status === 401 ? 'Sign in again to retry.' : 'Explanation unavailable. Please retry.'));
  }
  return (await response.json()).explanation;
}
