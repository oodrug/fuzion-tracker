// Выпуск версии: npm run release -- 0.2.0 [--no-push]
// Обновляет manifest.json и package.json, проверяет тесты и сборку,
// делает коммит и тег vX.Y.Z. Отправка в GitHub запускает сборку релиза в Actions.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const noPush = args.includes("--no-push");
const version = args.find((a) => !a.startsWith("--"));

const sh = (cmd, opts = {}) => execSync(cmd, { stdio: "inherit", ...opts });
const out = (cmd) => execSync(cmd, { encoding: "utf8" }).trim();
const fail = (msg) => { console.error(`✖ ${msg}`); process.exit(1); };

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) fail("Укажите версию вида 0.2.0");

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
if (manifest.version !== pkg.version) fail(`manifest.json (${manifest.version}) и package.json (${pkg.version}) расходятся`);

const cmp = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
if (cmp(version, manifest.version) <= 0) fail(`Новая версия ${version} должна быть больше ${manifest.version}`);

if (out("git status --porcelain")) fail("Есть незакоммиченные изменения. Сначала закоммитьте их.");
const tag = `v${version}`;
if (out(`git tag -l ${tag}`)) fail(`Тег ${tag} уже существует`);

sh("npm test");
sh("npm run build");

// Версия пишется только после успешных тестов и сборки
manifest.version = version;
pkg.version = version;
writeFileSync("manifest.json", JSON.stringify(manifest, null, 2) + "\n");
writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");

try {
  sh("git add manifest.json package.json");
  sh(`git commit -m "Релиз ${tag}"`);
  sh(`git tag -a ${tag} -m "Релиз ${tag}"`);
} catch (e) {
  // Откат версии, если коммит или тег не создались
  execSync("git checkout HEAD -- manifest.json package.json", { stdio: "inherit" });
  fail(`Коммит или тег не создан (${e.message.split("\n")[0]}). Файлы версии возвращены.`);
}

const hasRemote = out("git remote").split("\n").includes("origin");
if (noPush || !hasRemote) {
  console.log(`✔ Версия ${version} готова локально (тег ${tag}).${hasRemote ? "" : " Remote origin не настроен."}`);
  console.log("  Отправка: git push origin HEAD && git push origin " + tag);
} else {
  sh("git push origin HEAD");
  sh(`git push origin ${tag}`);
  console.log(`✔ ${tag} отправлен. GitHub Actions соберёт релиз.`);
}
