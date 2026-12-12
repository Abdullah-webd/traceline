Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://traceline@localhost:5544/traceline_test",
  OPENAI_API_KEY: "test",
  ENGINE_SECRET: "test-secret-test-secret-test-secret-00",
  FORGE_JIRA_APP_ID: "11111111-1111-4111-8111-111111111111",
  FORGE_BITBUCKET_APP_ID: "22222222-2222-4222-8222-222222222222",
});
