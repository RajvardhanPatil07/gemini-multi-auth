#!/usr/bin/env node
import { CliError, toErrorMessage } from "./errors.js";
import { launchGemini } from "./gemini.js";

launchGemini({ args: process.argv.slice(2) })
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = toErrorMessage(error);
    console.error(error instanceof CliError ? message : `Unexpected error: ${message}`);
    process.exitCode = error instanceof CliError ? error.exitCode : 1;
  });
