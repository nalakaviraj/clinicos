import { randomUUID } from "node:crypto";
import { access, chmod, unlink, writeFile } from "node:fs/promises";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { checkBranchSetup } from "./branch-doctor.mjs";
import { migrateBranchDatabase } from "./branch-migrate.mjs";
import { provisionLocalDatabase } from "./provision-branch-database.mjs";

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

  const provisioned = await provisionLocalDatabase(databaseAdminUrl, databaseName, databaseUser);
  let configWritten = false;

  try {
    const contents = [
      "# Local ClinicOS branch configuration. Keep this file private.",
      envLine("CLINICOS_BRANCH_ID", branchId),
      envLine("CLINICOS_BRANCH_NAME", branchName),
      envLine("CLINICOS_TIMEZONE", timezone),
      envLine("CLINICOS_MYSQL_URL", provisioned.mysqlUrl),
      envLine("CLINICOS_ADMIN_EMAIL", email.toLowerCase()),
      envLine("CLINICOS_ADMIN_NAME", adminName),
      envLine("CLINICOS_ADMIN_PASSWORD", password),
      "CLINICOS_SERVER_HOST=0.0.0.0",
      "CLINICOS_SERVE_WEB=true",
      "",
    ].join("\n");
    await writeFile(configPath, contents, { flag: "wx", mode: 0o600 });
    configWritten = true;
    if (process.platform !== "win32") await chmod(configPath, 0o600);
    console.log(`\nCreated protected local configuration at ${configPath}. Password values were masked while entering them.`);

    await migrateBranchDatabase(provisioned.mysqlUrl, (message) => console.log(message));
    const preflight = await checkBranchSetup({
      branchId,
      mysqlUrl: provisioned.mysqlUrl,
      adminEmail: email,
      adminPassword: password,
      remoteUrl: process.env.CLINICOS_REMOTE_SYNC_URL,
      remoteToken: process.env.CLINICOS_REMOTE_SYNC_TOKEN,
    }, (message) => console.log(message));
    if (!preflight.healthy) throw new Error("Branch preflight found setup items to fix. Review the messages above, then correct the issue and rerun setup.");
  } catch (error) {
    if (configWritten) await unlink(configPath).catch(() => {});
    try { await provisioned.rollback(); }
    catch { throw new Error("Branch setup failed and automatic database cleanup could not finish. Review the fresh database and local account before retrying."); }
    throw error;
  }
  console.log("\nBranch setup is ready. Start the development LAN preview with npm run branch:lan.");
  console.log("After the first server start creates the administrator, remove CLINICOS_ADMIN_EMAIL, CLINICOS_ADMIN_NAME, and CLINICOS_ADMIN_PASSWORD from the configuration file.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Branch setup failed.");
  process.exitCode = 1;
}
