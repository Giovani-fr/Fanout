// Usage:
//   npm run hash-password              (interactive masked prompt; avoids shell quoting issues)
//   npm run hash-password -- --write   (also updates ADMIN_PASSWORD_HASH in .env without asking)
//   echo "secret" | npm run hash-password
//
// Prints the ADMIN_PASSWORD_HASH line for .env (bcrypt hash, base64-encoded so the
// "$" characters never get mangled by Docker Compose or dotenv variable expansion).
import bcrypt from "bcryptjs";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const MIN_LENGTH = 8;

function usage() {
  console.error("Usage: npm run hash-password [-- --write]");
  console.error("  Prompts interactively with masked input (minimum 8 characters).");
  console.error("  Also accepts a password via stdin pipe.");
}

function readHiddenLine(prompt) {
  return new Promise((resolve, reject) => {
    const { stdin, stderr } = process;
    stderr.write(prompt);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.setRawMode(true);

    const chars = [];

    const cleanup = () => {
      stdin.off("data", onData);
      stdin.off("error", onError);
      try {
        stdin.setRawMode(false);
      } catch {
        // ignore if stream is already closed
      }
      stdin.pause();
    };

    const onError = (err) => {
      cleanup();
      reject(err);
    };

    const onData = (chunk) => {
      // Ignore ANSI escape sequences (arrow keys, etc.)
      if (chunk.startsWith("\u001b")) return;

      for (const ch of chunk) {
        if (ch === "\u0003") {
          cleanup();
          stderr.write("\n");
          process.exit(130);
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          stderr.write("\n");
          resolve(chars.join(""));
          return;
        }
        if (ch === "\u0008" || ch === "\u007f") {
          if (chars.length > 0) {
            chars.pop();
            stderr.write("\b \b");
          }
          continue;
        }
        if (ch < " " && ch !== "\t") continue;
        chars.push(ch);
        stderr.write("*");
      }
    };

    stdin.on("data", onData);
    stdin.on("error", onError);
  });
}

function readPipedStdin() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data.replace(/(?:\r?\n)+$/, "")));
    process.stdin.on("error", reject);
  });
}

function askYesNo(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question(prompt, (answer) => {
      rl.close();
      const trimmed = answer.trim().toLowerCase();
      resolve(trimmed === "" || trimmed === "y" || trimmed === "yes" || trimmed === "s" || trimmed === "sim");
    });
  });
}

function updateEnvFile(envPath, hashLine) {
  const existing = fs.readFileSync(envPath, "utf8");
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const pattern = /^ADMIN_PASSWORD_HASH=.*$/m;
  const updated = pattern.test(existing)
    ? existing.replace(pattern, hashLine)
    : `${existing.replace(/(?:\r?\n)*$/, "")}${eol}${hashLine}${eol}`;
  fs.writeFileSync(envPath, updated, "utf8");
}

async function main() {
  const args = process.argv.slice(2);
  let autoWrite = false;
  const positional = [];

  for (const arg of args) {
    if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    } else if (arg === "--write" || arg === "-w") {
      autoWrite = true;
    } else {
      positional.push(arg);
    }
  }

  let password = "";
  const isInteractive = positional.length === 0 && Boolean(process.stdin.isTTY);

  if (positional.length > 0) {
    password = positional[0];
  } else if (process.stdin.isTTY) {
    password = await readHiddenLine(`Password (minimum ${MIN_LENGTH} characters): `);
    if (password.length < MIN_LENGTH) {
      console.error(`Password must be at least ${MIN_LENGTH} characters.`);
      process.exit(1);
    }
    const confirm = await readHiddenLine("Confirm password: ");
    if (password !== confirm) {
      console.error("Passwords do not match.");
      process.exit(1);
    }
  } else {
    password = await readPipedStdin();
  }

  if (!password || password.length < MIN_LENGTH) {
    console.error(`Password must be at least ${MIN_LENGTH} characters.`);
    usage();
    process.exit(1);
  }

  const hash = await bcrypt.hash(password, 12);
  const line = `ADMIN_PASSWORD_HASH=${Buffer.from(hash).toString("base64")}`;

  const envPath = path.resolve(process.cwd(), ".env");
  const hasEnv = fs.existsSync(envPath);

  if (autoWrite) {
    if (!hasEnv) {
      console.error(`.env not found at ${envPath}. Printing hash line instead:`);
      console.log(line);
      process.exit(1);
    }
    updateEnvFile(envPath, line);
    console.error("Updated ADMIN_PASSWORD_HASH in .env. Restart web with: docker compose up -d web");
    return;
  }

  if (isInteractive && hasEnv) {
    const shouldWrite = await askYesNo("Update ADMIN_PASSWORD_HASH in .env now? [Y/n] ");
    if (shouldWrite) {
      updateEnvFile(envPath, line);
      console.error("Updated ADMIN_PASSWORD_HASH in .env. Restart web with: docker compose up -d web");
      return;
    }
  }

  console.log(line);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
