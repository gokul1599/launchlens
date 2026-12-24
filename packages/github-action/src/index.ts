import { runGithubAction } from "./action.js";

const result = await runGithubAction();
process.exitCode = result.exitCode;
