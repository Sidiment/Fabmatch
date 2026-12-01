#!/usr/bin/env node
import '../server/loadEnvironment.js';
import { parseArgs } from 'node:util';
import { loadConfig } from '../server/config.js';
import { createUserRepository } from '../server/repositories/userRepository.js';
import { provisionAdmin } from '../server/admin/provisionAdmin.js';

async function main() {
  const { values } = parseArgs({ options: {
    email: { type: 'string' },
    name: { type: 'string' },
    workroom: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    process.stdout.write('Usage: npm run setup:admin -- [--email admin@fabmatch.local] [--name "Pilot Admin"] [--workroom cascade-upholstery]\nRun once, before starting the API. A new random password is shown only when the account is created.\n');
    return;
  }
  const config = loadConfig();
  const users = await createUserRepository(config);
  const result = await provisionAdmin(users, { email: values.email, name: values.name, workroomId: values.workroom });
  if (!result.created) {
    process.stdout.write(`Admin already exists: ${result.user.email}\nThe existing password and permissions were kept.\n`);
    return;
  }
  process.stdout.write(`Admin created for ${result.user.workroomIds.join(', ')}.\nEmail: ${result.user.email}\nTemporary password: ${result.password}\nSign in at #/signin?next=admin after starting the site.\nStore this password privately; it is not saved in plain text.\n`);
}

main().catch((error) => {
  process.stderr.write(`Admin setup failed: ${error.message}\n`);
  process.exitCode = 1;
});
