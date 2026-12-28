import { parse } from "dotenv";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { connectionProblem } from "../config";
import { errorCode, errorMessage } from "../errors";
import { environmentFile } from "../installed";

/**
 * Why a scheduled run could not reach the model. The system starts it, so what
 * is only set in the user's terminal is not there.
 */
export function savedSettingsProblem(): string | undefined {
  const file = resolve(environmentFile());
  const problem = connectionProblem(readSettings(file));
  return (
    problem &&
    `Scheduled tasks only get the settings in ${file}, and they are not complete: ${errorMessage(problem)}`
  );
}

function readSettings(file: string): Record<string, string> {
  try {
    return parse(readFileSync(file));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return {};
    throw error;
  }
}
