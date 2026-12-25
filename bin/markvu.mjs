#!/usr/bin/env node
import { runCli } from "../src/preview.mjs";

runCli(process.argv.slice(2)).catch((err) => {
  if (process.send) process.send({ error: err.message });
  else console.error("markvu:", err.message);
  process.exitCode = 1;
});
