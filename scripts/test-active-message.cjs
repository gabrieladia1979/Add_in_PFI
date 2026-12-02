const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function loadModule(file, globals, imports = {}) {
  const filename = path.join(__dirname, '../src', file);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    require: (name) => {
      assert.ok(Object.hasOwn(imports, name), `Missing test import: ${name}`);
      return imports[name];
    },
    ...globals,
  }, { filename });
  return exports;
}

function createPane(item, analyzeEmail, windowOverrides = {}) {
  const hooks = [];
  const effects = [];
  let hookIndex = 0;
  const react = {
    useState(initial) {
      const index = hookIndex++;
      if (!(index in hooks)) hooks[index] = initial;
      return [hooks[index], (value) => {
        hooks[index] = typeof value === 'function' ? value(hooks[index]) : value;
      }];
    },
    useRef(initial) {
      const index = hookIndex++;
      return hooks[index] ??= { current: initial };
    },
    useEffect(effect, deps) {
      const index = hookIndex++;
      const last = hooks[index];
      if (last && last.deps.every((dep, index) => Object.is(dep, deps[index]))) return;
      effects.push(() => {
        last?.cleanup?.();
        hooks[index] = { deps, cleanup: effect() };
      });
    },
  };
  const jsx = (type, props) => ({ type, props });
  const Office = {
    HostType: { Outlook: 'Outlook' },
    EventType: { ItemChanged: 'ItemChanged' },
    CoercionType: { Html: 'html', Text: 'text' },
    AsyncResultStatus: { Succeeded: 'succeeded' },
    onReady: (callback) => callback({ host: 'Outlook' }),
    context: {
      requirements: { isSetSupported: () => true },
      mailbox: { item, addHandlerAsync() {}, removeHandlerAsync() {} },
    },
  };
  const globals = {
    Office, AbortController,
    document: { getElementById: () => null },
    window: { setTimeout, clearTimeout, requestAnimationFrame: (callback) => callback(), ...windowOverrides },
  };
  const { default: TaskPane } = loadModule('taskpane/taskpane.tsx', globals, {
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    react,
    'react-dom/client': {},
    '../services/mailService': loadModule('services/mailService.ts', globals),
    '../services/securityService': loadModule('services/securityService.ts', globals),
    '../services/analysisService': { analyzeEmail },
    '../services/analysisResult': loadModule('services/analysisResult.ts', globals),
    './RiskRing': { RiskRing: 'risk-ring' },
    './taskpane.css': {},
  });

  function render() {
    hookIndex = 0;
    const tree = TaskPane();
    for (const effect of effects.splice(0)) effect();
    return tree;
  }

  return {
    render,
    select: (activeItem) => { Office.context.mailbox.item = activeItem; },
    click(label) {
      const button = descendants(render()).find((node) => (
        node.type === 'button' && [node.props.children].flat().includes(label)
      ));
      assert.ok(button, `Missing button: ${label}`);
      assert.ok(!button.props.disabled, `Disabled button: ${label}`);
      return button.props.onClick();
    },
  };
}

function descendants(node) {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (!node || typeof node !== 'object') return [];
  return [node, ...descendants(node.props.children)];
}

function displayedText(tree, value) {
  return descendants(tree).some((node) => node.props.children === value);
}

function message(id, bodyReady = Promise.resolve()) {
  return {
    itemId: id, subject: `Asunto ${id}`, from: { emailAddress: `${id}@example.test` },
    body: {
      getAsync: (mode, callback) => bodyReady.then(() => callback({
        status: 'succeeded', value: mode === 'html' ? `<p>Mensaje ${id}</p>` : `Mensaje ${id}`,
      })),
    },
    getAllInternetHeadersAsync: (callback) => callback({
      status: 'succeeded', value: `Reply-To: ${id}@reply.invalid`,
    }),
  };
}

const validResult = { is_phishing: false, confidence_score: 0.03 };
const quickResult = { is_phishing: true, confidence_score: 0.95, raw_label: 'Explicación inicial' };
const fullResult = { ...quickResult, raw_label: 'Explicación ampliada' };

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function linkPane(pane) {
  pane.render();
  pane.click('Vincular Outlook');
  pane.render();
  await nextTurn();
}

