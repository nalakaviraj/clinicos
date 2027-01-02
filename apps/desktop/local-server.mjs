import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkBranchSetup } from "../../scripts/branch-doctor.mjs";
import { migrateBranchDatabase } from "../../scripts/branch-migrate.mjs";
import { provisionLocalDatabase } from "../../scripts/provision-branch-database.mjs";

const branchServerPath = fileURLToPath(new URL("../branch-server/server.mjs", import.meta.url));
let branchServerStarted = false;
let branchServerApp = null;

function envLine(name, value) {
  if (/[\r\n]/.test(String(value))) throw new Error(`${name} cannot contain a line break.`);
  return `${name}=${JSON.stringify(String(value))}`;
}

function validateSetup(input) {
  const branchName = String(input?.branchName ?? "").trim();
  const timezone = String(input?.timezone ?? "").trim();
  const databaseAdminUrl = String(input?.databaseAdminUrl ?? "").trim();
  const databaseName = String(input?.databaseName ?? "").trim();
  const databaseUser = String(input?.databaseUser ?? "").trim();
  const email = String(input?.adminEmail ?? "").trim().toLowerCase();
  const adminName = String(input?.adminName ?? "").trim();
  const adminPassword = String(input?.adminPassword ?? "");
  if (!branchName || branchName.length > 160) throw new Error("Branch name is required and must be 160 characters or fewer.");
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { throw new Error("Enter a valid time zone, such as Asia/Colombo."); }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid administrator email address.");
  if (!adminName || adminName.length > 160) throw new Error("Administrator name is required and must be 160 characters or fewer.");
  if (adminPassword.length < 12 || adminPassword.length > 200) throw new Error("Administrator password must be 12–200 characters.");
  return { branchName, timezone, databaseAdminUrl, databaseName, databaseUser, email, adminName, adminPassword };
}

function parseConfig(contents) {
  const values = {};
  for (const line of contents.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const name = line.slice(0, separator);
    const raw = line.slice(separator + 1);
    try { values[name] = JSON.parse(raw); } catch { values[name] = raw; }
  }
  return values;
}

async function startBranchServer(config, bootstrap = null) {
  if (branchServerStarted) return;
  const serverConfig = {
    CLINICOS_BRANCH_ID: config.CLINICOS_BRANCH_ID,
    CLINICOS_BRANCH_NAME: config.CLINICOS_BRANCH_NAME,
    CLINICOS_TIMEZONE: config.CLINICOS_TIMEZONE,
    CLINICOS_MYSQL_URL: config.CLINICOS_MYSQL_URL,
    CLINICOS_SERVER_HOST: "0.0.0.0",
    CLINICOS_SERVER_PORT: "3001",
    CLINICOS_SERVE_WEB: "true",
    ...(bootstrap ? {
      CLINICOS_ADMIN_EMAIL: bootstrap.email,
      CLINICOS_ADMIN_NAME: bootstrap.adminName,
      CLINICOS_ADMIN_PASSWORD: bootstrap.adminPassword,
    } : {}),
  };
  for (const [name, value] of Object.entries(serverConfig)) process.env[name] = String(value);
  try {
    const serverModule = await import(pathToFileURL(branchServerPath).href);
    branchServerApp = serverModule.app;
    branchServerStarted = true;
  } finally {
    delete process.env.CLINICOS_ADMIN_EMAIL;
    delete process.env.CLINICOS_ADMIN_NAME;
    delete process.env.CLINICOS_ADMIN_PASSWORD;
  }
}

export async function shutdownLocalBranchServer() {
  if (!branchServerApp) return;
  await branchServerApp.close();
  branchServerApp = null;
  branchServerStarted = false;
}

export async function startConfiguredBranchServer(configPath) {
  let contents;
  try { contents = await readFile(configPath, "utf8"); } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
  const config = parseConfig(contents);
  if (!config.CLINICOS_BRANCH_ID || !config.CLINICOS_MYSQL_URL) throw new Error("The saved branch configuration is incomplete.");
  const bootstrap = config.CLINICOS_ADMIN_EMAIL && config.CLINICOS_ADMIN_PASSWORD
    ? { email: config.CLINICOS_ADMIN_EMAIL, adminName: config.CLINICOS_ADMIN_NAME, adminPassword: config.CLINICOS_ADMIN_PASSWORD }
    : null;
  await startBranchServer(config, bootstrap);
  if (bootstrap) await removeBootstrapCredentials(configPath, contents);
  return true;
}

async function removeBootstrapCredentials(configPath, originalContents) {
  const safeContents = originalContents.split(/\r?\n/)
    .filter((line) => !/^CLINICOS_ADMIN_(EMAIL|NAME|PASSWORD)=/.test(line))
    .join("\n");
  await writeFile(configPath, safeContents.endsWith("\n") ? safeContents : `${safeContents}\n`, { mode: 0o600 });
  if (process.platform !== "win32") await chmod(configPath, 0o600);
}

export async function setupLocalBranch(input, configPath, onProgress = () => {}) {
  const values = validateSetup(input);
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  try {
    await readFile(configPath);
    throw new Error("This computer already has a saved branch configuration. Restart ClinicOS or use the existing branch setup.");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const branchId = randomUUID();
  onProgress("Creating a fresh local database and restricted app account…");
  const provisioned = await provisionLocalDatabase(values.databaseAdminUrl, values.databaseName, values.databaseUser);
  try {
    onProgress("Applying the ordered ClinicOS database migrations…");
    await migrateBranchDatabase(provisioned.mysqlUrl, onProgress);
    onProgress("Checking the branch database and administrator setup…");
    const preflight = await checkBranchSetup({
      branchId,
      mysqlUrl: provisioned.mysqlUrl,
      adminEmail: values.email,
      adminPassword: values.adminPassword,
    }, onProgress);
    if (!preflight.healthy) throw new Error("Branch preflight found setup items to fix. Review the messages above.");
  } catch (error) {
    try { await provisioned.rollback(); }
    catch { throw new Error("Branch setup failed and automatic database cleanup could not finish. Review the fresh database and local account before retrying."); }
    throw error;
  }

  const config = {
    CLINICOS_BRANCH_ID: branchId,
    CLINICOS_BRANCH_NAME: values.branchName,
    CLINICOS_TIMEZONE: values.timezone,
    CLINICOS_MYSQL_URL: provisioned.mysqlUrl,
    CLINICOS_ADMIN_EMAIL: values.email,
    CLINICOS_ADMIN_NAME: values.adminName,
    CLINICOS_ADMIN_PASSWORD: values.adminPassword,
  };
  const contents = [
    "# Local ClinicOS branch configuration. Keep this file private.",
    ...Object.entries(config).map(([name, value]) => envLine(name, value)),
    "CLINICOS_SERVER_HOST=0.0.0.0",
    "CLINICOS_SERVER_PORT=3001",
    "CLINICOS_SERVE_WEB=true",
    "",
  ].join("\n");
  let configWritten = false;
  try {
    await writeFile(configPath, contents, { flag: "wx", mode: 0o600 });
    configWritten = true;
    if (process.platform !== "win32") await chmod(configPath, 0o600);
  } catch (error) {
    if (configWritten) await unlink(configPath).catch(() => {});
    try { await provisioned.rollback(); }
    catch { throw new Error("Branch setup failed and automatic database cleanup could not finish. Review the fresh database and local account before retrying."); }
    throw error;
  }
  onProgress("Starting the local branch server…");
  await startBranchServer(config, values);
  await removeBootstrapCredentials(configPath, contents);
  onProgress("Branch setup is ready. Sign in with the administrator account you just created.");
  return { branchId, branchName: values.branchName };
}
