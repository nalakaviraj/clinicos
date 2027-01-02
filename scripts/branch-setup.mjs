import { randomBytes, randomUUID } from "node:crypto";
import { access, chmod, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import mysql from "mysql2/promise";

const configPath = ".env.branch.local";

function ask(prompt, defaultValue = "") {
  const interface_ = readline.createInterface({ input: stdin, output: stdout });
  return interface_.question(defaultValue ? `${prompt} [${defaultValue}]: ` : `${prompt}: `)
    .then((answer) => { interface_.close(); return answer.trim() || defaultValue; })
    .catch((error) => { interface_.close(); throw error; });
}

function askSecret(prompt) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") return Promise.reject(new Error("Run branch setup in an interactive terminal so passwords can be entered without echo."));
  stdout.write(`${prompt}: `);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdout.write("\n");
    };
    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === "\u0003") {
          cleanup();
          reject(new Error("Setup cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          cleanup();
          resolve(value);
          return;
        }
        if (character === "\u007f" || character === "\b") {
          if (value.length) {
            value = Array.from(value).slice(0, -1).join("");
            stdout.write("\b \b");
          }
          continue;
        }
        if (character >= " " && character !== "\u007f") {
          value += character;
          stdout.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

function envLine(name, value) {
  if (/[\r\n]/.test(value)) throw new Error(`${name} cannot contain a line break.`);
  return `${name}=${JSON.stringify(value)}`;
}

async function run(script) {
  const env = { ...process.env };
  for (const key of ["CLINICOS_BRANCH_ID", "CLINICOS_BRANCH_NAME", "CLINICOS_TIMEZONE", "CLINICOS_MYSQL_URL", "CLINICOS_ADMIN_EMAIL", "CLINICOS_ADMIN_NAME", "CLINICOS_ADMIN_PASSWORD"]) delete env[key];
  const child = spawn(process.execPath, ["--env-file-if-exists=.env.branch.local", script], { stdio: "inherit", env });
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (status) => resolve(status ?? 1));
  });
  if (code !== 0) throw new Error(`${script} did not pass. Review the messages above; setup values were kept in ${configPath}.`);
}

async function provisionLocalDatabase(adminUrl, databaseName, serviceUser) {
  if (!/^mysql:\/\//i.test(adminUrl)) throw new Error("Database administrator URL must start with mysql://.");
  if (!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(databaseName)) throw new Error("Database name must start with a letter and contain only letters, numbers, or underscores.");
  if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(serviceUser)) throw new Error("Database account name must start with a letter and contain only letters, numbers, or underscores.");
  const administrator = new URL(adminUrl);
  if (!administrator.hostname || administrator.search || administrator.hash) throw new Error("Enter a local MySQL administrator URL without extra query options.");
  if (!['127.0.0.1', 'localhost'].includes(administrator.hostname)) throw new Error("For branch setup, the database administrator URL must point to this computer (localhost).");

  const connection = await mysql.createConnection({ uri: adminUrl, connectTimeout: 5000, multipleStatements: false });
  const servicePassword = randomBytes(32).toString("base64url");
  try {
    const [databases] = await connection.execute("SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ? LIMIT 1", [databaseName]);
    const [accounts] = await connection.execute("SELECT User FROM mysql.user WHERE User = ? AND Host = 'localhost' LIMIT 1", [serviceUser]);
    if (databases.length) throw new Error("That database already exists. Choose a new empty database name.");
    if (accounts.length) throw new Error("That local database account already exists. Choose a new account name.");
    const quotedDatabase = `\`${databaseName}\``;
    const quotedUser = `\`${serviceUser}\`@'localhost'`;
    await connection.query(`CREATE DATABASE ${quotedDatabase} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await connection.query(`CREATE USER ${quotedUser} IDENTIFIED BY ${connection.escape(servicePassword)}`);
    await connection.query(`GRANT ALL PRIVILEGES ON ${quotedDatabase}.* TO ${quotedUser}`);

    const appUrl = new URL(`mysql://${administrator.hostname}:${administrator.port || 3306}/${databaseName}`);
    appUrl.username = serviceUser;
    appUrl.password = servicePassword;
    appUrl.searchParams.set("charset", "utf8mb4");
    return appUrl.toString();
  } finally {
    await connection.end();
  }
}

try {
  let exists = false;
  try { await access(configPath); exists = true; } catch {}
  if (exists) throw new Error(`${configPath} already exists. It was not overwritten; run npm run branch:doctor to inspect it.`);

  console.log("ClinicOS branch setup. Connect to a local MySQL/MariaDB service that is already installed and running.");
  const branchName = await ask("Branch name", "Clinic branch");
  const branchId = await ask("Branch ID", randomUUID());
  const timezone = await ask("Branch time zone", "Asia/Colombo");
  const databaseAdminUrl = await askSecret("Local MySQL administrator URL (credentials hidden)");
  const databaseName = await ask("New ClinicOS database name", "clinicos_branch");
  const databaseUser = await ask("Local ClinicOS database account", "clinicos_app");
  const email = await ask("Initial administrator email");
  const adminName = await ask("Initial administrator name", "Branch Administrator");
  const password = await askSecret("Initial administrator password (12–200 characters)");

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(branchId)) throw new Error("Branch ID must be a valid UUID.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid administrator email address.");
  if (password.length < 12 || password.length > 200) throw new Error("Administrator password must be 12–200 characters.");
  if (!branchName || branchName.length > 160 || !adminName || adminName.length > 160) throw new Error("Branch and administrator names are required and must be 160 characters or fewer.");
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { throw new Error("Enter a valid IANA time zone, such as Asia/Colombo."); }

  const mysqlUrl = await provisionLocalDatabase(databaseAdminUrl, databaseName, databaseUser);

  const contents = [
    "# Local ClinicOS branch configuration. Keep this file private.",
    envLine("CLINICOS_BRANCH_ID", branchId),
    envLine("CLINICOS_BRANCH_NAME", branchName),
    envLine("CLINICOS_TIMEZONE", timezone),
    envLine("CLINICOS_MYSQL_URL", mysqlUrl),
    envLine("CLINICOS_ADMIN_EMAIL", email.toLowerCase()),
    envLine("CLINICOS_ADMIN_NAME", adminName),
    envLine("CLINICOS_ADMIN_PASSWORD", password),
    "CLINICOS_SERVER_HOST=0.0.0.0",
    "CLINICOS_SERVE_WEB=true",
    "",
  ].join("\n");
  await writeFile(configPath, contents, { flag: "wx", mode: 0o600 });
  if (process.platform !== "win32") await chmod(configPath, 0o600);
  console.log(`\nCreated protected local configuration at ${configPath}. Password values were masked while entering them.`);

  await run("scripts/branch-migrate.mjs");
  await run("scripts/branch-doctor.mjs");
  console.log("\nBranch setup is ready. Start the development LAN preview with npm run branch:lan.");
  console.log("After the first server start creates the administrator, remove CLINICOS_ADMIN_EMAIL, CLINICOS_ADMIN_NAME, and CLINICOS_ADMIN_PASSWORD from the configuration file.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Branch setup failed.");
  process.exitCode = 1;
}