test('Analyze rereads the current message and its headers without ItemChanged', async () => {
  const requests = [];
  const pane = createPane(message('anterior'), async (...args) => {
    requests.push(args);
    return validResult;
  });
  await linkPane(pane);
  const preview = pane.render();
  assert.ok(displayedText(preview, 'Asunto anterior'));
  assert.ok(!displayedText(preview, 'Indicadores de seguridad'));
  pane.select(message('activo'));

  await pane.click('Analizar amenaza con IA');

  assert.equal(requests.length, 1);
  const [subject, body, from, features, , options] = requests[0];
  assert.equal(subject, 'Asunto activo');
  assert.equal(body, '<p>Mensaje activo</p>');
  assert.equal(from, 'activo@example.test');
  assert.equal(features.reply_to, 'activo@reply.invalid');
  assert.equal(options.quick, true);
  const result = pane.render();
  assert.ok(displayedText(result, 'Asunto activo'));
  assert.ok(displayedText(result, 'Indicadores de seguridad'));
  assert.ok(displayedText(result, 'Reply-To difiere del remitente'));
});

test('Analyze discards a stale read before sending its contents', async () => {
  let finishRead;
  const bodyReady = new Promise((resolve) => { finishRead = resolve; });
  let sent = false;
  const pane = createPane(message('anterior', bodyReady), async () => {
    sent = true;
    return validResult;
  });
  await linkPane(pane);
  const pendingAnalysis = pane.click('Analizar amenaza con IA');
  pane.select(message('activo'));
  finishRead();
  await pendingAnalysis;

  assert.equal(sent, false);
  assert.ok(displayedText(pane.render(), 'El correo abierto cambió. Volvé a pulsar Analizar.'));
});

test('Analyze discards a response after a silent selection change during the request', async () => {
  let started = false;
  let finishAnalysis;
  const response = new Promise((resolve) => { finishAnalysis = resolve; });
  const pane = createPane(message('anterior'), () => {
    started = true;
    return response;
  });
  await linkPane(pane);
  const pendingAnalysis = pane.click('Analizar amenaza con IA');
  await nextTurn();
  assert.equal(started, true);
  pane.select(message('activo'));
  finishAnalysis(validResult);
  await pendingAnalysis;

  const tree = pane.render();
  assert.ok(!displayedText(tree, 'Correo legítimo'));
  assert.ok(displayedText(tree, 'El correo abierto cambió. Volvé a pulsar Analizar.'));
});

test('Cancel releases an in-progress mailbox read', { timeout: 2_000 }, async () => {
  let finishRead;
  const bodyReady = new Promise((resolve) => { finishRead = resolve; });
  const pane = createPane(message('activo', bodyReady), () => assert.fail('Sent after cancel'));
  await linkPane(pane);
  const pendingAnalysis = pane.click('Analizar amenaza con IA');
  pane.click('Cancelar análisis');
  await pendingAnalysis;
  assert.ok(displayedText(pane.render(), 'Análisis cancelado. Podés volver a intentarlo.'));
  finishRead();
});

test('After no message is open, a newly selected message can be analyzed without an event', async () => {
  let analyzedSubject;
  const pane = createPane(null, async (subject) => {
    analyzedSubject = subject;
    return validResult;
  });
  await linkPane(pane);
  await pane.click('Analizar amenaza con IA');
  assert.ok(displayedText(pane.render(), 'No hay mensaje abierto.'));
  assert.equal(analyzedSubject, undefined);

  pane.select(message('activo'));
  await pane.click('Analizar amenaza con IA');
  assert.equal(analyzedSubject, 'Asunto activo');
});

