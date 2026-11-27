// Usage: npm run hash-password -- "your password"
// Prints the ADMIN_PASSWORD_HASH line for .env (bcrypt hash, base64-encoded so the
// "$" characters never get mangled by Docker Compose or dotenv variable expansion).
import bcrypt from "bcryptjs";

const password = process.argv[2];
if (!password || password.length < 8) {
  console.error('Usage: npm run hash-password -- "your password"  (minimum 8 characters)');
  process.exit(1);
}
const hash = await bcrypt.hash(password, 12);
console.log(`ADMIN_PASSWORD_HASH=${Buffer.from(hash).toString("base64")}`);
