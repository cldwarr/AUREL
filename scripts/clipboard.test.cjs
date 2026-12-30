// Run with node --test scripts/clipboard.test.cjs. Use the actual frontend
// actions in two independent modules with a shared, in-memory Windows API.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const ts = require("typescript");

function load(file, imports) {
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const result = {};
  new Function("exports", "require", outputText)(result, (name) => imports[name] || {});
  return result;
}

const paths = load("src/lib/path.ts", {});
const dest = "D:\\out";
const source = "D:\\in\\foo.txt";

function fixture() {
  const state = { clip: null, calls: [], cleared: [], confirmed: true };
  const api = {
    clipboardSet: async (items, cut, virtual) => {
      state.clip = { paths: items, cut, virtual, sequence: 10 };
    },
    clipboardGet: async () => state.clip,
    clipboardClearCut: async (sequence) => state.cleared.push(sequence),
    clipboardPasteVirtual: async (...args) => state.calls.push(["virtual", ...args]),
    archiveCopyOut: (files, folder) => state.calls.push(["zip", files, folder]),
    needsConfirmation: async () => false,
    shellTransfer: async (...args) => {
      state.calls.push(["device", ...args]);
      return state.confirmed;
    },
  };
  state.window = (folder = dest, item = source) => load("src/actions.ts", {
    "./lib/path": paths,
    zustand: { create: () => ({ setState: () => {} }) },
    "./ipc/api": { api },
    "./lib/format": { plural: String },
    "./i18n": { t: String },
    "./state/ui": { ui: () => ({ toast: () => {} }), reportError: (e) => { throw e; } },
    "./state/listing": { refreshPath: () => {} },
    "./state/view": { visibleOf: () => [{ path: item }] },
    "./state/workspace": {
      ws: () => ({ activePane: "left" }), activeTabOf: () => ({ id: "tab" }), currentPath: () => folder,
    },
    "./state/selection": {
      useSelection: { getState: () => ({ get: () => ({ selected: new Set([item]) }) }) },
    },
    "./state/transfers": {
      startArchiveJob: async () => {},
      startTransfer: async (op, files, folder, done) => {
        state.calls.push([op, files, folder]);
        state.done = done;
      },
    },
  });
  return state;
}

test("Ctrl copies, Shift moves, default follows volume boundaries", () => {
  const { dropOp } = fixture().window();
  for (const [folder, ctrlKey, shiftKey, expected] of [
    [dest, false, false, "move"], [dest, true, false, "copy"],
    ["E:\\out", false, false, "copy"], ["E:\\out", false, true, "move"],
  ]) assert.equal(dropOp([source], folder, { ctrlKey, shiftKey }), expected);
});

test("only a completed move requests clearing the original clipboard", async () => {
  const f = fixture();
  const a = f.window("D:\\in"), b = f.window();
  await a.copySelection(true);
  await a.paste();
  assert.equal(f.calls.length, 0);
  const ok = { completed: 1, cancelled: false, errors: [], skipped: 0, created: [] };
  for (const partial of [{ cancelled: true }, { errors: [{}] }, { skipped: 1 }, { completed: 0 }]) {
    await b.paste();
    f.done({ ...ok, ...partial });
    assert.deepEqual(f.cleared, []);
  }
  await b.paste();
  assert.deepEqual(f.cleared, []);
  f.clip = { sequence: 11 };
  f.done(ok);
  assert.deepEqual(f.cleared, [10]);
});

test("ZIP copy crosses windows and is invalidated when text replaces it", async () => {
  const f = fixture();
  const zip = "D:\\test.zip", member = zip + "\\file.txt";
  const a = f.window(zip, member), b = f.window();
  await a.copySelection(false);
  assert.equal(f.clip.virtual, true);
  await b.paste();
  assert.deepEqual(f.calls, [["zip", [member], dest]]);
  f.clip = null;
  await b.paste();
  assert.equal(f.calls.length, 1);
});

test("virtual attachments and device cancellation", async () => {
  const f = fixture(), b = f.window();
  f.clip = { paths: [], cut: false, sequence: 103 };
  await b.paste();
  assert.deepEqual(f.calls.at(-1), ["virtual", dest, 103]);
  f.clip = { paths: ["::shell:phone"], cut: true, sequence: 104 };
  f.confirmed = false;
  await b.paste();
  assert.deepEqual(f.cleared, []);
  assert.deepEqual(f.calls.at(-1), ["device", ["phone"], dest, true]);
  f.confirmed = true;
  await b.paste();
  assert.deepEqual(f.cleared, [104]);
});
