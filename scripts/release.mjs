#!/usr/bin/env node
// Usage: npm run release -- 0.2.1
// Sets the version everywhere, commits, tags v0.2.1 and pushes; GitHub Actions then builds,
// signs and publishes the release that installed copies of AUREL update to.
import { execSync } from "node:child_process";
import fs from "node:fs";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("Usage: npm run release -- <major.minor.patch>");
  process.exit(1);
}
const sh = (cmd) => execSync(cmd, { stdio: "pipe", encoding: "utf8" }).trim();
if (sh("git status --porcelain")) {
  console.error("Commit or stash your changes first: the release is built from what is pushed.");
  process.exit(1);
}
if (sh(`git tag -l v${version}`)) {
  console.error(`Tag v${version} already exists.`);
  process.exit(1);
}

const conf = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"));
const previous = conf.version;
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
if (!newer(version, previous)) {
  console.error(`The new version must be higher than ${previous}: installed copies only update to newer versions.`);
  process.exit(1);
}
conf.version = version;
fs.writeFileSync("src-tauri/tauri.conf.json", JSON.stringify(conf, null, 2) + "\n");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
pkg.version = version;
fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");
const cargo = fs.readFileSync("Cargo.toml", "utf8").replace(/^version = "[^"]+"/m, `version = "${version}"`);
fs.writeFileSync("Cargo.toml", cargo);
sh("cargo metadata --format-version 1 --no-deps"); // refreshes Cargo.lock
sh("npm install --package-lock-only --ignore-scripts");

sh("git add -A");
sh(`git commit -m "Release v${version}"`);
sh(`git tag -a v${version} -m "AUREL ${version}"`);
console.log(execSync(`git push origin HEAD v${version}`, { encoding: "utf8", stdio: "inherit" }) ?? "");
console.log(`Pushed v${version}. GitHub Actions is building the release: https://github.com/cldwarr/AUREL/actions`);
