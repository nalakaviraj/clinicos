import { randomBytes } from "node:crypto";
import mysql from "mysql2/promise";

export async function provisionLocalDatabase(adminUrl, databaseName, serviceUser) {
  if (!/^mysql:\/\//i.test(adminUrl)) throw new Error("Database administrator URL must start with mysql://.");
  if (!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(databaseName)) throw new Error("Database name must start with a letter and contain only letters, numbers, or underscores.");
  if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(serviceUser)) throw new Error("Database account name must start with a letter and contain only letters, numbers, or underscores.");
  const administrator = new URL(adminUrl);
  if (!administrator.hostname || administrator.search || administrator.hash) throw new Error("Enter a local MySQL administrator URL without extra query options.");
  if (!['127.0.0.1', 'localhost'].includes(administrator.hostname)) throw new Error("For branch setup, the database administrator URL must point to this computer (localhost).");

  const connection = await mysql.createConnection({ uri: adminUrl, connectTimeout: 5000, multipleStatements: false });
  const servicePassword = randomBytes(32).toString("base64url");
  let databaseCreated = false;
  let accountCreated = false;
  const quotedDatabase = `\`${databaseName}\``;
  const quotedUser = `\`${serviceUser}\`@'localhost'`;

  async function rollback() {
    const cleanup = await mysql.createConnection({ uri: adminUrl, connectTimeout: 5000, multipleStatements: false });
    let cleanupError;
    try {
      if (accountCreated) await cleanup.query(`DROP USER IF EXISTS ${quotedUser}`).catch((error) => { cleanupError = error; });
      if (databaseCreated) await cleanup.query(`DROP DATABASE IF EXISTS ${quotedDatabase}`).catch((error) => { cleanupError ??= error; });
    } finally {
      await cleanup.end();
    }
    if (cleanupError) throw cleanupError;
  }

  try {
    const [databases] = await connection.execute("SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ? LIMIT 1", [databaseName]);
    const [accounts] = await connection.execute("SELECT User FROM mysql.user WHERE User = ? AND Host = 'localhost' LIMIT 1", [serviceUser]);
    if (databases.length) throw new Error("That database already exists. Choose a new empty database name.");
    if (accounts.length) throw new Error("That local database account already exists. Choose a new account name.");
    await connection.query(`CREATE DATABASE ${quotedDatabase} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    databaseCreated = true;
    await connection.query(`CREATE USER ${quotedUser} IDENTIFIED BY ${connection.escape(servicePassword)}`);
    accountCreated = true;
    await connection.query(`GRANT ALL PRIVILEGES ON ${quotedDatabase}.* TO ${quotedUser}`);

    const appUrl = new URL(`mysql://${administrator.hostname}:${administrator.port || 3306}/${databaseName}`);
    appUrl.username = serviceUser;
    appUrl.password = servicePassword;
    appUrl.searchParams.set("charset", "utf8mb4");
    return { mysqlUrl: appUrl.toString(), rollback };
  } catch (error) {
    if (databaseCreated || accountCreated) {
      try { await rollback(); }
      catch { throw new Error("Database setup stopped and automatic cleanup could not finish. Review this fresh database and local account before retrying."); }
    }
    throw error;
  } finally {
    await connection.end();
  }
}
