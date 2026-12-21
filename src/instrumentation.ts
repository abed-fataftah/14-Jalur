/** Runs once when the server starts. Checks every app setting before any request is served. */
export async function register() {
  const { serverEnv } = await import("@/lib/env");
  serverEnv();
}
