const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function load(file, imports, globals = {}) {
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const result = {};
  new Function("exports", "require", ...Object.keys(globals), outputText)(
    result, name => imports[name] || {}, ...Object.values(globals));
  return result;
}

function press(key, code, modifiers = {}) {
  let dispatch;
  const calls = [];
  const actions = { ctx: () => ({ tab: {}, pane: "left" }) };
  for (const name of ["openInNewWindow", "newFolder", "newTextFile", "copySelection", "paste", "toggleHidden"])
    actions[name] = () => calls.push(name);
  load("src/keyboard.ts", {
    "./actions": actions,
    "./state/ui": { ui: () => ({ set: patch => calls.push(Object.keys(patch)[0]) }) },
    "./state/settings": { useSettings: { getState: () => ({ quickOpenKey: "Ctrl+KeyK" }) } },
    "./lib/keys": load("src/lib/keys.ts", { "../i18n": { t: String } }),
  }, {
    window: { addEventListener(name, fn) { if (name === "keydown") dispatch = fn; } },
    document: { querySelector: () => null }, Element: class {},
  }).installKeyboard();
  dispatch({ key, code, ...modifiers, preventDefault: () => calls.push("handled"), stopPropagation() {} });
  return calls;
}

test("Ctrl+Alt+N creates text without opening a new window", () => {
  for (const [mods, action] of [[{}, "openInNewWindow"], [{ shiftKey: true }, "newFolder"], [{ altKey: true }, "newTextFile"]])
    assert.deepEqual(press("n", "KeyN", { ctrlKey: true, ...mods }), ["handled", action]);
});

test("Alt+F4 is left to Windows, F4 edits the address", () => {
  assert.deepEqual(press("F4", "F4"), ["handled", "focusAddress"]);
  assert.deepEqual(press("F4", "F4", { altKey: true }), []);
});

for (const [key, code, action, mods] of [
  ["с", "KeyC", "copySelection"], ["м", "KeyV", "paste"], ["д", "KeyL", "focusAddress"],
  ["б", "Comma", "settingsOpen"], [">", "Period", "toggleHidden", { shiftKey: true }],
]) test("Ctrl shortcut by position " + code, () => {
  assert.deepEqual(press(key, code, { ctrlKey: true, ...mods }), ["handled", action]);
});

function targetAt(dropPath, content = false) {
  const pane = { dataset: { pane: "right" }, querySelector: () => ({}) };
  const nodes = {
    "[data-pane]": pane,
    "[data-drop-path]": dropPath == null ? null : { dataset: { dropPath } },
    ".pane-content": content ? {} : null,
  };
  const drag = load("src/nativeDrag.ts", {
    "./lib/path": load("src/lib/path.ts", {}),
    "./state/workspace": { activeTabOf: id => id, currentPath: () => "D:\\active" },
  }, {
    document: { elementFromPoint: () => ({ closest: selector => nodes[selector] }) },
  });
  return drag.dropTargetAt(0, 0, ["D:\\source"])?.path;
}

test("a rejected target must never redirect files to the active folder", () => {
  assert.equal(targetAt("D:\\other"), "D:\\other");
  assert.equal(targetAt(null, true), "D:\\active");
  assert.equal(targetAt("D:\\read-only.zip"), undefined);
  assert.equal(targetAt("D:\\source", true), undefined);
});

test("a virtual tab or toolbar without a destination rejects a drop", () => {
  assert.equal(targetAt(null), undefined);
});
