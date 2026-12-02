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

function createPane(item, analyzeEmail) {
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
    window: { setTimeout, clearTimeout },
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
      const button = descendants(render()).find((node) => node.type === 'button' && node.props.children === label);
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
  const [subject, body, from, features] = requests[0];
  assert.equal(subject, 'Asunto activo');
  assert.equal(body, '<p>Mensaje activo</p>');
  assert.equal(from, 'activo@example.test');
  assert.equal(features.reply_to, 'activo@reply.invalid');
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
