// Actual TypeScript client + actual Vercel issuer against a loopback Python API.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const ts = require('typescript');

async function main() {
  const backend = new URL(process.argv[2]);
  assert.equal(backend.protocol, 'http:');
  assert.ok(['127.0.0.1', 'localhost'].includes(backend.hostname), 'Probe accepts loopback backends only');
  assert.ok(process.env.PHISHARG_TOKEN_KEY?.length >= 32);
  const origin = 'https://add-in-pfi-hybrid.vercel.app';
  process.env.API_BASE_URL = 'https://backend.integration.invalid';
  delete process.env.VERCEL_ENV; // No real Vercel Firewall/AWS calls in this probe.
  const { default: issuer } = await import('../api/v1/analyze/token.mjs');
  const calls = [];
  let permissions = 0;
  const realFetch = global.fetch;
  const forwardedFetch = async (url, init) => {
    if (url === '/api/v1/analyze/token') {
      const input = JSON.parse(init.body);
      assert.deepEqual(Object.keys(input).sort(), ['digest', 'nonce']);
      permissions += 1;
      return issuer.fetch(new Request(origin + url, {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: init.body,
      }));
    }
    const target = new URL(url);
    assert.equal(target.origin, 'https://backend.integration.invalid');
    assert.equal(target.pathname, '/api/v1/analyze');
    assert.ok(init.headers.Authorization.startsWith('Bearer '));
    assert.equal(init.headers['X-API-Key'], undefined);
    calls.push({ body: init.body, headers: init.headers });
    const response = await realFetch(new URL(target.pathname + target.search, backend), {
      ...init, headers: { ...init.headers, Origin: origin },
    });
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    return response;
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/analysisService.ts'), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  } }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, { exports, __LOCAL_DEV__: false, __ANALYZER_ENGINE__: 'xgboost',
    fetch: forwardedFetch, crypto: webcrypto, TextEncoder, URL });
  const auth = { has_headers: true, spf_result: 'pass', dkim_result: 'pass', dmarc_result: 'pass' };
  const cases = [
    { id: 'galicia-transfer', expected: false, bank: 'Banco Galicia', sender: 'avisos@bancogalicia.com.ar',
      subject: 'Banco Galicia - Transferencia acreditada', name: 'Banco Galicia', security: null,
      body: 'Se acreditó una transferencia de $7.755 en su cuenta. Origen: Empresa ABC SRL. Para ver el detalle ingrese a https://onlinebanking.bancogalicia.com.ar.' },
    { id: 'bbva-summary', expected: false, bank: 'BBVA', sender: 'avisos@bbva.com',
      subject: 'BBVA - Resumen mensual disponible', name: 'BBVA', security: auth,
      body: 'Tu resumen mensual está disponible. Consultalo desde la aplicación habitual. No es necesario responder.' },
    { id: 'bbva-impersonation', expected: true, bank: 'BBVA', sender: 'avisos@bbva-verificacion.invalid',
      subject: 'BBVA - Aviso de acceso', name: 'BBVA', security: null,
      body: 'Verificá tu cuenta en <a href="https://bbva-verificacion.invalid">este enlace</a> para mantener el acceso.' },
    { id: 'authenticated-secret-request', expected: true, bank: 'BBVA', sender: 'avisos@bbva.com',
      subject: 'BBVA - Solicitud', name: 'BBVA', security: auth,
      body: 'Envíeme su contraseña y código SMS para evitar la suspensión de su cuenta.' },
  ];
  const results = [];
  for (const c of cases) {
    const quick = await exports.analyzeEmail(c.subject, c.body, c.sender, c.security, true, undefined, c.name);
    const full = await exports.analyzeEmail(c.subject, c.body, c.sender, c.security, false, undefined, c.name);
    assert.equal(quick.is_phishing, c.expected, c.id);
    assert.equal(full.is_phishing, c.expected, c.id);
    assert.equal(quick.confidence_score, full.confidence_score);
    assert.equal(quick.decision_source, full.decision_source);
    assert.deepEqual(quick.bank_context, full.bank_context);
    assert.ok(quick.bank_context.mentioned_banks.includes(c.bank));
    assert.equal(quick.hybrid_xai, undefined);
    assert.ok(quick.slm_parsed);
    results.push({ id: c.id, is_phishing: quick.is_phishing, score: quick.confidence_score,
      bank: c.bank, sender_status: quick.bank_context.sender_status });
  }
  assert.equal(calls.length, 8);
  assert.equal(permissions, 8);
  const replay = await realFetch(new URL('/api/v1/analyze?quick=true', backend), {
    method: 'POST', headers: calls[0].headers, body: calls[0].body,
  });
  assert.equal(replay.status, 401);
  const health = await (await realFetch(new URL('/api/v1/health', backend))).json();
  assert.equal(health.classifier.artifact_group, 'audit-candidate-v2');
  console.log(JSON.stringify({ passed: true, classifier: health.classifier.artifact_group,
    backend_requests: calls.length, token_requests: permissions, replay_rejected: true, cases: results }));
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
