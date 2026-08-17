const expected = Object.freeze({ node: "24.18.1", npm: "11.12.0" });

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

const nodeVersion = process.versions.node;
if (nodeVersion !== expected.node) {
  fail(`Expected Node ${expected.node}, received ${nodeVersion}`);
}

const npmVersion =
  process.env.npm_config_user_agent?.match(/npm\/([^ ]+)/)?.[1];
if (!npmVersion) {
  fail("Unable to determine npm version from npm_config_user_agent");
} else if (npmVersion !== expected.npm) {
  fail(`Expected npm ${expected.npm}, received ${npmVersion}`);
}
