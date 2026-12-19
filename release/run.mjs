import semanticRelease, {
  getLogger,
  resolveConfig,
  resolveEnvCi,
} from "@semantic-release/core";
import { verifyConditions } from "./npm.mjs";

const { env, stdout, stderr } = process;
const cwd = process.cwd();
verifyConditions({}, { env });
const context = {
  cwd,
  env,
  stdout,
  stderr,
  envCi: resolveEnvCi({ cwd, env }),
  logger: getLogger({ stdout, stderr }),
};
const { options, plugins } = await resolveConfig(
  context,
  {},
  { buildPlugins: true },
);
await semanticRelease({ context: { ...context, options }, plugins });
