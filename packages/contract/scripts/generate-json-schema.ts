// Writes json-schema/<Name>.json for every schema in src/index.ts.
// A test fails if the committed files are out of date.
import { writeFileSync } from "node:fs";
import { jsonSchemas } from "./json-schema.ts";

const dir = new URL("../json-schema/", import.meta.url);
for (const [file, content] of Object.entries(jsonSchemas())) {
	writeFileSync(new URL(file, dir), content);
	console.log(`wrote json-schema/${file}`);
}
