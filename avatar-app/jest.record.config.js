// The integration tests (jest.integration.config.js), each answer a test saves recorded as the
// contract tests' fixture: `pnpm test:integration:record`, when the Host API changed.
const integration = require("./jest.integration.config.js");

module.exports = {
  ...integration,
  projects: integration.projects.map((project) => ({ ...project, setupFiles: [...(project.setupFiles ?? []), "<rootDir>/tests/integration/support/record.ts"] })),
};