test('a phishing verdict renders while enrichment is pending, then displays the refined explanation', async () => {
  const enrichment = deferred();
  const requests = [];
  const pane = createPane(message('activo'), (...args) => {
    requests.push(args);
    return args[5].quick ? Promise.resolve(quickResult) : enrichment.promise;
  });
  await linkPane(pane);
  const pending = pane.click('Analizar amenaza con IA');
  await nextTurn();

  assert.deepEqual(requests.map((args) => args[5].quick), [true, false]);
  assert.deepEqual(requests[0].slice(0, 5), requests[1].slice(0, 5));
  const initial = pane.render();
  assert.ok(displayedText(initial, 'Phishing detectado'));
  assert.ok(descendants(initial).some((node) => node.type === 'risk-ring' && node.props.score === 95));
  assert.ok(displayedText(initial, 'Explicación inicial'));
  assert.ok(displayedText(initial, 'Ampliando explicación…'));
  assert.ok(!displayedText(initial, 'Analizando...'));

  enrichment.resolve(fullResult);
  await pending;
  const refined = pane.render();
  assert.ok(displayedText(refined, 'Explicación ampliada'));
  assert.ok(!displayedText(refined, 'Ampliando explicación…'));
});

test('a failed enrichment keeps the initial verdict and clears its pending status', async () => {
  const pane = createPane(message('activo'), async (...args) => {
    if (args[5].quick) return quickResult;
    throw new Error('upstream unavailable');
  });
  await linkPane(pane);
  await pane.click('Analizar amenaza con IA');

  const tree = pane.render();
  assert.ok(displayedText(tree, 'Phishing detectado'));
  assert.ok(displayedText(tree, 'Explicación inicial'));
  assert.ok(!displayedText(tree, 'Ampliando explicación…'));
  assert.ok(!displayedText(tree, 'No se pudo analizar el correo.'));
});

test('enrichment has its own timeout and expiring it keeps the initial verdict', async () => {
  const initial = deferred();
  let timerId = 0;
  let signal;
  const timers = new Map();
  const pane = createPane(message('activo'), async (...args) => {
    if (args[5].quick) return initial.promise;
    signal = args[4];
    return new Promise(() => {});
  }, {
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  await linkPane(pane);
  const pending = pane.click('Analizar amenaza con IA');
  await nextTurn();
  assert.equal(timers.size, 1);
  const [initialTimer] = timers.keys();
  initial.resolve(quickResult);
  await nextTurn();

  assert.equal(signal.aborted, false);
  assert.equal(timers.size, 1);
  const [enrichmentTimer] = timers.keys();
  assert.notEqual(enrichmentTimer, initialTimer);
  timers.get(enrichmentTimer)();
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(timers.size, 0);
  assert.ok(displayedText(pane.render(), 'Explicación inicial'));
  assert.ok(!displayedText(pane.render(), 'Ampliando explicación…'));
});

test('a silent message change discards enrichment for the previous item', async () => {
  const enrichment = deferred();
  const pane = createPane(message('anterior'), (...args) => (
    args[5].quick ? Promise.resolve(quickResult) : enrichment.promise
  ));
  await linkPane(pane);
  const pending = pane.click('Analizar amenaza con IA');
  await nextTurn();

  pane.select(message('activo'));
  enrichment.resolve(fullResult);
  await pending;

  const tree = pane.render();
  assert.ok(displayedText(tree, 'Explicación inicial'));
  assert.ok(!displayedText(tree, 'Explicación ampliada'));
  assert.ok(!displayedText(tree, 'El correo abierto cambió. Volvé a pulsar Analizar.'));
});

test('going back aborts enrichment and lets another message be analyzed', async () => {
  const enrichment = deferred();
  let fullSignal;
  const pane = createPane(message('anterior'), async (subject, _body, _from, _features, signal, { quick }) => {
    if (subject === 'Asunto activo') return validResult;
    if (quick) return quickResult;
    fullSignal = signal;
    return enrichment.promise;
  });
  await linkPane(pane);
  const first = pane.click('Analizar amenaza con IA');
  await nextTurn();
  assert.equal(fullSignal.aborted, false);

  pane.click('Volver al correo');
  assert.equal(fullSignal.aborted, true);
  pane.select(message('activo'));
  await pane.click('Analizar amenaza con IA');
  enrichment.resolve(fullResult);
  await first;

  const tree = pane.render();
  assert.ok(displayedText(tree, 'Asunto activo'));
  assert.ok(displayedText(tree, 'Correo legítimo'));
  assert.ok(!displayedText(tree, 'Explicación ampliada'));
});
