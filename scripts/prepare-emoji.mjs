// Use the same filenames as Twemoji across packs, including ZWJ sequences
// and keycaps. Only the missing keys need to travel in the client bundle.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const json = file => JSON.parse(readFileSync(file, "utf8"));
const keys = json(join(root, "src/lib/emoji-assets.json"));
const normalize = key => key.replaceAll("-fe0f", "").replace(/\b0+(?=[a-f0-9])/g, "");
const lookup = new Map(keys.map(key => [normalize(key), key]));

function prepare(name, dependency, directory, extension) {
  const source = join(root, "node_modules", dependency);
  const { version } = json(join(source, "package.json"));
  const pack = `${name}-${version}`;
  const destination = join(root, "public/emoji", pack);
  mkdirSync(destination, { recursive: true });
  const missing = new Set(keys);
  for (const file of readdirSync(join(source, directory))) {
    if (!file.endsWith(extension)) continue;
    const key = lookup.get(normalize(file.slice(0, -extension.length)));
    if (!key) continue;
    copyFileSync(join(source, directory, file), join(destination, key + extension));
    missing.delete(key);
  }
  if (missing.size > keys.length / 4) throw Error(`Incomplete emoji pack: ${pack}`);
  console.log(`${pack}: ${keys.length - missing.size} images, ${missing.size} Twemoji fallbacks`);
  return { pack, extension, missing: [...missing] };
}

const packs = {
  apple: prepare("apple", "emoji-datasource-apple", "img/apple/64", ".png"),
  fluent: prepare("fluent", "@lobehub/fluent-emoji-3d", "assets", ".webp"),
};
mkdirSync(join(root, "src/generated"), { recursive: true });
writeFileSync(join(root, "src/generated/emoji-packs.json"), JSON.stringify(packs));
