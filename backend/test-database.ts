/**
 * Automatic tests make thousands of made-up accounts, so on a developer's PC they never use the app's own database
 * (`ledgerlens`): they get `ledgerlens_ci` beside it. CI starts with an empty database and keeps the name it was given.
 */
export function pointToTestDatabase(env: NodeJS.ProcessEnv = process.env) {
  if (env.CI) return;
  for (const k of ['DATABASE_URL', 'DATABASE_ADMIN_URL']) if (env[k]) env[k] = env[k]!.replace(/\/ledgerlens(?=$|\?)/, '/ledgerlens_ci');
}
