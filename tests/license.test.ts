// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Every tracked source, test, script, workflow and page file carries the
// Apache-2.0 header from CONTRIBUTING.md, and the repository has its LICENSE
// and NOTICE files (conditions of the open-source IP approval).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HEADED = /\.(ts|js|mjs|cjs|css|html|sh|ya?ml)$/;

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);

test("every source file carries the Apache-2.0 header", async () => {
  const files = tracked.filter((f) => HEADED.test(f));
  assert.ok(files.length > 20, "found the sources");
  const missing: string[] = [];
  for (const file of files) {
    const head = (await readFile(`${ROOT}${file}`, "utf8")).split("\n").slice(0, 6).join("\n");
    if (!head.includes("Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.") || !head.includes("SPDX-License-Identifier: Apache-2.0")) {
      missing.push(file);
    }
  }
  assert.deepEqual(missing, [], "files without the header");
});

test("the repository has its LICENSE and NOTICE files", async () => {
  assert.match(await readFile(`${ROOT}LICENSE`, "utf8"), /Apache License\s+Version 2\.0, January 2004/);
  assert.match(await readFile(`${ROOT}NOTICE`, "utf8"), /^Dogwood Playground\nCopyright Amazon\.com, Inc\. or its affiliates\. All Rights Reserved\./);
});
