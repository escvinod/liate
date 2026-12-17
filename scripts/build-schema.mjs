#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateAumJsonSchema } from "../sdk/liate-ts/src/core/schema.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const outPath = path.join(root, "liate.schema.json");

const schema = generateAumJsonSchema();
const outJson = JSON.stringify(schema, null, 2) + "\n";
fs.writeFileSync(outPath, outJson, "utf8");
fs.writeFileSync(path.join(root, "sdk", "liate-ts", "liate.schema.json"), outJson, "utf8");
console.log(`[build:schema] Generated ${path.relative(root, outPath)}`);
